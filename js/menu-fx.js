/**
 * 首页特效：潮汐丝状粒子 + 手势拨水 + 按钮悬停
 * ---------------------------------------------------------------------------
 * 只在 #menu 里跑，进游戏后完全停下（不占 CPU）。
 *
 * 画面由两层叠成：
 *   ① 丝（strands）—— 一片片很细的潮浪曲线，本身就是「线」，
 *      颜色沿 x 连续偏色，所以每一道浪都是一条渐变彩丝。
 *   ② 亮点（sparks）—— 骑在浪线上的小粒子，沿【切线】拉出短拖尾。
 *
 * 为什么拖尾要跟切线而不是跟速度：
 *   手不动的时候速度是 0，跟速度走拖尾长度会退化成点，
 *   整片就变成「撒了一把光斑」而不是丝。跟切线走，静止时也始终是流线。
 *
 * 手感（拨水）：
 *   手掌划过时往一张「速度场」里注入冲量，附近的丝会被带弯、
 *   打个旋再弹回原样 —— 拨开水面又合拢。速度场自己衰减，
 *   手停下水面很快平静。
 *
 * 性能：
 *   所有线段按色相分 24 桶，每桶一条 Path2D，一趟只设一次 strokeStyle。
 *   约 5000 条线段 + 700 个亮点，60fps 无压力。
 */
