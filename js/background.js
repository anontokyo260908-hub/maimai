/**
 * 背景系统：曲绘（ジャケット）驱动的动态背景
 * ---------------------------------------------------------------------------
 * 效果：
 *   1. 圆盘内屏 = 曲绘【清晰原图】
 *   2. 圆盘之外 = 同一张曲绘的【毛玻璃模糊 + 压暗】版本
 *   3. 随完成度推进，曲绘从【黑白】被【随机逐块点亮】为彩色
 *   4. 完成度上限 101%（参考 maimai DX）
 *
 * 实现要点（踩过的坑都记在这里）：
 *   · 不用 p5 的 createGraphics：它每 new 一个就往 DOM 里塞一个 <canvas>，
 *     尺寸变化时如果忘记 remove() 就会无限累积，最后卡死。
 *     这里全部用原生 <canvas> + Canvas2D，只在需要时重建。
 *   · 不用 fetch 读图：file:// 下会被 CORS 拦。用 new Image() 的 src，
 *     浏览器允许它读本地文件。
 *   · 主画布上贴图用 p5 的 image()，但传的是原生 canvas 元素——
 *     实测 p5 1.11 的 image() 接受原生 HTMLCanvasElement，只要尺寸正确。
 *   · 模糊/灰度/压暗全部用 ctx.filter，GPU 加速，比逐像素快得多。
 */

