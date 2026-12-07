/**
 * 打击特效
 * ---------------------------------------------------------------------------
 * 参考 maimai 街机的打击表现，一次命中由四层叠加而成：
 *
 *   ① 核心闪光    —— 命中瞬间一团白色的实心圆，极短（~90ms）
 *   ② 扩散光环    —— 两圈不同速度的判定色圆环向外扩散
 *   ③ 星芒碎片    —— 8~14 片尖角碎片径向飞散，边飞边转、逐渐淡出
 *   ④ 判定色冲击  —— 一个很淡的实心圆先胀后缩，给打击「分量感」
 *
 * 为什么做成独立的模块：
 *   原来的 spawnHitEffect 只有单一粒子，所有判定看起来一样。
 *   这里按判定等级（PERFECT/GREAT/GOOD）区分强度：
 *     PERFECT 碎片最多、光环最亮、还有一圈金色的外圈
 *     GREAT   中等
 *     GOOD    只有少量碎片和一圈光环
 *
 * 对外接口：
 *   HitFX.spawn(x, y, grade)   在 (x,y) 生成一次打击特效
 *   HitFX.draw()               每帧绘制（在音符之后调用）
 *   HitFX.clear()              清空（重开一局时）
 */

const HitFX = (function () {
  'use strict';

  // 各判定等级的表现参数
  //   shards  ：星芒碎片数量
  //   rings   ：光环层数
  //   spread  ：碎片飞散速度
  //   size    ：碎片尺寸倍率
  const GRADE_STYLE = {
    perfect: { shards: 14, rings: 2, spread: 7.5, size: 1.25, flash: 1.0 },
    great:   { shards: 9,  rings: 2, spread: 6.0, size: 1.0,  flash: 0.8 },
    good:    { shards: 5,  rings: 1, spread: 4.5, size: 0.85, flash: 0.6 },
    miss:    { shards: 0,  rings: 1, spread: 0,   size: 0,    flash: 0 },
  };

  // 判定等级对应的主色
  const GRADE_COLOR = {
    perfect: [255, 59, 107],   // 红
    great:   [255, 213, 74],   // 黄
    good:    [61, 220, 132],   // 绿
    miss:    [74, 144, 226],   // 蓝
  };

  let flashes = [];   // 核心闪光
  let rings = [];     // 扩散光环
  let shards = [];    // 星芒碎片
  let pulses = [];    // 判定色冲击

  const LIFE = {
    flash: 90,
    ring1: 380,
    ring2: 560,
    shard: 620,
    pulse: 300,
  };

  function clear() {
    flashes.length = 0;
    rings.length = 0;
    shards.length = 0;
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

    // ---- ③ 星芒碎片 ----
    const n = style.shards;
    for (let i = 0; i < n; i++) {
      // 均匀分布 + 一点随机抖动，避免看起来像整齐的齿轮
      const base = (i / n) * TWO_PI;
      const ang = base + random(-0.22, 0.22);
      const sp = random(0.75, 1.25) * style.spread;
      shards.push({
        x, y,
        vx: cos(ang) * sp,
        vy: sin(ang) * sp,
        // 越靠前的碎片略大，看起来有层次
        size: random(6, 13) * style.size,
        angle: ang,
        spin: random(-0.28, 0.28),
        start: now,
        life: LIFE.shard * random(0.8, 1.15),
        col,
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

    // ---------- ④ 冲击（先画，在最底层）----------
    push();
    noStroke();
    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i];
      const t = (now - p.start) / p.life;
      if (t >= 1) { pulses.splice(i, 1); continue; }
      if (t < 0) continue;
      // 先快速胀开再收缩，形成「被击中」的鼓包感
      const grow = t < 0.35 ? (t / 0.35) : 1;
      const shrink = t < 0.35 ? 1 : 1 - (t - 0.35) / 0.65 * 0.35;
      const r = lerp(p.r0, p.r1, grow) * shrink;
      const a = p.alpha * (1 - t) * (1 - t);
      const c = color(p.col[0], p.col[1], p.col[2], a);
      fill(c);
      circle(p.x, p.y, r * 2);
    }
    pop();

    // ---------- ③ 星芒碎片 ----------
    for (let i = shards.length - 1; i >= 0; i--) {
      const s = shards[i];
      const elapsed = now - s.start;
      if (elapsed > s.life) { shards.splice(i, 1); continue; }
      if (elapsed < 0) continue;

      const t = elapsed / s.life;

      // 位移 + 空气阻力（越飞越慢，比匀速自然）
      s.x += s.vx;
      s.y += s.vy;
      s.vx *= 0.94;
      s.vy *= 0.94;
      s.angle += s.spin;

      const a = 255 * (1 - t) * (1 - t * 0.3);
      const size = s.size * (1 - t * 0.55);

      drawShard(s.x, s.y, s.angle, size, s.col, a);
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
      // 用 ease-out 让光环「先快后慢」，像真的冲击波
      const e = 1 - Math.pow(1 - t, 2.2);
      const rad = lerp(r.r0, r.r1, e);
      const a = r.alpha * (1 - t);

      stroke(color(r.col[0], r.col[1], r.col[2], a));
      strokeWeight(r.weight * (1 - t * 0.6));
      circle(r.x, r.y, rad * 2);
    }
    pop();

    // ---------- ① 核心闪光（最后画，盖在最上层）----------
    push();
    noStroke();
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i];
      const t = (now - f.start) / f.life;
      if (t >= 1) { flashes.splice(i, 1); continue; }
      if (t < 0) continue;

      const r = lerp(f.r0, f.r1, t);
      const a = f.alpha * (1 - t);
      // 花芯是白色，外圈带一点判定色，看起来更亮
      fill(255, 255, 255, a);
      circle(f.x, f.y, r * 1.15);
      fill(255, 255, 255, a * 0.45);
      circle(f.x, f.y, r * 2.0);
    }
    pop();
  }

  /**
   * 画一片尖角碎片（四角星形），比圆点更像 maimai 的火花。
   */
  function drawShard(x, y, angle, s, col, alpha) {
    push();
    translate(x, y);
    rotate(angle);
    noStroke();
    fill(color(col[0], col[1], col[2], alpha));

    beginShape();
    // 细长的四角星：沿运动方向拉长，形成「飞出去」的速度感
    vertex(0, -s * 1.6);
    vertex(s * 0.28, -s * 0.28);
    vertex(s * 1.6, 0);
    vertex(s * 0.28, s * 0.28);
    vertex(0, s * 1.6);
    vertex(-s * 0.28, s * 0.28);
    vertex(-s * 1.6, 0);
    vertex(-s * 0.28, -s * 0.28);
    endShape(CLOSE);

    pop();
  }

  /** 当前活跃特效数量（调试用） */
  function count() {
    return flashes.length + rings.length + shards.length + pulses.length;
  }

  return { spawn, draw, clear, count };
})();
