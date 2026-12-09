/**
 * 打击特效 & 长按特效
 * ---------------------------------------------------------------------------
 * 参考 maimai 街机的实际表现。
 *
 * ============================ HitFX：一次命中 ============================
 * 由四层叠加：
 *   ① 核心闪光  —— 命中瞬间一团白，极短（~90ms）
 *   ② 扩散光环  —— 两圈判定色圆环向外扩散
 *   ③ 星星碎片  —— ★ 两种星形，这是重点：
 *        · 五角星（大）：经典五角星，慢慢自转，实心带高光
 *        · 四角星（小）：细长的四芒星，**内发光** ——
 *          中心白热，往外过渡到判定色，边缘透明
 *      两种星按【均匀角度】排列（不是乱撒），所以整体是规则的对称图形，
 *      和原版一样有「向外炸开」的秩序感。
 *   ④ 判定色冲击 —— 很淡的实心圆先胀后缩，给打击分量感
 *
 * ============================ HoldFX：长按持续 ============================
 * 长按不是一次性特效，而是「按住期间一直在发光」：
 *   · 持续的光波：一圈圈从头部往外扩，循环不停（光波高亮）
 *   · 随机外飞光点：比打击碎片大、初速高、阻力小，所以飞得又大又远
 *
 * 对外接口：
 *   HitFX.spawn(x, y, grade) / HitFX.draw() / HitFX.clear()
 *   HoldFX.emit(x, y, col)   / HoldFX.draw() / HoldFX.clear()
 */