const Background = (function () {
  'use strict';

  // ---- 可调参数 ----
  // 揭示粒度：把整张图切成 REVEAL_UNITS 个小块。
  // 101% 的完成度按 0.01% 一步来算，正好是 10100 步，
  // 所以切成 10100 块 = 「每 0.01% 点亮一块」，视觉上是细碎的随机亮点，
  // 而不是一大片正方形。
  const REVEAL_UNITS = 10100;
  const BLUR_PX = 24;           // 背景模糊半径
  let bgDarken = 0.40;          // 背景压暗（可由设置调整）
  const DISC_DARKEN = 0.20;     // 圆盘内屏压暗（轻微，保证音符可读）
  const MIN_BLOCK_PX = 2;       // 块最小边长，防止小窗口下块太小

  // 毛玻璃（背景）的点亮规则：完成度每涨 5% 点亮一条「由下到上的带」。
  // 圆盘（内屏）仍然是细碎像素逐点点亮，两者分开处理。
  const BG_STEP = 0.05;              // 每 5% 一步
  // 满档数：progress 到 1.00（100%）时应该是最后一档，铺满画面。
  // 所以满档 = 1.00 / 0.05 = 20 档（0~20 共 21 个状态，但 20 是满的）。
  const BG_STEPS = 20;               // 达到 100% 时铺满
  const BG_WAVE_MS = 700;            // 一次光波蔓延的时长

  // 毛玻璃的「阶梯揭示」状态
  // 光波用独立画布（每帧清空重画），不能直接画在 bgCanvas 上 ——
  // 否则光波痕迹会永久留在底图上（bgCanvas 只在揭示时才更新）。
  let waveCanvas = null;
  let bgStepDone = 0;                // 已经揭示到第几档
  let bgNeedWaveRedraw = false;      // 分界线的波浪需要重绘（每帧动）
  let bgWaveStart = -1;              // 当前光波开始时间（0 = 没有进行中）
  let bgWaveFromStep = 0;            // 光波从哪一档开始
  let bgWaveToStep = 0;              // 光波到哪一档结束

  /** 设置背景亮度（0.1~1.0），会触发重建 */
  function setDim(v) {
    const nv = Math.max(0.1, Math.min(1.0, v));
    if (Math.abs(nv - bgDarken) < 0.001) return;
    bgDarken = nv;
    // 灰度版和彩色版都要按新亮度重画，方块与游标一并重置
    resetBuffers();
  }

  // ---- 状态 ----
  let img = null;               // HTMLImageElement
  let imgReady = false;
  let currentUrl = '';

  // 背景层
  let bgCanvas = null;          // 合成结果（灰度→彩色揭示）
  let bgGray = null;            // 灰度版（缓存）
  let bgColor = null;           // 彩色版（缓存）
  let bgW = 0, bgH = 0;
  let bgBlocks = [];

  // 圆盘层
  let discCanvas = null;
  let discGray = null;
  let discColor = null;
  let discSize = 0;
  let discBlocks = [];

  let progress = 0;
  let bgLastApplied = -1;    // 背景层上次应用的进度
  let discLastApplied = -1;  // 圆盘层上次应用的进度（必须独立，见 applyReveal 注释）
  let bgCursor = 0;          // 背景已点亮的块数（配合排序后的方块表）
  let discCursor = 0;        // 圆盘已点亮的块数

  // -------------------------------------------------------------------------
  // 点亮时的「星星 + 小烟花」特效
  // -------------------------------------------------------------------------
  //
  // 圆盘上的方块被点亮时，不只是把像素换上彩色，还要：
  //   · 在原位闪一颗星芒（五角星 + 十字芒）—— 这就是「一片片星星亮起」
  //   · 炸出几个小烟花粒子，向四周飞散
  //
  // 用池子管理，上限见 STAR_POOL，超了就不再加 ——
  // 否则一次涨很多完成度会瞬间生成几千个粒子把浏览器卡死。
  const STAR_POOL = 260;
  let revealBursts = [];     // 星星闪光
  let revealSparks = [];     // 烟花粒子

  // 圆盘方块用的是「圆盘自身像素坐标」，绘制时要变换到屏幕。
  // 这里记录当前圆盘在屏幕上的位置与缩放，spawn 时一并算好。
  let discSpace = { cx: 0, cy: 0, r: 0, size: 1 };

  /**
   * 在 2D 上下文里描一个五角星路径（不 fill、不 stroke）。
   *
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} cx,cy 中心
   * @param {number} rx,ry 横向/纵向半径（允许椭圆，配合方块的 w/h）
   */
  function starPath(ctx, cx, cy, rx, ry) {
    const INNER = 0.45;   // 内点半径比例：0.38 太细长，0.5 又太胖
    for (let i = 0; i < 5; i++) {
      const a1 = -Math.PI / 2 + i * Math.PI * 2 / 5;
      const x1 = cx + Math.cos(a1) * rx;
      const y1 = cy + Math.sin(a1) * ry;
      if (i === 0) ctx.moveTo(x1, y1); else ctx.lineTo(x1, y1);

      const a2 = a1 + Math.PI / 5;
      ctx.lineTo(cx + Math.cos(a2) * rx * INNER, cy + Math.sin(a2) * ry * INNER);
    }
    ctx.closePath();
  }

  // -------------------------------------------------------------------------
  // 加载
  // -------------------------------------------------------------------------
  /**
   * 依次尝试多种扩展名。
   *
   * 为什么这么做：用户放的曲绘可能是 .png / .jpg / .jpeg / .webp 中的任意一种，
   * 但代码里只能写一个路径。与其让用户改代码，不如自动试一遍。
   * 比如配的是 "assets/jackets/shenhai"（无扩展名），
   * 就会依次试 shenhai.png、shenhai.jpg、shenhai.jpeg、shenhai.webp。
   */
  const EXT_CANDIDATES = ['.png', '.jpg', '.jpeg', '.webp'];

  /** 是不是完整的 http(s) 地址（而不是本地基名） */
  function isRemoteUrl(u) {
    return /^https?:\/\//i.test(String(u || ''));
  }

  /**
   * 把一个曲绘配置展开成「按优先级排好的候选地址」。
   *
   * 支持两种写法：
   *   远程 URL   'https://res.cloudinary.com/.../xxx.jpg'
   *               → 只用它自己（CDN 上已经有确定文件名，不能瞎试扩展名）
   *   本地基名   'assets/jackets/shenhai'
   *               → 依次试 .png / .jpg / .jpeg / .webp
   *
   * 远程加载失败时，如果给了本地兜底路径，会退回去用本地图。
   * 这样 CDN 抽风（或被墙）的时候画面不会开天窗。
   */
  function jacketCandidates(spec, fallback) {
    const out = [];
    if (!spec) {
      // 没有主地址，直接用兜底
      if (fallback) out.push.apply(out, localCandidates(fallback));
      return out;
    }
    if (isRemoteUrl(spec)) {
      out.push(spec);
      if (fallback && !isRemoteUrl(fallback)) {
        out.push.apply(out, localCandidates(fallback));
      }
    } else {
      out.push.apply(out, localCandidates(spec));
    }
    return out;
  }

  function localCandidates(stem0) {
    const stem = String(stem0).replace(/\.(png|jpe?g|webp|gif|bmp)$/i, '');
    return EXT_CANDIDATES.map(function (ext) { return stem + ext; });
  }

  function tryLoadOne(url) {
    return new Promise((resolve) => {
      const el = new Image();
      // 远程图带上 crossOrigin，曲绘画进 canvas 后不会污染它。
      // 本地 file:// 下的图片没有 CORS 头，设了反而会失败，所以只对远程地址设。
      if (isRemoteUrl(url)) el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = url;
    });
  }

  /**
   * 加载曲绘。
   *
   * 会自动尝试多种扩展名（.png / .jpg / .jpeg / .webp），
   * 所以 CHART_SOURCES 里写 "assets/jackets/shenhai"（不带扩展名）即可，
   * 你放 shenhai.png 还是 shenhai.jpg 都能认出来。
   */
  /**
   * @param {string} url 曲绘地址：远程 URL 或本地基名
   * @param {string} [fallback] 远程失败时退回的本地基名
   */
  async function load(url, fallback) {
    if (!url && !fallback) return Promise.resolve(false);
    const cacheKey = url + '|' + (fallback || '');
    if (cacheKey === currentUrl && imgReady) return Promise.resolve(true);

    currentUrl = cacheKey;
    imgReady = false;

    const candidates = jacketCandidates(url, fallback);
    const tried = [];
    for (const candidate of candidates) {
      if (tried.includes(candidate)) continue;
      tried.push(candidate);
      const el = await tryLoadOne(candidate);
      if (el && el.naturalWidth > 0) {
        img = el;
        imgReady = true;
        currentUrl = candidate;
        resetBuffers();
        console.log('[背景] 曲绘加载成功：', candidate,
          el.naturalWidth + 'x' + el.naturalHeight);
        if (el.naturalWidth < 512) {
          console.warn('[背景] 曲绘分辨率偏低（' + el.naturalWidth + 'px），' +
            '全屏铺开会模糊，建议换 1024px 以上的图。');
        }
        return true;
      }
    }

    img = null;
    imgReady = false;
    // 缺图是正常情况（比如只给一首歌配了曲绘），用 log 而不是 warn
    // 注意：浏览器仍会在控制台记一条 net::ERR_FILE_NOT_FOUND，
    // 那是 new Image() 找不到文件时的必然行为，无法屏蔽，也不影响功能。
    console.log('[背景] 该曲暂无曲绘，使用占位背景');
    return false;
  }

  /** 丢弃所有缓冲（换图 / 尺寸变化时调用） */
  function resetBuffers() {
    bgCanvas = bgGray = bgColor = null;
    discCanvas = discGray = discColor = null;
    bgW = bgH = 0;
    discSize = 0;
    bgBlocks = [];
    discBlocks = [];
    bgCursor = 0;
    discCursor = 0;
    bgLastApplied = -1; discLastApplied = -1;
  }

  function invalidate() { resetBuffers(); }
  function ready() { return imgReady; }
  function hasArt() { return imgReady && !!img; }
  function getProgress() { return progress; }

  // -------------------------------------------------------------------------
  // 工具
  // -------------------------------------------------------------------------
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  /** 以 cover 方式把图片铺满画布 */
  function drawCover(ctx, imageEl, w, h) {
    const iw = imageEl.naturalWidth || imageEl.width;
    const ih = imageEl.naturalHeight || imageEl.height;
    if (!iw || !ih) return;
    const scale = Math.max(w / iw, h / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(imageEl, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }

  /**
   * 生成揭示用的方块网格。
   *
   * 关键设计：块数固定为 REVEAL_UNITS（10100），而不是按列数算。
   * 这样「每 0.01% 完成度点亮一块」是精确对应的：
   *   完成度 50% → 点亮 5050 块 → 恰好一半
   *
   * 块的大小 = 整张图面积 / 10100，所以：
   *   1400x800 的窗口 → 每块约 10x11 像素（细碎）
   *   手机上 800x600   → 每块约 7x7 像素
   * 视觉上就是「一点点亮起来」的噪点效果，而不是大片色块。
   *
   * @param {number} w 画布宽
   * @param {number} h 画布高
   * @param {number} units 目标块数
   */
  function makeBlocks(w, h, units) {
    const total = Math.max(64, Math.round(units));
    // 按面积均分：每块边长 ≈ sqrt(面积/块数)
    const side = Math.max(MIN_BLOCK_PX, Math.sqrt((w * h) / total));
    const cols = Math.max(1, Math.round(w / side));
    const rows = Math.max(1, Math.round(h / side));

    const bw = w / cols;
    const bh = h / rows;

    const out = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * bw;
        const y = r * bh;
        out.push({
          // 用浮点坐标 + 略微外扩，避免块之间出现 1px 缝隙（抗锯齿白线）
          x: x, y: y,
          w: bw + 0.5, h: bh + 0.5,
          threshold: Math.random(),
          revealed: false,
        });
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // 构建缓冲
  // -------------------------------------------------------------------------
  function buildBackdrop(w, h) {
    if (!hasArt()) return;
    if (bgCanvas && bgW === w && bgH === h) return;

    bgW = w; bgH = h;

    // 灰度版：灰度 + 模糊 + 压暗
    bgGray = makeCanvas(w, h);
    let ctx = bgGray.getContext('2d');
    ctx.filter = `grayscale(1) blur(${BLUR_PX}px) brightness(${bgDarken})`;
    drawCover(ctx, img, w, h);
    ctx.filter = 'none';

    // 彩色版：模糊 + 压暗
    bgColor = makeCanvas(w, h);
    ctx = bgColor.getContext('2d');
    ctx.filter = `blur(${BLUR_PX}px) brightness(${bgDarken})`;
    drawCover(ctx, img, w, h);
    ctx.filter = 'none';

    // 合成层：初始 = 灰度
    bgCanvas = makeCanvas(w, h);
    ctx = bgCanvas.getContext('2d');
    ctx.drawImage(bgGray, 0, 0);

    // 背景不再用方块网格了（改成 5% 按带揭示），省掉 10100 个方块的内存分配
    bgBlocks = [];
    bgLastApplied = -1; discLastApplied = -1;
    bgStepDone = 0;
    bgWaveStart = -1;
  }

  function buildDisc(size) {
    if (!hasArt()) return;
    if (discCanvas && discSize === size) return;

    discSize = size;

    // 灰度版：清晰，只轻微压暗
    discGray = makeCanvas(size, size);
    let ctx = discGray.getContext('2d');
    ctx.filter = `grayscale(1) brightness(${1 - DISC_DARKEN})`;
    drawCover(ctx, img, size, size);
    ctx.filter = 'none';

    // 彩色版
    discColor = makeCanvas(size, size);
    ctx = discColor.getContext('2d');
    ctx.filter = `brightness(${1 - DISC_DARKEN})`;
    drawCover(ctx, img, size, size);
    ctx.filter = 'none';

    // 合成层
    discCanvas = makeCanvas(size, size);
    ctx = discCanvas.getContext('2d');
    ctx.drawImage(discGray, 0, 0);

    // 圆盘也用同样的粒度（按面积折算），保证内外一致
    const discArea = size * size;
    const bgArea = Math.max(1, bgW * bgH);
    const discUnits = Math.max(256, Math.round(REVEAL_UNITS * (discArea / bgArea)));
    discBlocks = makeBlocks(size, size, discUnits);
    sortBlocks(discBlocks);
  }

  /** 按阈值升序排序，配合游标实现 O(1) 增量点亮 */
  function sortBlocks(blocks) {
    blocks.sort((a, b) => a.threshold - b.threshold);
    for (const b of blocks) b.revealed = false;
  }

  // -------------------------------------------------------------------------
  // 点亮的星星 + 烟花
  // -------------------------------------------------------------------------
  /**
   * 在圆盘的某一点炸出一颗星 + 几粒烟花。
   *
   * @param {number} bx,by 方块中心（圆盘像素坐标）
   * @param {object} space { cx, cy, r, size } 圆盘在屏幕上的位置
   */
  function spawnRevealBurst(bx, by, space) {
    if (!space || !space.r) return;
    if (revealBursts.length >= STAR_POOL) return;

    // 圆盘像素坐标 → 屏幕坐标
    // 圆盘把 size×size 的图缩放到直径 2r 画在 (cx,cy)，所以：
    //   screenX = cx - r + (bx / size) * 2r
    const sc = (2 * space.r) / Math.max(1, space.size);
    const sx = space.cx - space.r + bx * sc;
    const sy = space.cy - space.r + by * sc;

    const now = (typeof millis === 'function') ? millis() : Date.now();

    // ---- 星星本体：一个会放大再淡出的星芒 ----
    revealBursts.push({
      x: sx, y: sy,
      start: now,
      life: 620 + Math.random() * 260,
      size: 7 + Math.random() * 9,        // 星星大小
      rot: Math.random() * Math.PI,       // 初始旋转（避免所有星都一样）
      // 从冷色到暖色随机：和曲绘的彩光混在一起更自然
      hue: 180 + Math.random() * 120,
    });

    // ---- 烟花粒子：3~5 粒向外飞 ----
    const n = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      if (revealSparks.length >= STAR_POOL * 2) break;
      const a = Math.random() * Math.PI * 2;
      const sp = 0.5 + Math.random() * 1.7;
      revealSparks.push({
        x: sx, y: sy,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        start: now,
        life: 380 + Math.random() * 320,
        size: 1.4 + Math.random() * 2.0,
        hue: 180 + Math.random() * 120,
      });
    }
  }

  /**
   * 画星星和烟花。
   *
   * 这一层画在圆盘【之上】（由 game.js 在 drawDiscArt 之后调用），
   * 所以用的是屏幕坐标，不受圆盘裁剪影响。
   */
  function drawRevealFx() {
    if (!revealBursts.length && !revealSparks.length) return;
    const now = (typeof millis === 'function') ? millis() : Date.now();
    const g = drawingContext;
    if (!g) return;

    g.save();
    g.globalCompositeOperation = 'lighter';

    // ---------- 烟花粒子 ----------
    for (let i = revealSparks.length - 1; i >= 0; i--) {
      const p = revealSparks[i];
      const t = (now - p.start) / p.life;
      if (t >= 1) { revealSparks.splice(i, 1); continue; }
      if (t < 0) continue;

      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.94;
      p.vy *= 0.94;

      const a = (1 - t) * 0.55;      // 原来是 0.95，太亮晃眼，降到 0.55
      // 先白后彩：刚炸开是白热，随后变成彩色
      const whiten = Math.max(0, 1 - t * 3);
      const r = Math.round(255 * whiten + (140 + 60) * (1 - whiten));
      const gg = Math.round(255 * whiten + 220 * (1 - whiten));
      const b = Math.round(255 * whiten + 255 * (1 - whiten));
      g.fillStyle = 'rgba(' + r + ',' + gg + ',' + b + ',' + a.toFixed(3) + ')';
      g.beginPath();
      g.arc(p.x, p.y, p.size * (1 - t * 0.5), 0, Math.PI * 2);
      g.fill();
    }

    // ---------- 星星 ----------
    for (let i = revealBursts.length - 1; i >= 0; i--) {
      const s = revealBursts[i];
      const t = (now - s.start) / s.life;
      if (t >= 1) { revealBursts.splice(i, 1); continue; }
      if (t < 0) continue;

      // 先快速胀开（0~0.25），之后缓慢淡出
      const grow = t < 0.25 ? (t / 0.25) : 1;
      const fade = t < 0.25 ? 1 : 1 - (t - 0.25) / 0.75;
      const size = s.size * (0.4 + 0.6 * grow) * (1 + t * 0.5);
      const a = fade * fade;

      g.save();
      g.translate(s.x, s.y);
      g.rotate(s.rot + t * 0.8);
      g.globalAlpha = a;

      // 五角星
      g.beginPath();
      for (let k = 0; k < 5; k++) {
        const a1 = -Math.PI / 2 + k * Math.PI * 2 / 5;
        const x1 = Math.cos(a1) * size, y1 = Math.sin(a1) * size;
        if (k === 0) g.moveTo(x1, y1); else g.lineTo(x1, y1);
        const a2 = a1 + Math.PI / 5;
        g.lineTo(Math.cos(a2) * size * 0.42, Math.sin(a2) * size * 0.42);
      }
      g.closePath();
      g.fillStyle = 'hsla(' + s.hue + ', 100%, 78%, 1)';
      g.fill();

      // 不再填中心白芯 —— 原来 0.9 白的圆点在小星星上非常刺眼，
      // 现在改成很淡的一层高光，只留一点「星芯」的感觉。

      // 十字芒：让它在暗处更「闪」（亮度降低，避免晃眼）
      g.strokeStyle = 'hsla(' + s.hue + ', 100%, 85%, 0.40)';
      g.lineWidth = 1.0;
      g.beginPath();
      g.moveTo(-size * 2.0, 0); g.lineTo(size * 2.0, 0);
      g.moveTo(0, -size * 2.0); g.lineTo(0, size * 2.0);
      g.stroke();

      g.restore();
    }

    g.restore();
  }

  /** 清空点亮特效（重开时用） */
  function clearRevealFx() {
    revealBursts.length = 0;
    revealSparks.length = 0;
  }

  // -------------------------------------------------------------------------
  // 进度 → 点亮
  // -------------------------------------------------------------------------
  function setProgress(p) {
    progress = Math.max(0, Math.min(p, 1.01));
  }

  /**
   * 把「已超过阈值」的方块从灰度换成彩色。
   *
   * 性能关键：方块已经按 threshold 升序排好，所以用一个游标
   * 从上次停下的位置往后推即可，不需要每次遍历全部 10100 块。
   *
   * 注意：这里【不能】用一个全局的 lastApplied 做提前返回。
   * 因为背景和圆盘是两次独立调用（drawBackdrop / drawDiscArt），
   * 如果背景先跑完把 lastApplied 设成当前进度，圆盘那次就会被直接跳过，
   * 表现为「圆盘永远不点亮」。
   * 所以两个图层各自维护自己的 lastApplied。
   */
  /**
   * 进度 → 点亮。
   *
   * 两层用不同规则：
   *   圆盘（内屏）：星星逐个点亮（10100 颗，每 0.01% 一颗），点亮时炸出小烟花
   *   毛玻璃（背景）：每涨 5% 点亮一条由下往上的带 + 光波特效
   */
  function applyReveal() {
    // ---- 圆盘：星星逐颗点亮 ----
    //
    // 每「块」不再画成方块，而是裁成一颗五角星 ——
    // 完成度涨上去，曲绘是被一片片小星星拼出来的。
    //
    // 做法：为每块建立一个星形路径 → clip → 只把这块区域画上去。
    // 星形比方块小（内缩），所以相邻星星之间会留一点灰度空隙，
    // 整体看起来像「星点阵」而不是「马赛克」。
    if (discCanvas && discColor && discBlocks.length && Math.abs(progress - discLastApplied) >= 0.00005) {
      discLastApplied = progress;
      const ctx = discCanvas.getContext('2d');
      while (discCursor < discBlocks.length && discBlocks[discCursor].threshold <= progress) {
        const b = discBlocks[discCursor++];
        b.revealed = true;

        // 用星形裁剪这一小块，再画曲绘
        ctx.save();
        ctx.beginPath();
        starPath(ctx, b.x + b.w / 2, b.y + b.h / 2, b.w * 0.62, b.h * 0.62);
        ctx.clip();
        ctx.drawImage(discColor, b.x, b.y, b.w, b.h, b.x, b.y, b.w, b.h);
        ctx.restore();

        // 炸星星 + 小烟花（透明度已调低，避免晃眼）
        spawnRevealBurst(b.x + b.w / 2, b.y + b.h / 2, discSpace);
      }
    }

    // ---- 毛玻璃：每 5% 从【底部】往上揭示一条横向带 ----
    //
    // 之前是 10100 块随机逐点点亮，看起来是噪点；
    // 现在改成「进度每涨 5%，就把底部往上一段区域整条点亮」，
    // 视觉上是从下往上推进的彩色区域。
    if (!bgCanvas || !bgColor || !bgH) return;

    // progress 可能到 1.01（满分 101%），此时应该保持满画面
    const targetStep = Math.min(BG_STEPS, Math.floor(progress / BG_STEP + 0.0001));

    // 已经画过这一档（或更高）→ 不重复画。
    // 注意：如果 targetStep 已经等于 BG_STEPS（满档），bgCanvas 里就是满的，
    // 直接返回是对的，不能清空。
    if (targetStep <= bgStepDone) {
      // 已经画过这一档，但波浪要动 → 标记需要重绘波浪（不重复拷贝整块）
      bgNeedWaveRedraw = true;
      return;
    }

    // 起一个光波（视觉特效，画在独立层上）
    bgWaveFromStep = bgStepDone;
    bgWaveToStep = targetStep;
    bgWaveStart = (typeof millis === 'function') ? millis() : Date.now();
    bgStepDone = targetStep;

    // 揭示高度：已完成的档位占总档数的比例，从底部往上算
    const revealRatio = Math.min(1, targetStep / BG_STEPS);
    const revealH = bgH * revealRatio;

    if (revealH <= 0) return;

    // ---- 用【波浪分界线】代替直边 ----
    //
    // 直边看起来太生硬，改成沿 x 方向起伏的曲线：
    //   y(x) = 分界线基准 + 振幅 * sin(x * 频率 + 相位)
    // 这样每次升档，彩色/灰色的交界是一条会动的波浪线。
    const ctx = bgCanvas.getContext('2d');
    const baseY = bgH - revealH;        // 分界线的基准高度（画面顶部往下算）

    // 波浪参数：振幅随高度变化，避免贴边时露出空白
    const amp = Math.min(18, revealH * 0.35);
    const waves = 2.2;                  // 一条水平线上起伏几次
    const phase = (typeof millis === 'function' ? millis() : Date.now()) / 1400;

    ctx.save();
    // 只在分界线以下（彩色区域）绘制，用裁剪保证边缘是波浪形
    ctx.beginPath();
    ctx.moveTo(0, bgH);
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
      const x = (bgW * i) / steps;
      const y = baseY + Math.sin((i / steps) * Math.PI * 2 * waves + phase) * amp;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(bgW, bgH);
    ctx.closePath();
    ctx.clip();

    // 在裁剪区内铺满彩版（比整条更大一点，保证波浪起伏内都有颜色）
    ctx.drawImage(bgColor, 0, baseY - amp, bgW, bgH - baseY + amp * 2,
                  0, baseY - amp, bgW, bgH - baseY + amp * 2);
    ctx.restore();
  }

  /**
   * 光波特效：在背景层上叠一层「由下往上蔓延」的亮带。
   *
   * 由 game.js 每帧调用（传当前 millis()）。没有进行中的波就什么都不画。
   * 这不是 p5 的函数，用原生 canvas 画，避免依赖 p5 上下文。
   */
  /**
   * 背景动态层：波浪分界线 + 升档光波。
   *
   * 由 game.js 每帧调用。
   *   · 波浪分界线：彩色区域的上边缘，一直在缓慢起伏
   *   · 升档光波：每涨 5% 时从下往上扫一次（700ms）
   */
  function drawWave(w, h) {
    if (!bgCanvas || !bgColor || !bgH) return;
    if (bgStepDone <= 0) return;   // 还没点亮任何区域

    if (!waveCanvas || waveCanvas.width !== w || waveCanvas.height !== h) {
      waveCanvas = makeCanvas(w, h);
    }

    const nowMs = (typeof millis === 'function') ? millis() : Date.now();
    const ctx = waveCanvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    // ---- ① 波浪分界线 ----
    //
    // 用「多段正弦叠加」做出不规则的柔和起伏，而不是规整的正弦波。
    // 基准位置随进度走，波形缓慢流动。
    const revealRatio = Math.min(1, bgStepDone / BG_STEPS);
    const baseY = h * (1 - revealRatio);
    const tSec = nowMs / 1000;

    // 振幅：靠近顶部/底部时收窄，避免露出边界外
    const edgeFade = Math.min(1, Math.min(revealRatio, 1 - revealRatio) * 4);
    const amp = Math.min(26, h * 0.035) * Math.max(0.35, edgeFade);

    const waveY = (x) => {
      const u = x / Math.max(1, w);
      return baseY
        + Math.sin(u * Math.PI * 2 * 2.0 + tSec * 1.6) * amp
        + Math.sin(u * Math.PI * 2 * 3.7 - tSec * 2.4) * amp * 0.5
        + Math.sin(u * Math.PI * 2 * 6.1 + tSec * 3.1) * amp * 0.25;
    };

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, h);
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const x = (w * i) / steps;
      ctx.lineTo(x, waveY(x));
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.clip();

    // 在波浪区域内铺彩版（从底部到波浪线）
    ctx.drawImage(bgColor, 0, baseY - amp * 2, bgW, bgH - baseY + amp * 3,
                  0, baseY - amp * 2, bgW, bgH - baseY + amp * 3);
    ctx.restore();

    // ---- ② 分界线高光：一条贴着波浪线的柔光 ----
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const x = (w * i) / steps;
      const y = waveY(x);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(140, 225, 255, 0.22)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(220, 245, 255, 0.16)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    // ---- ③ 升档光波（700ms 一次） ----
    if (bgWaveStart < 0) {
      // 没有光波也要把当前层画到屏幕上（波浪线要动）
      if (typeof drawingContext !== 'undefined') {
        drawingContext.drawImage(waveCanvas, 0, 0, w, h);
      }
      return;
    }

    const tt = (nowMs - bgWaveStart) / BG_WAVE_MS;
    if (tt >= 1) {
      bgWaveStart = -1;
      if (typeof drawingContext !== 'undefined') {
        drawingContext.drawImage(waveCanvas, 0, 0, w, h);
      }
      return;
    }

    // 光波前沿：从底部走到顶部
    const frontY = h * (1 - tt);
    const bandH = h * 0.20;
    const a = 0.16 * (1 - tt * 0.5);   // 亮度较低，不抢画面

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const grad = ctx.createLinearGradient(0, frontY - bandH, 0, frontY + bandH * 0.15);
    grad.addColorStop(0, 'rgba(120, 220, 255, 0)');
    grad.addColorStop(0.55, 'rgba(150, 235, 255, ' + a + ')');
    grad.addColorStop(0.82, 'rgba(235, 250, 255, ' + (a * 0.7) + ')');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, frontY - bandH, w, bandH * 1.4);
    ctx.restore();

    if (typeof drawingContext !== 'undefined') {
      drawingContext.drawImage(waveCanvas, 0, 0, w, h);
    }
  }

  // -------------------------------------------------------------------------
  // 绘制
  // -------------------------------------------------------------------------
  /** 没有曲绘时的占位背景 */
  function drawFallback(w, h) {
    push();
    noStroke();
    for (let i = 0; i < h; i += 4) {
      const t = i / h;
      const c = lerpColor(color(18, 20, 38), color(8, 8, 16), t);
      fill(c);
      rect(0, i, w, 4);
    }
    stroke(255, 255, 255, 8);
    strokeWeight(1);
    const step = 48;
    for (let x = 0; x < w; x += step) line(x, 0, x, h);
    for (let y = 0; y < h; y += step) line(0, y, w, y);
    pop();
  }

  /** 画全屏背景（圆盘之外那层） */
  function drawBackdrop(w, h) {
    if (!hasArt()) { drawFallback(w, h); return; }
    buildBackdrop(w, h);
    applyReveal();
    if (!bgCanvas) return;
    // 注意：p5 1.11 的 image() 不接受原生 canvas（会读 .width 报错），
    // 所以直接走 Canvas2D 的 drawImage。
    drawingContext.drawImage(bgCanvas, 0, 0, w, h);
  }

  /** 画圆盘内屏（曲绘清晰版，同样带揭示） */
  function drawDiscArt(cx, cy, r) {
    if (!hasArt()) return;
    const size = Math.max(8, Math.round(r * 2));
    buildDisc(size);

    // 记下圆盘在屏幕上的位置，点亮特效要用它把「圆盘像素坐标」换成屏幕坐标
    discSpace = { cx, cy, r, size };

    applyReveal();
    if (!discCanvas) return;

    push();
    translate(cx, cy);
    const g = drawingContext;
    g.save();
    g.beginPath();
    g.arc(0, 0, r, 0, Math.PI * 2);
    g.clip();
    // 用原生 canvas 的 drawImage 直接画，避免 p5 image() 的坐标系问题
    g.drawImage(discCanvas, -r, -r, size, size);
    g.restore();
    pop();
  }

  return {
    jacketCandidates, isRemoteUrl,
    load, setProgress, setDim, drawBackdrop, drawDiscArt, drawWave,
    drawRevealFx, clearRevealFx,
    ready, hasArt, getProgress, invalidate,
    /** 调试用：查看当前点亮状态（不参与游戏逻辑） */
    stats() {
      return {
        progress: progress,
        bgTotal: BG_STEPS,
        bgRevealed: bgStepDone,
        discTotal: discBlocks.length,
        discRevealed: discCursor,
        bgStepPct: +(bgStepDone * BG_STEP * 100).toFixed(0),
        discBlockSize: discBlocks.length ? +discBlocks[0].w.toFixed(1) : 0,
        // 点亮特效的实时数量
        stars: revealBursts.length,
        sparks: revealSparks.length,
        discSpace: { cx: Math.round(discSpace.cx), cy: Math.round(discSpace.cy), r: Math.round(discSpace.r) },
      };
    },
  };
})();
