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
  const BLOCK_COLS = 26;        // 背景方块列数（越大越细腻，开销越高）
  const DISC_BLOCK_COLS = 12;   // 圆盘内屏方块列数
  const BLUR_PX = 24;           // 背景模糊半径
  const BG_DARKEN = 0.40;       // 背景压暗（越小越暗）
  const DISC_DARKEN = 0.20;     // 圆盘内屏压暗（轻微，保证音符可读）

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
  let lastApplied = -1;

  // -------------------------------------------------------------------------
  // 加载
  // -------------------------------------------------------------------------
  function load(url) {
    if (!url) return Promise.resolve(false);
    if (url === currentUrl && imgReady) return Promise.resolve(true);

    currentUrl = url;
    imgReady = false;

    return new Promise((resolve) => {
      const el = new Image();
      el.onload = () => {
        img = el;
        imgReady = true;
        resetBuffers();
        console.log('[背景] 曲绘加载成功：', url,
          el.naturalWidth + 'x' + el.naturalHeight);
        resolve(true);
      };
      el.onerror = () => {
        img = null;
        imgReady = false;
        console.warn('[背景] 曲绘加载失败（改用占位背景）：', url);
        resolve(false);
      };
      el.src = url;
    });
  }

  /** 丢弃所有缓冲（换图 / 尺寸变化时调用） */
  function resetBuffers() {
    bgCanvas = bgGray = bgColor = null;
    discCanvas = discGray = discColor = null;
    bgW = bgH = 0;
    discSize = 0;
    bgBlocks = [];
    discBlocks = [];
    lastApplied = -1;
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

  /** 生成方块网格，每块一个随机阈值 */
  function makeBlocks(w, h, cols) {
    const c = Math.max(2, Math.round(cols));
    const size = w / c;
    const rows = Math.max(1, Math.ceil(h / size));
    const out = [];
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < c; col++) {
        const x = col * size;
        const y = r * size;
        const bw = Math.min(size, w - x);
        const bh = Math.min(size, h - y);
        if (bw <= 0.5 || bh <= 0.5) continue;
        out.push({
          x: Math.round(x), y: Math.round(y),
          w: Math.max(1, Math.round(bw)), h: Math.max(1, Math.round(bh)),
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
    ctx.filter = `grayscale(1) blur(${BLUR_PX}px) brightness(${BG_DARKEN})`;
    drawCover(ctx, img, w, h);
    ctx.filter = 'none';

    // 彩色版：模糊 + 压暗
    bgColor = makeCanvas(w, h);
    ctx = bgColor.getContext('2d');
    ctx.filter = `blur(${BLUR_PX}px) brightness(${BG_DARKEN})`;
    drawCover(ctx, img, w, h);
    ctx.filter = 'none';

    // 合成层：初始 = 灰度
    bgCanvas = makeCanvas(w, h);
    ctx = bgCanvas.getContext('2d');
    ctx.drawImage(bgGray, 0, 0);

    bgBlocks = makeBlocks(w, h, BLOCK_COLS);
    lastApplied = -1;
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

    discBlocks = makeBlocks(size, size, DISC_BLOCK_COLS);
  }

  // -------------------------------------------------------------------------
  // 进度 → 点亮
  // -------------------------------------------------------------------------
  function setProgress(p) {
    progress = Math.max(0, Math.min(p, 1.01));
  }

  /**
   * 把「已超过阈值」的方块从灰度换成彩色。
   * 只处理新点亮的块，每帧开销很小。
   */
  function applyReveal() {
    if (Math.abs(progress - lastApplied) < 0.0005) return;
    lastApplied = progress;

    if (bgCanvas && bgColor) {
      const ctx = bgCanvas.getContext('2d');
      for (const b of bgBlocks) {
        if (b.revealed || progress < b.threshold) continue;
        b.revealed = true;
        ctx.drawImage(bgColor, b.x, b.y, b.w, b.h, b.x, b.y, b.w, b.h);
      }
    }

    if (discCanvas && discColor) {
      const ctx = discCanvas.getContext('2d');
      for (const b of discBlocks) {
        if (b.revealed || progress < b.threshold) continue;
        b.revealed = true;
        ctx.drawImage(discColor, b.x, b.y, b.w, b.h, b.x, b.y, b.w, b.h);
      }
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
    load, setProgress, drawBackdrop, drawDiscArt,
    ready, hasArt, getProgress, invalidate,
  };
})();
