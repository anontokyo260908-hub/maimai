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
  let hand = null;             // { x, y, gyro } 当前手掌；null = 没识别到

  let hotBtnId = null;
  let running = false;
  let rafId = 0;
  let lastT = 0;
  let phase = 0;
  let statusAcc = 0;

  // ---- 手势交互的平滑状态 ----
  // 手势分类会抖，直接拿去驱动粒子会忽聚忽散。
  // 这三个都做时间缓动，过渡才顺。
  let pinchAmt = 0;            // 0=张开 1=完全捏合
  let pointAmt = 0;            // 0=没伸手 1=明确伸着手指
  let orbitAngle = 0;          // 手指环绕用的累计角度
  let orbitSpeed = 0;          // 环绕转速（缓动后）
  let gestureName = '';        // 当前识别到的原始手势名（调试/提示用）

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
  // 手势对粒子的作用
  // -------------------------------------------------------------------------
  /**
   * 算出手势要把某个点「掰」到哪里。
   *
   * 两种状态，都是强交互 —— 手一动，粒子立刻成规模地跟着变：
   *
   *   捏合（pinchAmt→1）：粒子被吸向掌心，越近吸得越狠，
   *       最后缩成一小团在手里，外围基本被抽空。
   *   伸手指（pointAmt→1）：粒子绕着指尖转圈，半径拉开成一圈光弧，
   *       像手指搅动水面带出来的漩涡。
   *
   * 返回 { x, y, w } —— w 是「被这股力影响的程度」0~1，
   * 画的时候用 w 提亮 + 加长拖尾，看起来才像被手真正抓住了。
   */
  function gestureWarp(x, y, out, scale) {
    out.x = x; out.y = y; out.w = 0;
    if (!hand) return out;

    const mul = scale === undefined ? 1 : scale;
    const dx = x - hand.x;
    const dy = y - hand.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 0.0001;

    // ---- 捏合：往掌心收 ----
    if (pinchAmt > 0.01) {
      // 影响半径随捏合程度一起变长：张开时不管，捏下去之后
      // 整个屏幕都感觉得到（否则只有手心一小块动了，看起来毫无反馈）。
      const R = 240 + 560 * pinchAmt;
      if (d < R) {
        const falloff = 1 - d / R;
        // 保底力度 0.80：远处的粒子也要被明显拉进来。
        // 这是「从原始位置一步插值到目标」的单次 lerp（不是逐帧累积），
        // 所以保底值太小的话，离得远的粒子最终只挪了 60%，凑不拢。
        const pull = pinchAmt * (0.80 + 0.20 * falloff * falloff) * mul;
        // 目标半径 45px：聚成手里一个「球」（直径约 90px）。
        // 太小（比如 14px）会让 900 个点完全重叠，糊成一个白点，
        // 反而看不出是粒子聚过来了。
        const targetR = 45 + 130 * (1 - pinchAmt);
        const k = Math.min(pull, 0.985);
        // 整体跟着时间缓慢自转 —— 聚在手里的粒子是「转」的，
        // 静止的一坨看起来像贴图，转起来才像被手吸住的漩涡。
        const swirl = pinchAmt * 1.25;
        const a = Math.atan2(dy, dx) + phase * swirl;
        const wantX = hand.x + Math.cos(a) * targetR;
        const wantY = hand.y + Math.sin(a) * targetR;
        out.x += (wantX - out.x) * k;
        out.y += (wantY - out.y) * k;
        out.w = Math.max(out.w, k);
      }
    }

    // ---- 伸手指：绕着指尖转 ----
    if (pointAmt > 0.01) {
      const R = 250 + 420 * pointAmt;
      if (d < R) {
        const falloff = 1 - d / R;
        // 半径拉到一圈轨道上，再把角度整体转 orbitAngle
        const ringR = 64 + 40 * Math.sin(d * 0.012 + orbitAngle);
        const a = Math.atan2(dy, dx) + orbitAngle * 0.85;
        const wantX = hand.x + Math.cos(a) * ringR;
        const wantY = hand.y + Math.sin(a) * ringR;
        const k = Math.min(pointAmt * (0.52 + 0.48 * falloff) * mul, 0.94);
        out.x += (wantX - out.x) * k;
        out.y += (wantY - out.y) * k;
        out.w = Math.max(out.w, k);
      }
    }

    return out;
  }

  let _warp = { x: 0, y: 0, w: 0 };

  // 调试统计：这一帧所有亮点离手的平均距离（__state 用）
  let _dbgSumDist = 0;
  let _dbgCount = 0;

  /** 每帧推进手势缓动 */
  function stepGesture(dt) {
    const k = Math.min(dt / 16.67, 2.4);

    const wantPinch = hand ? (hand.gyro === 'pinch' ? 1 : 0) : 0;
    const wantPoint = hand ? (hand.gyro === 'point' ? 1 : 0) : 0;

    // 捏合要快（抓得住才像抓），松开稍慢（有黏性）
    const pinchRate = wantPinch > pinchAmt ? 0.30 : 0.12;
    const pointRate = wantPoint > pointAmt ? 0.26 : 0.10;

    pinchAmt += (wantPinch - pinchAmt) * pinchRate * k;
    pointAmt += (wantPoint - pointAmt) * pointRate * k;

    // 手指环绕：伸着手指时持续转，松开就慢慢停
    orbitSpeed += ((wantPoint ? 0.075 : 0) - orbitSpeed) * 0.12 * k;
    orbitAngle += orbitSpeed * k;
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
      // 起点也要过一遍手势变形，否则第一段线是从"没变形"突然拉过来的。
      // 丝用 0.5 的强度：它要负责「整片海还在流动」的底色，
      // 拉太狠会全部叠成一坨，反而看不出是水了。
      gestureWarp(prevXX, prevY, _warp, 0.5);
      prevXX = _warp.x; prevY = _warp.y;

      for (let x = prevX + SAMPLE_STEP; x < W + 160; x += SAMPLE_STEP) {
        let y = strandY(st, x);
        let xx = x;
        const g = gridAt(x, y);
        if (g) { xx += g.x * 0.9; y += g.y * 0.9; }

        // 手势交互：捏合往手里收、伸手指绕圈转
        gestureWarp(xx, y, _warp, 0.5);
        xx = _warp.x; y = _warp.y;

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

    _dbgSumDist = 0;
    _dbgCount = 0;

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

      // 手势交互：捏合收进手里 / 伸手指绕着转。
      // 亮点用满强度 1.0 —— 它们才是「被抓住的粒子」，
      // 收进手心的视觉冲击全靠这一层。
      gestureWarp(xx, y, _warp, 1.0);
      xx = _warp.x; y = _warp.y;

      // 调试统计（不影响渲染）
      if (hand) {
        _dbgSumDist += Math.hypot(xx - hand.x, y - hand.y);
        _dbgCount++;
      }

      // 拖尾沿【切线】方向 —— 静止时也是流线，不是点。
      // 被手势抓住的点（w 大）拖尾更长，看起来像被拽出一道尾迹。
      const slope = strandSlope(st, x);
      const gust = 1 + _warp.w * 2.6;
      const len = (4 + sp.size * 2.2) * (0.6 + crestBoost * 0.8) * gust;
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

    // 手的颜色跟着手势变：
    //   捏合 → 金色（和游戏里「捏合」状态一致）
    //   手指 → 粉色（和游戏里「手指」状态一致）
    //   张开 → 青色
    const isPinch = pinchAmt > 0.35;
    const isPoint = pointAmt > 0.35 && !isPinch;
    const col = isPinch ? '255, 213, 74' : (isPoint ? '255, 130, 200' : '130, 225, 255');

    // 捏合时手的核心收紧变亮；伸手指时散开成一圈
    const coreR = isPinch ? 34 - 8 * pinchAmt : (isPoint ? 62 + 10 * pointAmt : 76);
    const g = ctx.createRadialGradient(hand.x, hand.y, 0, hand.x, hand.y, coreR);
    g.addColorStop(0, 'rgba(' + col + ', ' + (0.16 + 0.24 * Math.max(pinchAmt, pointAmt)).toFixed(3) + ')');
    g.addColorStop(0.55, 'rgba(' + col + ', 0.06)');
    g.addColorStop(1, 'rgba(' + col + ', 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, coreR, 0, Math.PI * 2);
    ctx.fill();

    // 捏合：往里缩的同心圈，强化「正在收拢」
    if (isPinch) {
      for (let i = 0; i < 2; i++) {
        const ph = ((t * 1.8 + i * 0.5) % 1);
        const rr = 90 * (1 - ph) + 14;
        ctx.strokeStyle = 'rgba(' + col + ', ' + (0.5 * (1 - ph) * pinchAmt).toFixed(3) + ')';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(hand.x, hand.y, rr, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (isPoint) {
      // 伸手指：一圈轨道环 + 几个沿环跑的点，暗示「粒子在绕着转」
      const ringR = 54 + 40 * Math.sin(orbitAngle * 0.7);
      ctx.strokeStyle = 'rgba(' + col + ', ' + (0.30 * pointAmt).toFixed(3) + ')';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(hand.x, hand.y, ringR, 0, Math.PI * 2);
      ctx.stroke();

      for (let i = 0; i < 3; i++) {
        const a = orbitAngle * 1.6 + i * (Math.PI * 2 / 3);
        ctx.fillStyle = 'rgba(' + col + ', ' + (0.65 * pointAmt).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(hand.x + Math.cos(a) * ringR, hand.y + Math.sin(a) * ringR, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // 张开：原来的扩散水纹
      for (let i = 0; i < 2; i++) {
        const ph = ((t * 0.9 + i * 0.5) % 1);
        const rr = 16 + ph * 58;
        ctx.strokeStyle = 'rgba(' + col + ', ' + (0.22 * (1 - ph)).toFixed(3) + ')';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(hand.x, hand.y, rr, 0, Math.PI * 2);
        ctx.stroke();
      }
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

    stepGesture(dt);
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
      const h = hands[0];
      const p = h && h.points && h.points[0];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        // 识别手部状态，用来驱动粒子。
        //
        // 不能只看 hand.gesture（模型分类会抖，且 'None' 很常见），
        // 再加一层几何判据兜底：
        //   捏合 = 拇指尖和食指尖挨得很近（按手掌尺寸归一化）
        //   手指 = 食指明显比中指伸得远，或模型直接说 Pointing_Up
        const gname = h.gesture || 'None';
        let gyro = 'open';

        const thumb = h.points[4];
        const index = h.points[8];
        const middle = h.points[12];

        if (thumb && index && middle) {
          const handScale = Math.hypot(p.x - middle.x, p.y - middle.y) || 1;
          const pinchRatio = Math.hypot(thumb.x - index.x, thumb.y - index.y) / handScale;

          const dIndex = Math.hypot(index.x - p.x, index.y - p.y);
          const dMiddle = Math.hypot(middle.x - p.x, middle.y - p.y);

          if (pinchRatio < 0.30 || gname === 'Closed_Fist') {
            gyro = 'pinch';
          } else if (gname === 'Pointing_Up' || (dIndex > dMiddle * 1.18 && pinchRatio > 0.42)) {
            gyro = 'point';
          }
        }

        hand = { x: p.x, y: p.y, gyro };
        gestureName = gyro;
        ok = true;
      }
    }
    if (!ok) { hand = null; prevHand = null; gestureName = ''; }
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

  return {
    init, stop, setHands, renderStatus,
    /** 调试用：查看手势缓动的内部状态（不参与游戏逻辑） */
    __state() {
      return {
        hasHand: !!hand,
        hand: hand ? { x: Math.round(hand.x), y: Math.round(hand.y), gyro: hand.gyro } : null,
        pinchAmt: +pinchAmt.toFixed(3),
        pointAmt: +pointAmt.toFixed(3),
        orbitAngle: +orbitAngle.toFixed(2),
        // 亮点离手的平均距离：捏合时应该明显变小
        avgSparkDist: _dbgCount ? Math.round(_dbgSumDist / _dbgCount) : -1,
        sparkCount: _dbgCount,
      };
    },
  };
})();
