/**
 * 首页特效：彩色粒子糅合 + 手势悬停
 * ---------------------------------------------------------------------------
 * 只在 #menu 里跑，进游戏后完全停下（不占 CPU）。
 *
 * 两块内容：
 *   ① 粒子糅合 —— 一群彩色光点缓慢流动；靠近彼此时互相吸引、连线、
 *      色相逐渐趋同，看起来像「两团颜色揉在一起」。颜色直接用 HSL 全色环，
 *      不锁主题色 —— 深色底上更容易出彩。
 *   ② 手势悬停 —— 手掌位置落在某个按钮的感应区里，就把那个按钮点亮。
 *      摄像头和手势模型都就绪后才生效；没就绪时面板会提示还差什么。
 *
 * 粒子用预渲染的光斑贴图绘制，避开了每帧 createRadialGradient 和 shadowBlur
 * 这两条最贵的路径 —— 110 个粒子在 60fps 下毫无压力。
 */
const MenuFX = (function () {
  'use strict';

  const COUNT = 110;          // 粒子数：够密，又不至于糊成一团
  const LINK_DIST = 116;      // 两个粒子多近算「糅在一起」
  const HOVER_PAD = 46;       // 按钮感应区比按钮本身外扩多少像素
  const SPRITE_N = 24;        // 全色环切成 24 份做贴图
  const SPRITE_PX = 64;

  let canvas = null;
  let ctx = null;
  let W = 0;
  let H = 0;
  let dpr = 1;

  let parts = [];
  let sprites = [];
  let hand = null;            // { x, y } 当前手掌位置；null = 没识别到
  let hotBtnId = null;        // 当前被手悬停的按钮 id
  let running = false;
  let rafId = 0;
  let lastT = 0;
  let phase = 0;              // 流动相位，让整体缓慢变化
  let statusAcc = 0;

  // -------------------------------------------------------------------------
  // 工具
  // -------------------------------------------------------------------------
  function el(id) { return document.getElementById(id); }

  /** 安全读 game.js 里的顶层 let 绑定（TDZ / 未定义都吞掉） */
  function safe(fn, dflt) {
    try { return fn(); } catch (e) { return dflt; }
  }

  function menuVisible() {
    const m = el('menu');
    return !!m && !m.hidden && m.offsetParent !== null;
  }

  function rand(a, b) { return a + Math.random() * (b - a); }

  // -------------------------------------------------------------------------
  // 预渲染：全色环切 24 份的柔光斑
  // -------------------------------------------------------------------------
  function makeSprites() {
    sprites = [];
    for (let i = 0; i < SPRITE_N; i++) {
      const hue = (i / SPRITE_N) * 360;
      const c = document.createElement('canvas');
      c.width = SPRITE_PX;
      c.height = SPRITE_PX;
      const g = c.getContext('2d');
      const half = SPRITE_PX / 2;
      const grad = g.createRadialGradient(half, half, 0, half, half, half);
      // 中心偏白 → 中段上色 → 边缘透明，叠在 'lighter' 上就是「光」
      grad.addColorStop(0.00, 'hsla(' + hue + ', 100%, 88%, 1)');
      grad.addColorStop(0.28, 'hsla(' + hue + ', 100%, 68%, 0.72)');
      grad.addColorStop(0.62, 'hsla(' + hue + ', 92%, 58%, 0.28)');
      grad.addColorStop(1.00, 'hsla(' + hue + ', 90%, 55%, 0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
      sprites.push(c);
    }
  }

  // -------------------------------------------------------------------------
  // 粒子
  // -------------------------------------------------------------------------
  function spawn(n) {
    for (let i = 0; i < n; i++) {
      parts.push({
        x: rand(0, W),
        y: rand(0, H),
        vx: rand(-0.28, 0.28),
        vy: rand(-0.28, 0.28),
        hue: rand(0, 360),
        // 色相漂移速度：让每个点自己慢慢变色，整体就不会只有几种颜色
        hueV: rand(-0.09, 0.09),
        r: rand(9, 26),          // 光斑半径（绘制尺寸 = r * 4）
        a: rand(0.30, 0.72),     // 基础透明度
        ph: rand(0, Math.PI * 2),
      });
    }
  }

  function resetParticles() {
    parts = [];
    spawn(COUNT);
  }

  /**
   * 流场：两层正弦叠加，近似 curl noise 的效果，但便宜得多。
   * 粒子顺着这个场漂，看起来像有暗流在推。
   */
  function flow(x, y, t) {
    const a = Math.sin(x * 0.0037 + t * 0.55) + Math.cos(y * 0.0041 - t * 0.42);
    const b = Math.cos(x * 0.0031 - t * 0.47) + Math.sin(y * 0.0036 + t * 0.51);
    return { x: a * 0.5, y: b * 0.5 };
  }

  function step(dt) {
    const t = phase;
    const k = Math.min(dt / 16.67, 2.2);   // 按帧时长归一化，掉帧也不会乱飞

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];

      // ---- ① 顺流漂移 ----
      const f = flow(p.x, p.y, t);
      p.vx += f.x * 0.012 * k;
      p.vy += f.y * 0.012 * k;

      // ---- ② 被手掌吸引 + 绕着手打转 ----
      // 这一段是「糅合」观感的主要来源：手一靠近，周围的光点就被卷进来，
      // 一边被吸、一边绕着转，像在把颜色揉成一团。
      if (hand) {
        const dx = hand.x - p.x;
        const dy = hand.y - p.y;
        const d2 = dx * dx + dy * dy;
        const R = 280;
        if (d2 < R * R && d2 > 1) {
          const d = Math.sqrt(d2);
          const w = 1 - d / R;
          const pull = w * w * 0.9;
          p.vx += (dx / d) * pull * k;
          p.vy += (dy / d) * pull * k;
          // 切向分量：吸进来的同时带一点旋转，避免全部怼在一点上
          p.vx += (-dy / d) * pull * 0.75 * k;
          p.vy += (dx / d) * pull * 0.75 * k;
        }
      }

      // ---- ③ 阻尼 + 保底速度 ----
      p.vx *= 0.982;
      p.vy *= 0.982;
      const sp = Math.hypot(p.vx, p.vy);
      const MAXV = 3.4;
      if (sp > MAXV) { p.vx = p.vx / sp * MAXV; p.vy = p.vy / sp * MAXV; }
      _sp[i] = sp;

      p.x += p.vx * k;
      p.y += p.vy * k;

      // ---- ④ 色相自己慢慢走 ----
      p.hue = (p.hue + p.hueV * k + 360) % 360;

      // ---- ⑤ 边界回卷（出画面就从对面进来，永远不会空场）----
      const pad = 40;
      if (p.x < -pad) p.x = W + pad;
      else if (p.x > W + pad) p.x = -pad;
      if (p.y < -pad) p.y = H + pad;
      else if (p.y > H + pad) p.y = -pad;
    }

    // ---- ⑥ 粒子之间：互相吸引 + 连线 + 色相趋同 ----
    // 110 个点 = 5995 对，每帧跑一遍完全够用。
    const n = parts.length;
    for (let i = 0; i < n; i++) {
      const a = parts[i];
      for (let j = i + 1; j < n; j++) {
        const b = parts[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > LINK_DIST * LINK_DIST || d2 < 0.01) continue;

        const d = Math.sqrt(d2);
        const w = 1 - d / LINK_DIST;

        // 轻微互吸 —— 这是「糅合」而不是「弹开」的关键
        const pull = w * w * 0.045 * k;
        dx /= d; dy /= d;
        a.vx += dx * pull; a.vy += dy * pull;
        b.vx -= dx * pull; b.vy -= dy * pull;

        // 色相缓慢趋同：两团颜色揉在一起，中间色会过渡出来
        const hueGap = ((b.hue - a.hue + 540) % 360) - 180;
        const mix = w * 0.022 * k;
        a.hue = (a.hue + hueGap * mix + 360) % 360;
        b.hue = (b.hue - hueGap * mix + 360) % 360;

        // 连线：越近越亮，叠在 'lighter' 上像一条发光的丝
        if (d < LINK_DIST * 0.82) {
          const la = w * w * 0.30 * Math.min(a.a, b.a);
          ctx.strokeStyle = 'hsla(' + ((a.hue + b.hue) / 2) + ', 100%, 70%, ' + la + ')';
          ctx.lineWidth = 0.5 + w * 1.5;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }
  }

  // 速度缓存：step 里写、draw 里读，避免重复开方
  const _sp = new Float32Array(512);

  function draw() {
    ctx.clearRect(0, 0, W, H);

    // 'lighter' 让所有光斑叠加成「加色混合」——
    // 两团颜色重叠的地方会自动变亮、变色，这正是「糅合」想要的观感。
    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      // 速度越快越亮，粒子动起来更有生命力
      const boost = 1 + Math.min(_sp[i] || 0, 3) * 0.18;
      const idx = Math.floor(p.hue / 360 * SPRITE_N) % SPRITE_N;
      const size = p.r * 4 * boost;
      ctx.globalAlpha = Math.min(1, p.a * boost) * 0.9;
      ctx.drawImage(sprites[idx], p.x - size / 2, p.y - size / 2, size, size);
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    drawHandCursor();
  }

  function drawHandCursor() {
    if (!hand) return;
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 260);
    const R = hotBtnId ? 30 + pulse * 6 : 24 + pulse * 4;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // 外圈光晕
    const g = ctx.createRadialGradient(hand.x, hand.y, 0, hand.x, hand.y, R * 2.2);
    g.addColorStop(0, 'rgba(120, 230, 255, 0.30)');
    g.addColorStop(1, 'rgba(120, 230, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, R * 2.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    // 准心：和游戏里的手部标识风格一致
    ctx.save();
    ctx.strokeStyle = hotBtnId ? 'rgba(255, 213, 74, 0.95)' : 'rgba(0, 212, 255, 0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, R, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(hand.x - 13, hand.y);
    ctx.lineTo(hand.x + 13, hand.y);
    ctx.moveTo(hand.x, hand.y - 13);
    ctx.lineTo(hand.x, hand.y + 13);
    ctx.stroke();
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
      // 摘掉旧的
      if (hotBtnId) {
        const old = el(hotBtnId);
        if (old) old.classList.remove('hand-hover');
      }
      // 挂上新的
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
      // 不在首页就彻底不干活；顺手把手悬停状态清干净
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

    step(dt);
    draw();
    updateHover();

    statusAcc += dt;
    if (statusAcc > 280) { statusAcc = 0; renderStatus(); }
  }

  // -------------------------------------------------------------------------
  // 对外
  // -------------------------------------------------------------------------
  /** game.js 每帧把识别到的手传进来（没有就传空数组） */
  function setHands(hands) {
    if (!hands || !hands.length) { hand = null; return; }
    const h = hands[0];
    const p = h && h.points && h.points[0];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) { hand = null; return; }
    hand = { x: p.x, y: p.y };
  }

  function init() {
    canvas = el('menu-fx');
    if (!canvas) return false;
    ctx = canvas.getContext('2d');
    if (!ctx) return false;

    makeSprites();
    resize();
    resetParticles();
    renderStatus();
    window.addEventListener('resize', resize);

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

  // 脚本可能在 DOM 之前执行，等 DOM 就绪再初始化
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  return { init, stop, setHands, renderStatus };
})();