const MenuFX = (function () {
  'use strict';

  // ---- 丝 ----
  const STRANDS = 96;          // 潮浪条数：够密才连成丝，稀疏就是散点
  const SAMPLE_STEP = 12;      // 每条浪每隔多少 px 采样一次
  const WAVE_AMP = 30;         // 主浪振幅
  const WAVE_AMP2 = 15;        // 次级浪振幅（叠出干涉）

  // ---- 亮点 ----
  const SPARKS = 900;          // 骑在浪上的亮点
  const HOVER_PAD = 46;        // 按钮感应区比按钮本身外扩多少像素

  // ---- 拨水 ----
  const GRID_COLS = 36;
  const GRID_ROWS = 22;
  const GRID_DECAY = 0.90;     // 速度场每帧衰减
  const HAND_PUSH = 3.2;       // 手注入冲量的强度
  const HAND_R = 110;          // 手的影响半径

  let canvas = null;
  let ctx = null;
  let W = 0;
  let H = 0;
  let dpr = 1;

  let strands = [];
  let sparks = [];
  let grid = null;
  let prevHand = null;
  let hand = null;

  let hotBtnId = null;
  let running = false;
  let rafId = 0;
  let lastT = 0;
  let phase = 0;
  let statusAcc = 0;

  // -------------------------------------------------------------------------
  // 工具
  // -------------------------------------------------------------------------
  function el(id) { return document.getElementById(id); }
  function safe(fn, dflt) { try { return fn(); } catch (e) { return dflt; } }
  function rand(a, b) { return a + Math.random() * (b - a); }

  function menuVisible() {
    const m = el('menu');
    return !!m && !m.hidden && m.offsetParent !== null;
  }

  // -------------------------------------------------------------------------
  // 造的浪
  // -------------------------------------------------------------------------
  function resetScene() {
    strands = [];
    for (let i = 0; i < STRANDS; i++) {
      const t = i / (STRANDS - 1);              // 0..1 从上到下
      strands.push({
        // 基准线：铺满画面，上下留点边
        y0: 0.10 * H + t * 0.82 * H,
        // 中间的浪大、上下小，像一片向外散开的潮水
        amp: WAVE_AMP * (0.45 + 0.85 * Math.sin(t * Math.PI)),
        amp2: WAVE_AMP2 * (0.40 + 0.90 * Math.sin(t * Math.PI + 1.1)),
        k1: rand(0.0040, 0.0062),
        k2: rand(0.0090, 0.0140),
        w1: rand(0.50, 0.90),
        w2: rand(-1.15, -0.55),
        ph: t * 6.2 + rand(-0.25, 0.25),
        // 配色锁定「青 → 蓝 → 紫」这一段，像深海里被光照透的水。
        // 不做整圈彩虹 —— 整圈出来是彩纸屑感，不是潮水。
        hueBase: 168 + t * 96 + rand(-8, 8),
        // 亮度分层：有的丝亮、有的暗，才有纵深
        lum: rand(0.30, 1.0),
        // 每条的漂移速度略有不同
        drift: rand(0.55, 1.35),
      });
    }

    // 少量「暖色高光」：整片青蓝里插几根偏洋红的丝，
    // 对比一下就活了，不会灰成一片。
    for (let i = 0; i < 5; i++) {
      const pick = strands[Math.floor(rand(0, strands.length))];
      pick.hueBase = 300 + rand(-14, 14);
      pick.lum = rand(0.75, 1.0);
    }

    sparks = [];
    for (let i = 0; i < SPARKS; i++) {
      sparks.push({
        si: Math.floor(rand(0, STRANDS)),        // 骑在哪条浪上
        s: rand(0, 1),                            // 沿浪的位置 0..1
        v: rand(0.010, 0.030),                    // 沿浪爬行速度
        jitter: rand(-2.6, 2.6),                  // 垂直浪线的偏移
        size: rand(0.9, 2.4),
        bright: rand(0.5, 1.0),
        hueJit: rand(-12, 12),
      });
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

  /** 取某点的水流位移（直接用量，不做双线性 —— 视觉上足够顺） */
  function gridAt(x, y) {
    const i = gridIndexAt(x, y);
    if (i < 0) return null;
    return { x: grid[i], y: grid[i + 1] };
  }

  function injectHand(handNow) {
    if (!handNow) { prevHand = null; return; }
    if (!prevHand) { prevHand = { x: handNow.x, y: handNow.y }; return; }

    const dx = handNow.x - prevHand.x;
    const dy = handNow.y - prevHand.y;
    const speed = Math.hypot(dx, dy);
    prevHand = { x: handNow.x, y: handNow.y };

    if (speed < 0.5) return;   // 手没动就不搅

    const gx0 = Math.max(0, Math.floor((handNow.x - HAND_R) / W * GRID_COLS));
    const gx1 = Math.min(GRID_COLS - 1, Math.floor((handNow.x + HAND_R) / W * GRID_COLS));
    const gy0 = Math.max(0, Math.floor((handNow.y - HAND_R) / H * GRID_ROWS));
    const gy1 = Math.min(GRID_ROWS - 1, Math.floor((handNow.y + HAND_R) / H * GRID_ROWS));

    const cellW = W / GRID_COLS;
    const cellH = H / GRID_ROWS;

    const nx = dx / speed, ny = dy / speed;

    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        const d = Math.hypot(cx - handNow.x, cy - handNow.y);
        if (d > HAND_R) continue;

        const w = 1 - d / HAND_R;
        const f = w * w * Math.min(speed, 40) * HAND_PUSH * 0.10;
        const k = (gy * GRID_COLS + gx) * 2;

        // 顺着力推 + 切向旋一点 —— 出来是「拨水」不是「鼓风」
        grid[k]     += (nx * 0.80 - ny * 0.55) * f;
        grid[k + 1] += (ny * 0.80 + nx * 0.55) * f;
      }
    }
  }

  function decayGrid() {
    for (let i = 0; i < grid.length; i++) grid[i] *= GRID_DECAY;
  }

  // -------------------------------------------------------------------------
  // 浪线上的点
  // -------------------------------------------------------------------------
  /** 第 si 条浪在 x 处的 y */
  function strandY(st, x) {
    return st.y0
      + Math.sin(x * st.k1 + phase * st.w1 + st.ph) * st.amp
      + Math.sin(x * st.k2 + phase * st.w2 - st.ph * 1.7) * st.amp2;
  }

  /** 第 si 条浪在 x 处的切线斜率 */
  function strandSlope(st, x) {
    return Math.cos(x * st.k1 + phase * st.w1 + st.ph) * st.amp * st.k1
      + Math.cos(x * st.k2 + phase * st.w2 - st.ph * 1.7) * st.amp2 * st.k2;
  }

  // -------------------------------------------------------------------------
  // 绘制
  // -------------------------------------------------------------------------
  const HUE_BUCKETS = 24;

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    // 分桶：色相 24 档 × 亮度 3 档 = 72 条 Path2D。
    // 每条浪先按色相+档位归桶，最后统一描边 —— 一趟只设 72 次 strokeStyle，
    // 而不是每段线都设一次。
    const strandPaths = [];
    for (let i = 0; i < HUE_BUCKETS * 3; i++) strandPaths.push(new Path2D());

    // ---- ① 丝 ----
    const bucketOf = (hue) => {
      const h = ((hue % 360) + 360) % 360;
      return Math.floor(h / 360 * HUE_BUCKETS) % HUE_BUCKETS;
    };

    for (let s = 0; s < strands.length; s++) {
      const st = strands[s];

      // 横向整体漂移
      const driftX = (phase * 26 * st.drift) % 220;

      // 亮度分三档，按 lum 归进去 —— 这样一批只改一次 strokeStyle，
      // 但整片仍有「有的丝亮、有的丝暗」的层次。
      const tier = st.lum > 0.72 ? 2 : (st.lum > 0.48 ? 1 : 0);

      let prevX = -160 - driftX;
      let prevY = strandY(st, prevX);
      let pg = gridAt(prevX, prevY);
      if (pg) { prevY += pg.y * 0.9; }
      let prevXX = prevX + (pg ? pg.x * 0.9 : 0);

      for (let x = prevX + SAMPLE_STEP; x < W + 160; x += SAMPLE_STEP) {
        let y = strandY(st, x);
        let xx = x;
        const g = gridAt(x, y);
        if (g) { xx += g.x * 0.9; y += g.y * 0.9; }

        // 颜色沿 x 连续变化 —— 这一道浪就是一条渐变彩丝
        const hue = st.hueBase + x * 0.035 + phase * 6;
        const path = strandPaths[bucketOf(hue) * 3 + tier];
        path.moveTo(prevXX, prevY);
        path.lineTo(xx, y);

        prevXX = xx;
        prevY = y;
      }
    }

    // 丝要细、要暗 —— 亮的是亮点，丝只是「底噪」
    const TIER_ALPHA = [0.050, 0.085, 0.135];
    for (let b = 0; b < HUE_BUCKETS; b++) {
      const hue = (b + 0.5) / HUE_BUCKETS * 360;
      for (let tier = 0; tier < 3; tier++) {
        ctx.strokeStyle = 'hsla(' + hue + ', 96%, 66%, ' + TIER_ALPHA[tier] + ')';
        ctx.lineWidth = 1.0;
        ctx.stroke(strandPaths[b * 3 + tier]);
      }
    }

    // ---- ② 亮点 ----
    // 和丝一样按色相分桶；亮度不逐点设，而是靠「浪峰附近点更密更亮」体现。
    const sparkPaths = [];
    for (let b = 0; b < HUE_BUCKETS; b++) sparkPaths.push(new Path2D());

    for (let i = 0; i < sparks.length; i++) {
      const sp = sparks[i];
      const st = strands[sp.si];
      if (!st) continue;

      sp.s += sp.v * 0.016;
      if (sp.s > 1) sp.s -= 1;

      // 沿整条浪铺开（宽度比屏幕略宽，边缘不会空）
      const x = sp.s * (W + 320) - 160;
      let y = strandY(st, x) + sp.jitter;

      // 波峰加成：越接近浪尖越亮，浪谷里的点几乎看不见 ——
      // 这样亮点会自动聚成一条条「浪脊」，而不是均匀散在画面上。
      const crest = (y - st.y0) / Math.max(1, st.amp + st.amp2);  // -1..1
      const crestBoost = 0.35 + 0.9 * Math.pow((crest + 1) * 0.5, 2.2);

      // 手拨动：位移跟着水流走
      const g = gridAt(x, y);
      let xx = x;
      if (g) { xx += g.x * 1.15; y += g.y * 1.15; }

      // 拖尾沿【切线】方向 —— 静止时也是流线，不是点
      const slope = strandSlope(st, x);
      const len = (4 + sp.size * 2.2) * (0.6 + crestBoost * 0.8);
      const inv = 1 / Math.hypot(1, slope);
      const tx = -len * inv;
      const ty = -len * slope * inv;

      const hue = st.hueBase + x * 0.035 + phase * 6 + sp.hueJit;
      const path = sparkPaths[bucketOf(hue)];
      path.moveTo(xx, y);
      path.lineTo(xx + tx, y + ty);
    }

    for (let b = 0; b < HUE_BUCKETS; b++) {
      const hue = (b + 0.5) / HUE_BUCKETS * 360;
      ctx.strokeStyle = 'hsla(' + hue + ', 100%, 78%, 0.42)';
      ctx.lineWidth = 1.25;
      ctx.stroke(sparkPaths[b]);
    }

    drawHandRipple();

    // ---- ③ 暗角 ----
    // 边缘压黑，视线自然收到中间；也更接近参考图那种「黑底上发光」的质感。
    ctx.globalCompositeOperation = 'source-over';
    if (W > 0 && H > 0) {
      const vg = ctx.createRadialGradient(
        W * 0.5, H * 0.5, Math.min(W, H) * 0.28,
        W * 0.5, H * 0.5, Math.max(W, H) * 0.72
      );
      vg.addColorStop(0, 'rgba(5, 6, 12, 0)');
      vg.addColorStop(0.65, 'rgba(5, 6, 12, 0.22)');
      vg.addColorStop(1, 'rgba(5, 6, 12, 0.72)');
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, W, H);
    }
  }

  function drawHandRipple() {
    if (!hand) return;
    const t = performance.now() / 1000;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const R = 76;
    const g = ctx.createRadialGradient(hand.x, hand.y, 0, hand.x, hand.y, R);
    g.addColorStop(0, 'rgba(130, 225, 255, 0.09)');
    g.addColorStop(0.6, 'rgba(90, 190, 255, 0.04)');
    g.addColorStop(1, 'rgba(90, 190, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, R, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < 2; i++) {
      const ph = ((t * 0.9 + i * 0.5) % 1);
      const rr = 16 + ph * 58;
      ctx.strokeStyle = 'rgba(150, 235, 255, ' + (0.22 * (1 - ph)).toFixed(3) + ')';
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

    // 手势这一项要区分「加载中 / 已就绪 / 失败」。
    // 模型有 8MB，玩家会盯着这里看，所以加载中直接显示百分比。
    const g = safe(() => (typeof gestureLoadState === 'function'
      ? gestureLoadState() : { state: 'idle', pct: 0, ms: 0 }),
      { state: 'idle', pct: 0, ms: 0 });

    return [
      { k: '音乐', ok: songOk },
      { k: '谱面', ok: chartOk },
      { k: '摄像头', ok: camOk },
      { k: '手势', ok: g.state === 'ok', state: g.state, pct: g.pct, ms: g.ms },
    ];
  }

  function renderStatus() {
    const box = el('menu-status');
    if (!box) return;

    const items = statusItems();
    const allOk = items.every(function (it) { return it.ok; });

    let html = items.map(function (it) {
      // 加载中显示百分比；失败时说清楚"不能用但能玩"，不要只甩一个红字
      let extra = '';
      if (!it.ok) {
        if (it.state === 'loading') {
          extra = ' ' + (it.pct || 0) + '%';
        } else if (it.state === 'fail') {
          extra = ' 不可用';
        } else {
          extra = ' …';
        }
      }
      const cls = it.ok ? 'ok' : (it.state === 'fail' ? 'fail' : 'wait');
      return '<span class="ms-pill ' + cls + '">' +
        '<i></i>' + it.k + extra +
      '</span>';
    }).join('');

    // 底部提示按状态分别说，失败时给玩家一条退路
    const gest = items[items.length - 1];
    let hint;
    if (allOk) {
      hint = '把手掌移到按钮上停留，即可用手势操作';
    } else if (gest.state === 'fail') {
      hint = '手势模型加载失败，可用鼠标操作；刷新页面可重试';
    } else {
      hint = '正在加载手势模型，完成后即可用手势操作';
    }

    html += '<span class="ms-hint">' + hint + '</span>';

    box.innerHTML = html;
    box.classList.toggle('ready', allOk);
    box.classList.toggle('gesture-fail', gest.state === 'fail');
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
    phase += dt * 0.001;

    decayGrid();
    injectHand(hand);
    draw();
    updateHover();

    statusAcc += dt;
    if (statusAcc > 280) { statusAcc = 0; renderStatus(); }
  }

  // -------------------------------------------------------------------------
  // 对外
  // -------------------------------------------------------------------------
  function setHands(hands) {
    let ok = false;
    if (hands && hands.length) {
      const p = hands[0] && hands[0].points && hands[0].points[0];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        hand = { x: p.x, y: p.y };
        ok = true;
      }
    }
    if (!ok) { hand = null; prevHand = null; }
  }

  function init() {
    canvas = el('menu-fx');
    if (!canvas) return false;
    ctx = canvas.getContext('2d');
    if (!ctx) return false;

    resize();
    resetGrid();
    resetScene();
    renderStatus();

    window.addEventListener('resize', function () {
      resize();
      resetScene();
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