const HitFX = (function () {
  'use strict';

  // 各判定等级的表现参数
  //   five ：大五角星数量（4 = 上下左右，完整十字）
  //   four ：小四芒星数量（4 = 四个对角，穿插在五角星之间）
  //   rings：光环层数
  //   spread / size / flash：飞散速度、尺寸、核心闪光强度
  const GRADE_STYLE = {
    perfect: { five: 4, four: 4, rings: 2, spread: 5.0, size: 1.00, flash: 1.0 },
    great:   { five: 4, four: 4, rings: 2, spread: 4.6, size: 0.95, flash: 0.85 },
    good:    { five: 2, four: 2, rings: 1, spread: 3.8, size: 0.85, flash: 0.68 },
    miss:    { five: 0, four: 0, rings: 1, spread: 0,   size: 0,    flash: 0 },
  };

  // 判定等级对应的主色
  const GRADE_COLOR = {
    perfect: [255, 59, 107],   // 红
    great:   [255, 213, 74],   // 黄
    good:    [61, 220, 132],   // 绿
    miss:    [74, 144, 226],   // 蓝
  };

  let flashes = [];
  let rings = [];
  let stars = [];
  let pulses = [];

  const LIFE = {
    flash: 90,
    ring1: 380,
    ring2: 560,
    star: 640,
    pulse: 300,
  };

  function clear() {
    flashes.length = 0;
    rings.length = 0;
    stars.length = 0;
    pulses.length = 0;
  }

  /**
   * 生成一次打击特效。
   * @param {number} x 屏幕坐标
   * @param {number} y 屏幕坐标
   * @param {string} grade 'perfect' | 'great' | 'good' | 'miss'
   */
  function spawn(x, y, grade) {
    const style = GRADE_STYLE[grade] || GRADE_STYLE.good;
    const col = GRADE_COLOR[grade] || GRADE_COLOR.good;
    const now = millis();

    // ---- ① 核心闪光 ----
    if (style.flash > 0) {
      flashes.push({
        x, y, start: now, life: LIFE.flash,
        r0: 8, r1: 46 * style.flash,
        alpha: 230 * style.flash,
      });
    }

    // ---- ② 扩散光环 ----
    for (let i = 0; i < style.rings; i++) {
      rings.push({
        x, y, start: now + i * 70,
        life: i === 0 ? LIFE.ring1 : LIFE.ring2,
        r0: 12 + i * 6,
        r1: (i === 0 ? 78 : 118) * (grade === 'perfect' ? 1.15 : 1),
        weight: i === 0 ? 5 : 3,
        col,
        alpha: i === 0 ? 235 : 150,
      });
    }

    // ---- ③ 星星碎片（大五角星 + 小四芒星）----
    //
    // 布局是【严格的十字对称】：
    //   上下左右 4 个大五角星（0°/90°/180°/270°）
    //   4 个小四芒星穿插在 45°/135°/225°/315° 的对角线上
    // 这正好是一个「米」字形，是参考图里那种规则的对称图形。
    //
    // 尺寸比之前小很多：五角星 8~11（原来 11~16 明显太大），
    // 四角星 4~6（原来 5.5~9）。四角星躲在五角星之间的空档里，
    // 才有「大星为主、碎星为辅」的层次，而不是挤成一团。
    const nFive = style.five;
    const nFour = style.four;

    // ---- 上下左右：大五角星 ----
    // 4 颗正好落在 90° 的整数倍上，星星尖端朝外
    const FIVE_ANGLES = nFive >= 4
      ? [-HALF_PI, 0, HALF_PI, PI]                          // 上 / 右 / 下 / 左
      : [-HALF_PI, HALF_PI].slice(0, Math.max(1, nFive));    // 少的时候只留上下
    for (let i = 0; i < FIVE_ANGLES.length; i++) {
      const ang = FIVE_ANGLES[i];
      const sp = style.spread * 1.0;
      stars.push({
        kind: 'five',
        x, y,
        vx: cos(ang) * sp,
        vy: sin(ang) * sp,
        size: random(8, 11) * style.size,
        angle: ang + HALF_PI,                 // 星尖朝外
        spin: random(-0.06, 0.06),            // 大星几乎不转，保持对称
        start: now + i * 10,
        life: LIFE.star * random(0.95, 1.1),
        col,
      });
    }

    // ---- 对角线：小四芒星（内发光）----
    // 落在 45° 的奇数倍上，正好插在四颗五角星中间
    const FOUR_ANGLES = [
      -HALF_PI + PI / 4,      // 右上
      PI / 4,                 // 右下
      HALF_PI + PI / 4,       // 左下
      -HALF_PI - PI / 4,      // 左上
    ];
    for (let i = 0; i < FOUR_ANGLES.length && i < nFour; i++) {
      const ang = FOUR_ANGLES[i];
      const sp = style.spread * 0.72;          // 比五角星飞得慢，留在内侧
      stars.push({
        kind: 'four',
        x, y,
        vx: cos(ang) * sp,
        vy: sin(ang) * sp,
        size: random(6, 9) * style.size,       // 比五角星小，但比之前大一圈
        angle: ang,
        spin: random(-0.04, 0.04),
        start: now + i * 8,
        life: LIFE.star * random(0.8, 1.0),
        col,
        // 每颗四角星的闪烁相位错开，避免同时亮暗
        twinkle: random(0, TWO_PI),
      });
    }

    // ---- ④ 判定色冲击 ----
    pulses.push({
      x, y, start: now, life: LIFE.pulse,
      r0: 16, r1: 64 * style.flash,
      col,
      alpha: 90 * style.flash,
    });
  }

  /**
   * 绘制全部特效。所有计算都基于 millis()，所以暂停时特效也会跟着冻结。
   */
  function draw() {
    const now = millis();

    // ---------- ④ 冲击（最底层）----------
    push();
    noStroke();
    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i];
      const t = (now - p.start) / p.life;
      if (t >= 1) { pulses.splice(i, 1); continue; }
      if (t < 0) continue;
      const grow = t < 0.35 ? (t / 0.35) : 1;
      const shrink = t < 0.35 ? 1 : 1 - (t - 0.35) / 0.65 * 0.35;
      const r = lerp(p.r0, p.r1, grow) * shrink;
      const a = p.alpha * (1 - t) * (1 - t);
      fill(color(p.col[0], p.col[1], p.col[2], a));
      circle(p.x, p.y, r * 2);
    }
    pop();

    // ---------- ③ 星星碎片 ----------
    for (let i = stars.length - 1; i >= 0; i--) {
      const s = stars[i];
      const elapsed = now - s.start;
      if (elapsed > s.life) { stars.splice(i, 1); continue; }
      if (elapsed < 0) continue;

      const t = elapsed / s.life;

      // 位移 + 空气阻力（越飞越慢，比匀速自然）
      s.x += s.vx;
      s.y += s.vy;
      s.vx *= 0.93;
      s.vy *= 0.93;
      s.angle += s.spin;

      // 淡出：先保持一会儿再快速消失，星星不会一出来就发灰
      const a = 255 * (1 - Math.pow(t, 2.4));
      const size = s.size * (1 + t * 0.35);   // 略微胀开

      if (s.kind === 'five') {
        drawFiveStar(s.x, s.y, s.angle, size, s.col, a);
      } else {
        // 四角星：尺寸带一点呼吸（闪烁感）
        const tw = 0.85 + 0.30 * Math.sin(now / 90 + s.twinkle);
        drawFourStar(s.x, s.y, s.angle, size * tw, s.col, a);
      }
    }

    // ---------- ② 扩散光环 ----------
    push();
    noFill();
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      const elapsed = now - r.start;
      if (elapsed > r.life) { rings.splice(i, 1); continue; }
      if (elapsed < 0) continue;

      const t = elapsed / r.life;
      // ease-out：先快后慢，像真的冲击波
      const e = 1 - Math.pow(1 - t, 2.2);
      const rad = lerp(r.r0, r.r1, e);
      const a = r.alpha * (1 - t);

      stroke(color(r.col[0], r.col[1], r.col[2], a));
      strokeWeight(r.weight * (1 - t * 0.6));
      circle(r.x, r.y, rad * 2);
    }
    pop();

    // ---------- ① 核心闪光（最上层）----------
    push();
    noStroke();
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i];
      const t = (now - f.start) / f.life;
      if (t >= 1) { flashes.splice(i, 1); continue; }
      if (t < 0) continue;

      const r = lerp(f.r0, f.r1, t);
      const a = f.alpha * (1 - t);
      fill(255, 255, 255, a);
      circle(f.x, f.y, r * 1.15);
      fill(255, 255, 255, a * 0.45);
      circle(f.x, f.y, r * 2.0);
    }
    pop();
  }

  /**
   * 五角星：经典五芒，实心 + 中心高光。
   *
   * 顶点顺序是「外点 → 内点」交替，这样描出来的就是标准五角星
   * （不是十边形）。内半径 0.42 是试出来的 ——
   * 太小会变成尖锐的芒刺，太大就胖成圆形。
   */
  function drawFiveStar(x, y, angle, s, col, alpha) {
    push();
    translate(x, y);
    rotate(angle);
    noStroke();
    fill(color(col[0], col[1], col[2], alpha));

    beginShape();
    for (let i = 0; i < 5; i++) {
      const a1 = -HALF_PI + i * TWO_PI / 5;
      vertex(cos(a1) * s, sin(a1) * s);
      const a2 = a1 + TWO_PI / 10;
      vertex(cos(a2) * s * 0.42, sin(a2) * s * 0.42);
    }
    endShape(CLOSE);

    // 中心一小团白，模拟「星芯发亮」
    noStroke();
    fill(255, 255, 255, alpha * 0.55);
    circle(0, 0, s * 0.55);

    pop();
  }

  /**
   * 四角星：细长四芒 + 内发光。
   *
   * 「内发光」用径向渐变实现：中心白热 → 判定色 → 边缘透明。
   * p5 的 fill() 不吃渐变，所以这里直接走底层 canvas 的
   * createRadialGradient，画完再接回 p5 的绘制状态。
   *
   * 四个臂用 0.16 的内凹比例，臂非常细，所以看起来是「闪」而不是「块」。
   */
  function drawFourStar(x, y, angle, s, col, alpha) {
    const c2 = drawingContext;
    if (!c2) return;

    const a01 = Math.max(0, Math.min(1, alpha / 255));
    const rgb = col[0] + ',' + col[1] + ',' + col[2];

    c2.save();
    c2.translate(x, y);
    c2.rotate(angle);

    // 星形路径：4 个长臂 + 4 个内凹点
    c2.beginPath();
    const r = s;
    const k = s * 0.16;     // 内凹点半径（越小臂越细）
    c2.moveTo(0, -r);
    c2.lineTo(k, -k);
    c2.lineTo(r, 0);
    c2.lineTo(k, k);
    c2.lineTo(0, r);
    c2.lineTo(-k, k);
    c2.lineTo(-r, 0);
    c2.lineTo(-k, -k);
    c2.closePath();

    // 内发光：中心【透明】，向外经过判定色，最外也透明。
    //
    // 原来中心是纯白（alpha 全额），在小尺寸上就是一个刺眼的白点 ——
    // 用户反馈「中心是白色的有点突兀」。改成透明中心后，
    // 星星中间会透出底下的背景，只在中间环有一圈等级色的光，
    // 这才是「内发光」应有的样子（发光在内部，核心是空的）。
    const grad = c2.createRadialGradient(0, 0, 0, 0, 0, r);
    grad.addColorStop(0, 'rgba(' + rgb + ',0)');                 // 中心透明
    grad.addColorStop(0.30, 'rgba(' + rgb + ',' + (a01 * 0.35) + ')');  // 内侧微亮
    grad.addColorStop(0.62, 'rgba(' + rgb + ',' + (a01 * 0.85) + ')');  // 发光主环
    grad.addColorStop(1, 'rgba(' + rgb + ',0)');                 // 外沿透明
    c2.fillStyle = grad;
    c2.fill();

    c2.restore();
  }

  /** 当前活跃特效数量（调试用） */
  function count() {
    return flashes.length + rings.length + stars.length + pulses.length;
  }

  /** 调试用：星星的构成（数量 / 尺寸 / 类型） */
  function __debug() {
    const five = stars.filter(function (s) { return s.kind === 'five'; });
    const four = stars.filter(function (s) { return s.kind === 'four'; });
    const avg = function (arr) {
      return arr.length ? +(arr.reduce(function (a, b) { return a + b.size; }, 0) / arr.length).toFixed(2) : 0;
    };
    return {
      fiveCount: five.length,
      fourCount: four.length,
      fiveAvgSize: avg(five),
      fourAvgSize: avg(four),
      rings: rings.length,
      total: count(),
    };
  }

  /** 调试用：每颗星的飞行方向（度），用来检查十字对称 */
  function __angles() {
    const toDeg = function (vx, vy) {
      let d = Math.atan2(vy, vx) * 180 / Math.PI;
      if (d < 0) d += 360;
      return Math.round(d);
    };
    return {
      five: stars.filter(function (s) { return s.kind === 'five'; })
        .map(function (s) { return toDeg(s.vx, s.vy); }).sort(function (a, b) { return a - b; }),
      four: stars.filter(function (s) { return s.kind === 'four'; })
        .map(function (s) { return toDeg(s.vx, s.vy); }).sort(function (a, b) { return a - b; }),
    };
  }

  return { spawn, draw, clear, count, __debug, __angles };
})();


