/**
 * 首页特效：潮汐丝状粒子 + 手势拨水 + 按钮悬停
 * ---------------------------------------------------------------------------
 * 只在 #menu 里跑，进游戏后完全停下（不占 CPU）。
 *
 * 视觉：
 *   细到 1~2px 的丝状粒子，成排铺满画面，整体是几股叠加的正弦潮浪。
 *   颜色走 HSL 全色环，沿 x 方向缓慢偏色 —— 同一排里颜色是渐变的，
 *   叠加后就是一条条彩色细丝，而不是一颗颗光斑。
 *
 * 手感：
 *   手掌划过时，会往一张「速度场」里注入冲量，附近粒子被带着走、
 *   打个旋再慢慢回弹到原来的浪线上 —— 就是拨开水面又合拢的感觉。
 *   速度场自己会衰减，所以手停下来水面会很快平静。
 *
 * 性能：
 *   粒子按色相分 24 桶批量描边（一趟只设一次 strokeStyle），
 *   1600 颗粒子 + 每颗一段拖尾，60fps 没问题。
 */
const MenuFX = (function () {
  'use strict';

  // ---- 场景参数 ----
  const COUNT = 1600;          // 粒子总数：够密才有「丝」的感觉
  const HOVER_PAD = 46;        // 按钮感应区比按钮本身外扩多少像素

  // ---- 潮浪 ----
  const ROWS = 26;             // 潮浪排数（每排一堆粒子，垂直方向上错开）
  const WAVE_AMP = 26;         // 主浪振幅
  const WAVE_AMP2 = 14;        // 次级浪振幅（叠加出干涉感）
  const DRIFT_SPEED = 1.0;     // 整体横流速度

  // ---- 拨水 ----
  const GRID_COLS = 34;        // 速度场分格
  const GRID_ROWS = 20;
  const GRID_DECAY = 0.90;     // 每帧速度场衰减（越小平静得越快）
  const HAND_PUSH = 2.4;       // 手注入冲量的强度
  const SPRING = 0.012;        // 位移回弹的弹簧系数
  const DAMP = 0.94;           // 位移速度阻尼

  let canvas = null;
  let ctx = null;
  let W = 0;
  let H = 0;
  let dpr = 1;

  let parts = [];
  let grid = null;             // 速度场（GRID_COLS * GRID_ROWS * 2）
  let prevHand = null;         // 上一帧的手位置，用来算手的「划动速度」
  let hand = null;             // { x, y } 当前手掌位置；null = 没识别到

  let hotBtnId = null;         // 当前被手悬停的按钮 id
  let running = false;
  let rafId = 0;
  let lastT = 0;
  let phase = 0;
  let statusAcc = 0;

  // -------------------------------------------------------------------------
  // 工具
  // -------------------------------------------------------------------------
  function el(id) { return document.getElementById(id); }

  function safe(fn, dflt) {
    try { return fn(); } catch (e) { return dflt; }
  }

  function menuVisible() {
    const m = el('menu');
    return !!m && !m.hidden && m.offsetParent !== null;
  }

  function rand(a, b) { return a + Math.random() * (b - a); }

  // -------------------------------------------------------------------------
  // 初始化粒子 / 速度场
  // -------------------------------------------------------------------------
  function resetParticles() {
    parts = [];
    const perRow = Math.ceil(COUNT / ROWS);
    for (let r = 0; r < ROWS; r++) {
      const y0 = (r + 0.5) / ROWS * H;
      // 每排的浪相位错开，叠起来才像一片海而不是同心波
      const ph = r * 0.9;
      const hueBase = (r / ROWS) * 300 + 20;   // 每排一个基础色，整体形成色带

      for (let i = 0; i < perRow; i++) {
        parts.push({
          // 横向均匀撒开，加一点随机抖动，避免看出"格子"
          x: (i / perRow) * (W + 240) - 120 + rand(-6, 6),
          y0: y0 + rand(-9, 9),
          row: r,
          ph,
          amp: WAVE_AMP * rand(0.55, 1.25),
          amp2: WAVE_AMP2 * rand(0.4, 1.1),
          k1: rand(0.0042, 0.0062),
          k2: rand(0.0085, 0.0130),
          w1: rand(0.55, 0.95),
          w2: rand(-1.1, -0.55),
          hueBase,
          hueJit: rand(-14, 14),
          // 位移（从浪线上的偏移）与速度 —— 拨水就是改这两个量
          ox: 0, oy: 0, vx: 0, vy: 0,
          // 亮度与粗细
          bright: rand(0.55, 1.0),
          width: rand(0.7, 1.9),
        });
      }
    }
    // 打乱绘制顺序，避免同排粒子永远一起画（视觉上更自然）
    for (let i = parts.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = parts[i]; parts[i] = parts[j]; parts[j] = t;
    }
  }

  function resetGrid() {
    grid = new Float32Array(GRID_COLS * GRID_ROWS * 2);
  }

  // -------------------------------------------------------------------------
  // 速度场（手划过留下的水流）
  // -------------------------------------------------------------------------
  function gridIndexAt(x, y) {
    const gx = Math.floor(x / W * GRID_COLS);
    const gy = Math.floor(y / H * GRID_ROWS);
    if (gx < 0 || gy < 0 || gx >= GRID_COLS || gy >= GRID_ROWS) return -1;
    return (gy * GRID_COLS + gx) * 2;
  }

  /** 把手这一帧的移动量灌进附近格子 */
  function injectHand(handNow) {
    if (!handNow) return;
    if (!prevHand) { prevHand = { x: handNow.x, y: handNow.y }; return; }

    const dx = handNow.x - prevHand.x;
    const dy = handNow.y - prevHand.y;
    const speed = Math.hypot(dx, dy);
    prevHand = { x: handNow.x, y: handNow.y };

    // 手几乎没动：不搅动（否则停着也会一直荡）
    if (speed < 0.6) return;

    // 影响范围：手周围若干个格子
    const R = 90;
    const gx0 = Math.max(0, Math.floor((handNow.x - R) / W * GRID_COLS));
    const gx1 = Math.min(GRID_COLS - 1, Math.floor((handNow.x + R) / W * GRID_COLS));
    const gy0 = Math.max(0, Math.floor((handNow.y - R) / H * GRID_ROWS));
    const gy1 = Math.min(GRID_ROWS - 1, Math.floor((handNow.y + R) / H * GRID_ROWS));

    const cellW = W / GRID_COLS;
    const cellH = H / GRID_ROWS;

    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        const d = Math.hypot(cx - handNow.x, cy - handNow.y);
        if (d > R) continue;

        const w = (1 - d / R);
        const k = (gy * GRID_COLS + gx) * 2;

        // 顺着手的移动方向推，同时给一个切向分量 —— 这样是「拨水」不是「吹风」
        const nx = dx / speed, ny = dy / speed;
        grid[k]     += (nx * 0.75 - ny * 0.65) * w * w * speed * HAND_PUSH * 0.06;
        grid[k + 1] += (ny * 0.75 + nx * 0.65) * w * w * speed * HAND_PUSH * 0.06;
      }
    }
  }

  function stepGrid() {
    for (let i = 0; i < grid.length; i++) grid[i] *= GRID_DECAY;
  }

  /** 取某点的水流速度（双线性太重，直接用最近格子，视觉上够） */
  function sampleGrid(x, y) {
    const i = gridIndexAt(x, y);
    if (i < 0) return null;
    return { x: grid[i], y: grid[i + 1] };
  }

  // -------------------------------------------------------------------------
  // 每帧推进
  // -------------------------------------------------------------------------
  function step(dt) {
    const k = Math.min(dt / 16.67, 2.4);
    phase += dt * 0.001;

    stepGrid();

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];

      // ---- ① 基础位置：几股正弦叠加的潮浪 ----
      // 横流：整排慢慢往右走，出画面从左边补进来
      p.x += DRIFT_SPEED * dt * 0.06;
      if (p.x > W + 140) p.x = -140;

      const bx = p.x;
      const by = p.y0
        + Math.sin(bx * p.k1 + phase * p.w1 + p.ph) * p.amp
        + Math.sin(bx * p.k2 + phase * p.w2 - p.ph * 1.7) * p.amp2;

      // ---- ② 被水流带着走 ----
      const g = sampleGrid(bx + p.ox, by + p.oy);
      if (g) {
        p.vx += g.x * k * 0.55;
        p.vy += g.y * k * 0.55;
      }

      // ---- ③ 弹簧回位：水面会自己合拢 ----
      p.vx -= p.ox * SPRING * k;
      p.vy -= p.oy * SPRING * k;

      p.vx *= DAMP;
      p.vy *= DAMP;

      // 位移别太大，否则浪线会被扯烂
      const MAXOFF = 46;
      p.ox += p.vx * k;
      p.oy += p.vy * k;
      if (p.ox > MAXOFF) { p.ox = MAXOFF; p.vx *= -0.3; }
      else if (p.ox < -MAXOFF) { p.ox = -MAXOFF; p.vx *= -0.3; }
      if (p.oy > MAXOFF) { p.oy = MAXOFF; p.vy *= -0.3; }
      else if (p.oy < -MAXOFF) { p.oy = -MAXOFF; p.vy *= -0.3; }

      // 存下这一帧的最终位置，绘制时用
      p.dx = bx + p.ox;
      p.dy = by + p.oy;
    }
  }

  // -------------------------------------------------------------------------
  // 绘制
  // -------------------------------------------------------------------------
  const HUE_BUCKETS = 24;

  function draw() {
    ctx.clearRect(0, 0, W, H);

    // 丝状粒子必须用加色混合，重叠处才会自然变亮成高光
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    // 按色相分桶，每桶一条 Path —— 1600 次 strokeStyle 降到 24 次
    const paths = [];
    const widths = [];
    for (let b = 0; b < HUE_BUCKETS; b++) {
      paths.push(new Path2D());
      widths.push(0);
    }

    const n = parts.length;
    for (let i = 0; i < n; i++) {
      const p = parts[i];
      const x = p.dx;
      const y = p.dy;
      if (x < -160 || x > W + 160 || y < -80 || y > H + 80) continue;

      // 颜色：基础色 + 沿 x 缓慢偏色 + 随时间流动
      let hue = p.hueBase + p.hueJit + x * 0.045 + phase * 6;
      hue = ((hue % 360) + 360) % 360;

      // 亮度：位移越大越亮（被拨开的地方会发亮，像水花）
      const off = Math.hypot(p.ox, p.oy);
      const lift = Math.min(off / 26, 1);
      const bright = p.bright * (0.55 + 0.75 * lift);

      const bucket = Math.floor(hue / 360 * HUE_BUCKETS) % HUE_BUCKETS;
      const path = paths[bucket];

      // 拖尾：沿运动方向拉一小段，形成"丝"
      const seg = 5 + lift * 16;
      const vlen = Math.hypot(p.vx, p.vy) || 1;
      const tx = (p.vx / vlen) * seg;
      const ty = (p.vy / vlen) * seg;

      path.moveTo(x, y);
      path.lineTo(x - tx, y - ty);

      // 桶内取最大亮度当这一批的透明度（宁亮勿暗，视觉上更通透）
      if (bright > widths[bucket]) widths[bucket] = bright;
    }

    for (let b = 0; b < HUE_BUCKETS; b++) {
      if (widths[b] <= 0) continue;
      const hue = (b + 0.5) / HUE_BUCKETS * 360;
      ctx.strokeStyle = 'hsla(' + hue + ', 92%, 68%, ' + (widths[b] * 0.55).toFixed(3) + ')';
      ctx.lineWidth = 1.15;
      ctx.stroke(paths[b]);
    }

    // ---- 手部：一层很淡的水纹，提示"这里能被拨动" ----
    drawHandRipple();

    ctx.globalCompositeOperation = 'source-over';
  }

  function drawHandRipple() {
    if (!hand) return;
    const t = performance.now() / 1000;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // 手周围一圈很淡的光，不抢粒子
    const R = 70;
    const g = ctx.createRadialGradient(hand.x, hand.y, 0, hand.x, hand.y, R);
    g.addColorStop(0, 'rgba(130, 225, 255, 0.10)');
    g.addColorStop(0.55, 'rgba(90, 190, 255, 0.05)');
    g.addColorStop(1, 'rgba(90, 190, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, R, 0, Math.PI * 2);
    ctx.fill();

    // 两道扩散的水纹，跟着手走
    for (let i = 0; i < 2; i++) {
      const ph = ((t * 0.9 + i * 0.5) % 1);
      const rr = 16 + ph * 54;
      ctx.strokeStyle = 'rgba(150, 235, 255, ' + (0.20 * (1 - ph)).toFixed(3) + ')';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(hand.x, hand.y, rr, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // 手势悬停
  // -------------------------------------------------------------------------
  const HOVERABLE = ['btn-tutorial', 'btn-settings', 'btn-start'];

  function updateHover() {
    let found = null;

    if (hand) {
      for (let i = 0; i < HOVERABLE.length; i++) {
        const b = el(HOVERABLE[i]);
        if (!b) continue;
        const r = b.getBoundingClientRect();
        if (hand.x >= r.left - HOVER_PAD && hand.x <= r.right + HOVER_PAD &&
            hand.y >= r.top - HOVER_PAD && hand.y <= r.bottom + HOVER_PAD) {
          found = HOVERABLE[i];
          break;
        }
      }
    }

    if (found !== hotBtnId) {
      if (hotBtnId) {
        const old = el(hotBtnId);
        if (old) old.classList.remove('hand-hover');
      }
      if (found) {
        const nw = el(found);
        if (nw) nw.classList.add('hand-hover');
      }
      hotBtnId = found;
    }
  }

  // -------------------------------------------------------------------------
  // 加载状态面板
  // -------------------------------------------------------------------------
  function statusItems() {
    const songOk = safe(() => typeof songReady === 'function' && songReady(), false);
    const chartOk = safe(() => typeof chartNotes !== 'undefined' && chartNotes.length > 0, false);
    const camOk = safe(() => cameraReady === true, false);
    const gestOk = safe(() => recognizer !== null && recognizer !== undefined, false);
    return [
      { k: '音乐', ok: songOk },
      { k: '谱面', ok: chartOk },
      { k: '摄像头', ok: camOk },
      { k: '手势', ok: gestOk },
    ];
  }

  function renderStatus() {
    const box = el('menu-status');
    if (!box) return;

    const items = statusItems();
    const allOk = items.every(function (it) { return it.ok; });

    let html = items.map(function (it) {
      return '<span class="ms-pill ' + (it.ok ? 'ok' : 'wait') + '">' +
        '<i></i>' + it.k +
        (it.ok ? '' : ' …') +
      '</span>';
    }).join('');

    html += '<span class="ms-hint">' + (
      allOk
        ? '把手掌移到按钮上停留，即可用手势操作'
        : '正在加载，完成后可用手势操作'
    ) + '</span>';

    box.innerHTML = html;
    box.classList.toggle('ready', allOk);
  }

  // -------------------------------------------------------------------------
  // 主循环
  // -------------------------------------------------------------------------
  function resize() {
    if (!canvas) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function loop(now) {
    rafId = requestAnimationFrame(loop);
    if (!menuVisible()) {
      if (hotBtnId) {
        const b = el(hotBtnId);
        if (b) b.classList.remove('hand-hover');
        hotBtnId = null;
      }
      lastT = now;
      return;
    }

    const dt = lastT ? Math.min(now - lastT, 60) : 16.67;
    lastT = now;

    injectHand(hand);
    step(dt);
    draw();
    updateHover();

    statusAcc += dt;
    if (statusAcc > 280) { statusAcc = 0; renderStatus(); }
  }

  // -------------------------------------------------------------------------
  // 对外
  // -------------------------------------------------------------------------
  function setHands(hands) {
    if (!hands || !hands.length) {
      hand = null;
      prevHand = null;
      return;
    }
    const h = hands[0];
    const p = h && h.points && h.points[0];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      hand = null;
      prevHand = null;
      return;
    }
    hand = { x: p.x, y: p.y };
  }

  function init() {
    canvas = el('menu-fx');
    if (!canvas) return false;
    ctx = canvas.getContext('2d');
    if (!ctx) return false;

    resize();
    resetGrid();
    resetParticles();
    renderStatus();
    window.addEventListener('resize', function () {
      resize();
      resetParticles();     // 尺寸变了重新铺浪线
    });

    if (!running) {
      running = true;
      rafId = requestAnimationFrame(loop);
    }
    return true;
  }

  function stop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    running = false;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  return { init, stop, setHands, renderStatus };
})();