/**
 * ===========================================================================
 * HoldFX —— 长按期间持续的特效
 * ===========================================================================
 * 和 HitFX 分开是因为它【没有起始时刻】：按住多久就发多久，
 * 由 drawHoldNote 每帧调 emit() 往池子里塞新东西。
 *
 *   光波（waves）：一圈圈往外扩，循环不断 —— 这是「持续的光波高亮」
 *   光点（motes）：随机方向飞出去，大、快、飞得远
 */
const HoldFX = (function () {
  'use strict';

  let waves = [];    // 持续扩散的光波
  let motes = [];    // 随机向外的小五角星
  let streaks = [];  // 烟花火花线（从中心向外溅射的直线）

  // 发射间隔：光波稀一点（不然叠成一片），火花密一点才有「烟花」感
  const WAVE_EVERY = 240;   // ms
  const MOTE_EVERY = 90;    // ms（小星星）
  const STREAK_EVERY = 45;  // ms（火花线，最密）

  let lastWaveAt = -9999;
  let lastMoteAt = -9999;
  let lastStreakAt = -9999;
  let streakSeq = 0;      // 火花线的方向序号（用黄金角散开）

  function clear() {
    waves.length = 0;
    motes.length = 0;
    streaks.length = 0;
    lastWaveAt = -9999;
    lastMoteAt = -9999;
    lastStreakAt = -9999;
  }

  /**
   * 每帧调用（按住时）。内部自己节流，不用调用方算间隔。
   * @param {number} x,y 长按头部位置
   * @param {number[]} col RGB 三元组
   */
  function emit(x, y, col) {
    const now = millis();
    const c = col || [255, 213, 74];

    // ---- 持续光波 ----
    if (now - lastWaveAt > WAVE_EVERY) {
      lastWaveAt = now;
      waves.push({
        x, y, start: now,
        life: 640,
        r0: 20,
        r1: 92,
        col: c,
      });
    }

    // ---- 随机外飞的小五角星 ----
    //
    // 参考图里长按期间喷的是小五角星，不是光斑。
    // 尺寸回到之前「小五角星」的量级（3.2~6.5），
    // 比打击特效的大五角星（8~11）小一号，两者不会混淆。
    if (now - lastMoteAt > MOTE_EVERY) {
      lastMoteAt = now;
      const ang = random(TWO_PI);
      // 初速 2.4~5.2：阻力小（见 draw），所以最终飞得远
      const sp = random(2.4, 5.2);
      motes.push({
        x, y,
        ox: x, oy: y,                  // 出生点，__debug 用来算飞行距离
        vx: cos(ang) * sp,
        vy: sin(ang) * sp,
        size: random(3.2, 6.5),        // 小五角星
        start: now,
        life: random(760, 1180),       // 活得久 → 飞得远
        col: c,
        angle: ang,
        spin: random(-0.16, 0.16),     // 小星星转得快一点，有灵气
      });
    }

    // ---- 烟花火花线 ----
    // 每次发一条（间隔 45ms），方向均匀散开 + 少量随机，
    // 这样按住几秒后就是一圈圈细线往外溅，很像烟花。
    if (now - lastStreakAt > STREAK_EVERY) {
      lastStreakAt = now;
      // 用「黄金角」分配方向（137.5°），保证连续发出来的线不会挤在一边
      streakSeq++;
      const ang = streakSeq * 2.39996 + random(-0.25, 0.25);
      const sp = random(3.2, 7.0);      // 初速比星星快，才「溅」得出去
      streaks.push({
        x, y,
        vx: cos(ang) * sp,
        vy: sin(ang) * sp,
        len: random(9, 22),             // 初始线长
        weight: random(1.0, 2.0),
        start: now,
        life: random(360, 620),
        col: c,
      });
    }
  }

  function draw() {
    const now = millis();

    // ---- 光波 ----
    push();
    noFill();
    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i];
      const t = (now - w.start) / w.life;
      if (t >= 1) { waves.splice(i, 1); continue; }
      if (t < 0) continue;

      const e = 1 - Math.pow(1 - t, 2.0);
      const rad = lerp(w.r0, w.r1, e);
      const a = 190 * (1 - t);

      // 两层：外圈粗而淡（光晕），内圈细而亮（波前）
      stroke(color(w.col[0], w.col[1], w.col[2], a * 0.45));
      strokeWeight(6 * (1 - t * 0.5));
      circle(w.x, w.y, rad * 2);

      stroke(color(255, 255, 255, a * 0.75));
      strokeWeight(2.2 * (1 - t * 0.4));
      circle(w.x, w.y, rad * 2);
    }
    pop();

    // ---- 外飞的小五角星 + 烟花火花线 ----
    push();
    noStroke();
    for (let i = motes.length - 1; i >= 0; i--) {
      const m = motes[i];
      const elapsed = now - m.start;
      if (elapsed > m.life) { motes.splice(i, 1); continue; }
      if (elapsed < 0) continue;

      const t = elapsed / m.life;

      // 阻力比打击碎片小很多（0.982 vs 0.93），所以能飞得远
      m.x += m.vx;
      m.y += m.vy;
      m.vx *= 0.982;
      m.vy *= 0.982;
      m.angle += m.spin;

      const a = 235 * (1 - t) * (1 - t * 0.25);
      const s = m.size * (1 - t * 0.35);

      // 外圈光晕（判定色），让星星在暗背景上浮起来
      push();
      noStroke();
      fill(color(m.col[0], m.col[1], m.col[2], a * 0.30));
      circle(m.x, m.y, s * 3.2);
      pop();

      // 小五角星本体
      drawHoldStar(m.x, m.y, m.angle, s, m.col, a);
    }
    pop();

    // ---- 烟花火花线：从中心向外溅射的直线 ----
    //
    // 这是「烟花」最标志性的部分：不是圆点，而是一条条从爆心射出的细线，
    // 边飞边缩短、边淡出。
    push();
    strokeCap(ROUND);
    for (let i = streaks.length - 1; i >= 0; i--) {
      const st = streaks[i];
      const elapsed = now - st.start;
      if (elapsed > st.life) { streaks.splice(i, 1); continue; }
      if (elapsed < 0) continue;

      const t = elapsed / st.life;

      // 线头继续往外飞
      st.x += st.vx;
      st.y += st.vy;
      st.vx *= 0.955;
      st.vy *= 0.955;

      const a = 255 * (1 - t) * (1 - t * 0.4);
      // 线长随生命衰减：刚炸开最长，越飞越短（像烟花散尽）
      const len = st.len * (1 - t * 0.65);
      const inv = 1 / (Math.hypot(st.vx, st.vy) || 1);
      const tx = st.vx * inv * len;
      const ty = st.vy * inv * len;

      // 外层：判定色的粗淡线
      stroke(color(st.col[0], st.col[1], st.col[2], a * 0.45));
      strokeWeight(st.weight * 2.0 * (1 - t * 0.5));
      line(st.x, st.y, st.x - tx, st.y - ty);

      // 内层：亮白的细芯
      stroke(color(255, 255, 255, a * 0.85));
      strokeWeight(st.weight * 0.8 * (1 - t * 0.5));
      line(st.x, st.y, st.x - tx, st.y - ty);
    }
    pop();
  }

  /** 当前活跃数量（调试用） */
  function count() {
    return waves.length + motes.length;
  }

  /**
   * 长按用的小五角星。
   *
   * 和打击特效的大五角星同一套形状（外点/内点交替），
   * 只是更小、更亮，并且中心填白 —— 小尺寸下纯色会糊成一团，
   * 有个亮芯才看得出是「星」。
   */
  function drawHoldStar(x, y, angle, s, col, alpha) {
    push();
    translate(x, y);
    rotate(angle);
    noStroke();

    fill(color(col[0], col[1], col[2], alpha));
    beginShape();
    for (let i = 0; i < 5; i++) {
      const a1 = -HALF_PI + i * TWO_PI / 5;
      vertex(cos(a1) * s, sin(a1) * s);
      const a2 = a1 + TWO_PI / 10;
      vertex(cos(a2) * s * 0.42, sin(a2) * s * 0.42);
    }
    endShape(CLOSE);

    // 星芯的亮点：小尺寸下必须有，否则看不出是星
    noStroke();
    fill(255, 255, 255, alpha * 0.75);
    circle(0, 0, s * 0.62);

    pop();
  }

  /** 调试用：光波/光点的数量与最远飞行距离 */
  function __debug() {
    let maxDist = 0;
    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      const d = Math.hypot(m.x - m.ox, m.y - m.oy);
      if (d > maxDist) maxDist = d;
    }
    const avgSize = motes.length
      ? +(motes.reduce(function (a, b) { return a + b.size; }, 0) / motes.length).toFixed(2)
      : 0;
    return {
      waves: waves.length,
      motes: motes.length,
      streaks: streaks.length,
      avgMoteSize: avgSize,
      maxMoteDist: Math.round(maxDist),
    };
  }

  return { emit, draw, clear, count, __debug };
})();
