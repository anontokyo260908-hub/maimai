/**
 * 首页特效：潮汐五线谱 + 手势演奏 + 按钮悬停
 * ---------------------------------------------------------------------------
 * 只在 #menu 里跑，进游戏后完全停下（不占 CPU）。
 *
 * ============================ 画面结构 ============================
 * 谱面本身是「潮汐」的形状：五条线不再笔直，而是跟着正弦起伏，
 * 像被海流推着走。蓝眼泪的质感则来自线上流动的发光粒子 ——
 * 它们沿着线漂移、在波峰聚集、被手一碰就亮成一片。
 *
 * 上下两段谱：
 *   上段 = 高音谱（高音谱号，G4 附近往上）
 *   下段 = 低音谱（低音谱号，C3 附近往下）
 * 每段五条线，线间距相同 —— 和真的钢琴大谱表一样。
 *
 * ============================ 音高映射 ============================
 * 位置 → 音名：手的高度换算出谱面上的「线/间」位置，再转成 MIDI 音高。
 *   · 上段每一条线和每一个间都是一个音级（line/space 交替）
 *   · 下段同理
 * 默认落在中央 C（C4 / MIDI 60）：手停在两谱中间那条「加线」附近时就是 C4。
 *
 * ============================ 三种手势 ============================
 *   张开   → 手所在高度对应的那一个音（单音）
 *   捏合   → 收缩成「几个相邻音符」的和弦（三度叠置，C-E-G 这样）
 *   手指   → 单个音符的颤音（快速反复触发同一个音）
 *
 * 声音用 WebAudio 直接合成（正弦 + 三角泛音 + 指数衰减包络），
 * 听起来接近电钢琴 / 八音盒，和「蓝眼泪」的冷色调也搭。
 */
const MenuFX = (function () {
  'use strict';

  // -------------------------------------------------------------------------
  // 谱面几何
  // -------------------------------------------------------------------------
  const STAFF_LINES = 5;         // 每段谱 5 条线
  const LINE_GAP = 26;           // 线与线的间距（px）
  const STAFF_SPLIT = 0.5;       // 两段谱在屏幕高度的分界（0.5 = 中间）
  const WAVE_AMP = 22;           // 谱线起伏幅度
  const SAMPLE_STEP = 14;        // 每条线每隔多少 px 采样一次

  // 蓝眼泪粒子：骑在谱线上漂移的发光点
  const SPARKS = 620;

  // 手势
  const HOVER_PAD = 46;

  // -------------------------------------------------------------------------
  // 音高
  // -------------------------------------------------------------------------
  // 中央 C = C4 = MIDI 60。手放在两段谱中间时取这个音。
  const MIDI_CENTER_C = 60;
  // 每跨一个「线/间」（半个线距）走 1 个半音。
  //
  // 为什么不是 2 个半音（音乐上 line→space 是三度）：
  //   2 个半音的话，5 条线 4 个间只覆盖 8 个音级 = 16 个半音，
  //   手稍微一动就撞到音域边界（实测到 C2/C6 就上不去了）。
  //   1 个半音能覆盖完整的 2 个八度 +，上下移动时音阶连续，
  //   而且相邻位置正好是钢琴上相邻的白键/黑键，摸起来更像琴。
  const SEMITONES_PER_STEP = 1;

  // C 大调音阶（半音偏移），用来把「色谱音」吸附到调内音，
  // 避免全是升号（G#5、A#4 这种读起来很怪）。
  const C_MAJOR = [0, 2, 4, 5, 7, 9, 11];

  // 音名表（用于调试 / 潜在显示）
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  function midiToName(midi) {
    const n = NOTE_NAMES[((midi % 12) + 12) % 12];
    const oct = Math.floor(midi / 12) - 1;
    return n + oct;
  }

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  // -------------------------------------------------------------------------
  // DOM / 画布
  // -------------------------------------------------------------------------
  let canvas = null;
  let ctx = null;
  let W = 0;
  let H = 0;
  let dpr = 1;

  let lines = [];              // 谱线：{ y0, amp, k, w, ph, treble, staffIdx }
  let sparks = [];             // 蓝眼泪粒子
  let grid = null;             // 手的拨动速度场
  let prevHand = null;
  let hand = null;             // { x, y, gyro }
  let lastHandSeenAt = 0;      // 最后一次看到手的时刻

  // 手消失多久才算真的离开（毫秒）。
  // MediaPipe 偶尔会漏一帧，如果立刻把 hand 清成 null，
  // 悬停高亮和发声都会一闪一闪。250ms 足够跨过偶发丢帧。
  const HAND_LOST_MS = 250;

  let hotBtnId = null;
  let running = false;
  let initDone = false;        // resize 等一次性监听是否已挂
  let rafId = 0;
  let lastT = 0;
  let phase = 0;
  let statusAcc = 0;

  // 手势缓动
  let pinchAmt = 0;
  let pointAmt = 0;
  let orbitAngle = 0;
  let orbitSpeed = 0;

  // 发声状态
  let lastNoteMidi = -1;       // 上一次发的音（变了才重新触发）
  let lastNoteAt = 0;          // 上次触发的时间（颤音用）
  let vibratoMidi = -1;        // 颤音正在用的音
  let chordRoot = -1;          // 和弦正在用的根音（三种模式各记各的，避免互相污染）
  let modeSign = 'single';     // 'single' | 'chord' | 'tremolo'（调试用）
  let audioReady = false;
  let _noteLog = [];           // 调试：最近发出的音（只在 __state 里读）

  // 颤音间隔：130ms ≈ 7.7Hz，接近人声颤音的速度
  const VIBRATO_MS = 130;

  // 当前手对应的音高信息（给 draw 用，画高亮）
  let handPitch = null;        // { midi, lineY, staff, chord: [midi...] }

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
  // 音频：轻量合成器
  // -------------------------------------------------------------------------
  // 音频
  //
  // 用独立的 AudioContext，但【音量跟游戏的音效旋钮联动】。
  // 为什么独立：首页还没进游戏，game.js 的 audioCtx 可能还没创建；
  //   而且首页音是氛围音，链路和游戏的音效总线分开更干净。
  // 为什么联动：用户希望「一个旋钮管所有音效」，不想为了首页再找一个设置。
  // -------------------------------------------------------------------------
  let actx = null;
  let agate = null;

  // 首页音的基准音量。乘上 settings.sfxVolume 之后才是实际音量。
  // 0.55 是「音效拉满时首页也够响」的刻度 —— 之前写死 0.16 太小声了。
  const HOME_BASE_GAIN = 0.55;

  /** 从 game.js 的设置里读音效音量（读不到就按 0.85 兜底） */
  function sfxVolume() {
    try {
      if (typeof settings !== 'undefined' && settings && typeof settings.sfxVolume === 'number') {
        return Math.max(0, Math.min(1, settings.sfxVolume));
      }
    } catch (e) { /* settings 还没准备好 */ }
    return 0.85;
  }

  /** 当前应该用的总增益 */
  function homeGain() {
    return HOME_BASE_GAIN * sfxVolume();
  }

  function ensureAudio() {
    if (actx) {
      if (actx.state === 'suspended') actx.resume().catch(function () {});
      return true;
    }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return false;
      actx = new Ctx();
      agate = actx.createGain();
      agate.gain.value = homeGain();
      agate.connect(actx.destination);
      if (actx.state === 'suspended') actx.resume().catch(function () {});
      audioReady = true;
      return true;
    } catch (e) {
      audioReady = false;
      return false;
    }
  }

  /**
   * 音效旋钮动了之后调这个，让首页音量立刻跟上。
   *
   * 由 game.js 的音效滑块 onChange 调用（见 bindSettingsUI）。
   * 也兼容每帧轮询：loop 里发现设置变了会自动同步，见 syncVolume。
   */
  function applyVolume() {
    if (!actx || !agate) return;
    try {
      agate.gain.setTargetAtTime(homeGain(), actx.currentTime, 0.02);
    } catch (e) {}
  }

  // 记录上次同步的旋钮值，变化时才写 gain（避免每帧都调 setTargetAtTime）
  let _lastVol = -1;
  function syncVolume() {
    const v = sfxVolume();
    if (v !== _lastVol) {
      _lastVol = v;
      applyVolume();
    }
  }

  /**
   * 弹一个音。
   *
   * 音色：正弦基频 + 三角二次泛音（很轻），配指数衰减包络。
   * 这样是「叮」的一声，接近电钢琴/八音盒，不会像方波那样刺耳。
   *
   * @param {number} midi    MIDI 音高
   * @param {number} gain    音量 0~1
   * @param {number} dur     时长（秒）
   * @param {number} detune  微失谐（音分），和弦时给每个音一点差异更好听
   */
  function pluck(midi, gain, dur, detune) {
    if (!audioReady && !ensureAudio()) return;
    if (!actx || !agate) return;

    // 调试记录：最近发过的音（__state 会读它）
    _noteLog.push({ midi, at: performance.now() });
    if (_noteLog.length > 120) _noteLog.shift();

    const t0 = actx.currentTime;
    const freq = midiToFreq(midi);

    // 主音
    const osc = actx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    if (detune) osc.detune.value = detune;

    // 泛音：高一个八度，很轻，加一点金属感
    const osc2 = actx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = freq * 2;
    const g2 = actx.createGain();
    g2.gain.value = 0.18;

    const env = actx.createGain();
    env.gain.setValueAtTime(0, t0);
    // 极短的起音，然后指数衰减 —— 拨弦/敲击的感觉
    env.gain.linearRampToValueAtTime(gain, t0 + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(env);
    osc2.connect(g2);
    g2.connect(env);
    env.connect(agate);

    osc.start(t0);
    osc2.start(t0);
    osc.stop(t0 + dur + 0.02);
    osc2.stop(t0 + dur + 0.02);

    // 回收
    osc.onended = function () {
      try { env.disconnect(); g2.disconnect(); } catch (e) {}
    };
  }

  /** 停止所有首页音（离开首页时调） */
  function silence() {
    if (actx && actx.state === 'running' && agate) {
      // 把 gate 拉到 0 再恢复，避免残留长音。
      // 恢复时用 homeGain()（跟音效旋钮走），不是写死的数值。
      try {
        agate.gain.cancelScheduledValues(actx.currentTime);
        agate.gain.setTargetAtTime(0, actx.currentTime, 0.02);
        setTimeout(function () {
          if (agate && actx) agate.gain.setTargetAtTime(homeGain(), actx.currentTime, 0.05);
        }, 180);
      } catch (e) {}
    }
    lastNoteMidi = -1;
    vibratoMidi = -1;
  }

  // -------------------------------------------------------------------------
  // 位置 → 音高
  // -------------------------------------------------------------------------
  /**
   * 算出某段谱第 i 条线的屏幕 y。
   *
   * 两段谱之间留一个 LINE_GAP 的「空档」，空档正中是中央 C 的加线，
   * 也就是屏幕正中间 —— 手放这里就是 C4。
   *
   *   高音谱：第 0 条线紧贴空档上方，往上排
   *   低音谱：第 0 条线紧贴空档下方，往下排
   */
  function lineYAt(treble, staffIdx) {
    const splitY = H * STAFF_SPLIT;
    const halfGap = LINE_GAP / 2;      // 空档的一半
    if (treble) {
      return splitY - halfGap - staffIdx * LINE_GAP;
    }
    return splitY + halfGap + staffIdx * LINE_GAP;
  }

  /**
   * 屏幕 y → 音高。全音域，不再裁剪。
   *
   * 以【中央 C】为原点，向上每半个线距 +1 半音，向下 -1 半音。
   * 中央 C 落在两段谱之间那条「加线」上（屏幕正中间），
   * 所以手放在正中间就是 C4 —— 符合「默认中央 C 开始」。
   *
   * 音域：手从屏幕最上移到最下，覆盖 MIDI 0~127（钢琴全部 88 键，
   * 加上两端极少用到的扩展音）。为此 STEP_PX 是按「屏幕高度能装下
   * 整个音域」反推出来的，不再是固定的 LINE_GAP/2。
   *
   * 吸附到 C 大调：否则连续扫过去会得到一堆升号（A#4、G#5），
   * 既不好听也不好看。吸附后上下滑就是 do re mi fa sol la si。
   */
  function yToPitch(y) {
    const splitY = H * STAFF_SPLIT;
    const step = pitchStepPx();        // 一个半音对应多少像素

    const rawSemis = Math.round((splitY - y) / step);
    const midi = clampMidi(snapToCMajor(MIDI_CENTER_C + rawSemis * SEMITONES_PER_STEP));

    return {
      midi,
      staff: y <= splitY ? 'treble' : 'bass',
      steps: rawSemis,
    };
  }

  /**
   * 一个「半音步」在屏幕上占多少像素。
   *
   * 要求：从屏幕最上到最下正好覆盖整个 MIDI 音域（0~127）。
   * 这样才能做到「不限音域、往两边扩张到所有音符」。
   *
   * 屏幕中心是 C4（MIDI 60），所以：
   *   往上需要 60 个半音的空间，往下需要 127-60 = 67 个
   * 取较大的那一边反推步长，保证两端都能到达。
   */
  function pitchStepPx() {
    const splitY = H * STAFF_SPLIT;
    const upPx = splitY;                 // 中心到屏幕顶部
    const downPx = H - splitY;           // 中心到屏幕底部
    const upSemis = 60;                  // C4 → MIDI 0
    const downSemis = 127 - 60;          // C4 → MIDI 127
    // 取更紧的一侧（像素少的）来决定步长，两端都放得下
    return Math.min(upPx / upSemis, downPx / downSemis);
  }

  /** 把任意 MIDI 吸附到最近的 C 大调音（含八度内 7 个音） */
  function snapToCMajor(midi) {
    const oct = Math.floor(midi / 12);
    const pc = ((midi % 12) + 12) % 12;

    // 在该八度里找最近的调内音级
    let best = C_MAJOR[0], bestDist = 99;
    for (let i = 0; i < C_MAJOR.length; i++) {
      const d = Math.abs(C_MAJOR[i] - pc);
      if (d < bestDist) { bestDist = d; best = C_MAJOR[i]; }
    }
    // 也要考虑跨八度更近的情况（比如 pc=11 时，下一个 C 只差 1）
    const dUp = Math.abs(12 - pc);           // 到下一个八度的 C
    if (dUp < bestDist) return (oct + 1) * 12;

    return oct * 12 + best;
  }

  function clampMidi(m) {
    // MIDI 全音域。钢琴 88 键是 A0(21)~C8(108)，这里放开到 0~127
    // 覆盖所有可能的音符，不做人为裁剪。
    return Math.max(0, Math.min(127, m));
  }

  // -------------------------------------------------------------------------
  // 造谱线 / 粒子
  // -------------------------------------------------------------------------
  function resetScene() {
    lines = [];
    for (let treble = 0; treble < 2; treble++) {
      for (let i = 0; i < STAFF_LINES; i++) {
        const t = i / (STAFF_LINES - 1);
        lines.push({
          treble: treble === 1,
          staffIdx: i,
          y0: lineYAt(treble === 1, i),
          // 中间的线起伏大一点，像一片被推开的浪
          amp: WAVE_AMP * (0.45 + 0.55 * Math.sin(t * Math.PI)),
          k: rand(0.0038, 0.0060),
          w: rand(0.45, 0.85) * (treble ? 1 : -1),
          ph: rand(0, Math.PI * 2),
          // 蓝眼泪：越靠中间越亮
          lum: 0.35 + 0.65 * Math.sin(t * Math.PI),
        });
      }
    }

    sparks = [];
    for (let i = 0; i < SPARKS; i++) {
      sparks.push({
        li: Math.floor(rand(0, lines.length)),
        s: rand(0, 1),
        v: rand(0.008, 0.030),
        jitter: rand(-3.0, 3.0),
        size: rand(0.9, 2.3),
        bright: rand(0.45, 1.0),
        hueJit: rand(-14, 14),
      });
    }
  }

  function resetGrid() {
    grid = new Float32Array(36 * 22 * 2);
  }

  // -------------------------------------------------------------------------
  // 谱线在某 x 处的 y 与斜率
  // -------------------------------------------------------------------------
  function lineY(ln, x) {
    return ln.y0 + Math.sin(x * ln.k + phase * ln.w + ln.ph) * ln.amp;
  }

  function lineSlope(ln, x) {
    return Math.cos(x * ln.k + phase * ln.w + ln.ph) * ln.amp * ln.k;
  }

  // -------------------------------------------------------------------------
  // 手的水流场（拨动谱线用）
  // -------------------------------------------------------------------------
  function injectHand(handNow) {
    if (!handNow) { prevHand = null; return; }
    if (!prevHand) { prevHand = { x: handNow.x, y: handNow.y }; return; }

    const dx = handNow.x - prevHand.x;
    const dy = handNow.y - prevHand.y;
    const speed = Math.hypot(dx, dy);
    prevHand = { x: handNow.x, y: handNow.y };
    if (speed < 0.5) return;

    const COLS = 36, ROWS = 22;
    const R = 120;
    const gx0 = Math.max(0, Math.floor((handNow.x - R) / W * COLS));
    const gx1 = Math.min(COLS - 1, Math.floor((handNow.x + R) / W * COLS));
    const gy0 = Math.max(0, Math.floor((handNow.y - R) / H * ROWS));
    const gy1 = Math.min(ROWS - 1, Math.floor((handNow.y + R) / H * ROWS));
    const cellW = W / COLS, cellH = H / ROWS;
    const nx = dx / speed, ny = dy / speed;

    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = (gx + 0.5) * cellW, cy = (gy + 0.5) * cellH;
        const d = Math.hypot(cx - handNow.x, cy - handNow.y);
        if (d > R) continue;
        const w = 1 - d / R;
        const f = w * w * Math.min(speed, 40) * 0.11;
        const k = (gy * COLS + gx) * 2;
        grid[k] += (nx * 0.75 - ny * 0.55) * f;
        grid[k + 1] += (ny * 0.75 + nx * 0.55) * f;
      }
    }
  }

  function decayGrid() {
    for (let i = 0; i < grid.length; i++) grid[i] *= 0.91;
  }

  function gridAt(x, y) {
    const COLS = 36, ROWS = 22;
    const gx = Math.floor(x / W * COLS);
    const gy = Math.floor(y / H * ROWS);
    if (gx < 0 || gy < 0 || gx >= COLS || gy >= ROWS) return null;
    const i = (gy * COLS + gx) * 2;
    return { x: grid[i], y: grid[i + 1] };
  }

  // -------------------------------------------------------------------------
  // 手势 → 发声
  // -------------------------------------------------------------------------
  function stepGesture(dt) {
    const k = Math.min(dt / 16.67, 2.4);
    const wantPinch = hand ? (hand.gyro === 'pinch' ? 1 : 0) : 0;
    const wantPoint = hand ? (hand.gyro === 'point' ? 1 : 0) : 0;

    pinchAmt += (wantPinch - pinchAmt) * (wantPinch > pinchAmt ? 0.30 : 0.12) * k;
    pointAmt += (wantPoint - pointAmt) * (wantPoint > pointAmt ? 0.26 : 0.10) * k;
    orbitSpeed += ((wantPoint ? 0.075 : 0) - orbitSpeed) * 0.12 * k;
    orbitAngle += orbitSpeed * k;

    // ---- 音高与和弦 ----
    if (!hand) {
      handPitch = null;
      lastNoteMidi = -1;
      vibratoMidi = -1;
      return;
    }

    const p = yToPitch(hand.y);
    handPitch = {
      midi: p.midi,
      staff: p.staff,
      // 手在哪条线上（为了画高亮）
      steps: p.steps,
    };

    // 用 performance.now() 而不是 p5 的 millis()：
    // 这个模块不依赖 p5，单独拿出来也能跑。
    const now = performance.now();

    // =====================================================================
    // 发声状态机
    //
    // 三种模式各自独立记「上一个音」，不能共用一个 lastNoteMidi：
    //   张开 → 和弦 → 手指 来回切换时，共用的变量会被另一种模式写坏，
    //   导致切回来该响的时候不响。
    // =====================================================================

    // ---- 捏合：三度叠置的和弦（根音 + 大三度 + 纯五度）----
    if (pinchAmt > 0.55) {
      modeSign = 'chord';
      vibratoMidi = -1;
      // 只在音高变化时才整组重弹，否则每帧都重发会糊成噪声
      if (p.midi !== chordRoot) {
        chordRoot = p.midi;
        // 三个音一起响：根音、+4 半音、+7 半音
        pluck(clampMidi(p.midi), 0.20, 1.6, 0);
        pluck(clampMidi(p.midi + 4), 0.15, 1.5, -4);
        pluck(clampMidi(p.midi + 7), 0.13, 1.4, +4);
      }
      lastNoteMidi = p.midi;
      return;
    }
    chordRoot = -1;

    // ---- 伸手指：单音颤音（同一个音快速反复触发）----
    if (pointAmt > 0.55) {
      modeSign = 'tremolo';
      // 音高变了才重置计时，否则按固定间隔一直重复同一个音
      if (vibratoMidi !== p.midi) {
        vibratoMidi = p.midi;
        lastNoteAt = 0;
      }
      if (now - lastNoteAt > VIBRATO_MS) {
        lastNoteAt = now;
        pluck(p.midi, 0.15, 0.30, 0);
      }
      lastNoteMidi = p.midi;
      return;
    }
    vibratoMidi = -1;

    // ---- 张开：单音（音高变了才响）----
    modeSign = 'single';
    if (p.midi !== lastNoteMidi) {
      lastNoteMidi = p.midi;
      lastNoteAt = now;
      pluck(p.midi, 0.20, 1.1, 0);
    }
  }

  // -------------------------------------------------------------------------
  // 绘制
  // -------------------------------------------------------------------------
  const HUE_TREBLE = 196;    // 高音谱：青蓝（蓝眼泪的主色）
  const HUE_BASS = 258;      // 低音谱：蓝紫

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    // ---- ① 谱线（潮汐形状）----
    for (let li = 0; li < lines.length; li++) {
      const ln = lines[li];
      const hue = ln.treble ? HUE_TREBLE : HUE_BASS;

      const path = new Path2D();
      let prevX = -60, prevY = lineY(ln, prevX);
      let pg = gridAt(prevX, prevY);
      if (pg) { prevX += pg.x * 0.8; prevY += pg.y * 0.8; }

      for (let x = prevX + SAMPLE_STEP; x < W + 60; x += SAMPLE_STEP) {
        let y = lineY(ln, x);
        let xx = x;
        const g = gridAt(x, y);
        if (g) { xx += g.x * 0.8; y += g.y * 0.8; }
        path.moveTo(prevX, prevY);
        path.lineTo(xx, y);
        prevX = xx; prevY = y;
      }

      // 主线：细、偏暗，是「五线谱」的骨架
      ctx.strokeStyle = 'hsla(' + hue + ', 90%, 62%, ' + (0.20 + 0.26 * ln.lum).toFixed(3) + ')';
      ctx.lineWidth = 1.15;
      ctx.stroke(path);

      // 靠近手的那条线额外提亮 —— 让「当前音高」一眼可辨
      if (handPitch && handPitch.staff === (ln.treble ? 'treble' : 'bass')) {
        const targetIdx = Math.round(
          (ln.treble ? (lineYAt(true, 0) - hand.y) : (hand.y - lineYAt(false, 0))) / LINE_GAP
        );
        if (Math.abs(targetIdx - ln.staffIdx) < 0.5) {
          ctx.strokeStyle = 'hsla(' + hue + ', 100%, 78%, 0.55)';
          ctx.lineWidth = 2.2;
          ctx.stroke(path);
        }
      }
    }

    // ---- ② 中央 C 加线（两段谱中间那条短线）----
    drawMiddleC();

    // ---- ③ 谱号 ----
    drawClefs();

    // ---- ④ 蓝眼泪粒子 ----
    drawSparks();

    // ---- ⑤ 手：光晕 + 当前音高提示 ----
    drawHandAura();

    // ---- ⑥ 暗角 ----
    ctx.globalCompositeOperation = 'source-over';
    if (W > 0 && H > 0) {
      const vg = ctx.createRadialGradient(
        W * 0.5, H * 0.5, Math.min(W, H) * 0.30,
        W * 0.5, H * 0.5, Math.max(W, H) * 0.72
      );
      vg.addColorStop(0, 'rgba(4, 8, 16, 0)');
      vg.addColorStop(0.65, 'rgba(4, 8, 16, 0.24)');
      vg.addColorStop(1, 'rgba(4, 8, 16, 0.76)');
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, W, H);
    }
  }

  /** 两段谱中间的中央 C 加线 */
  function drawMiddleC() {
    const splitY = H * STAFF_SPLIT;
    const cx = W * 0.5;
    const len = 62;

    ctx.globalCompositeOperation = 'lighter';
    // 手在中央 C 附近时这条线会亮
    const near = handPitch && Math.abs(handPitch.midi - MIDI_CENTER_C) < 2;
    const a = near ? 0.55 : 0.22;

    ctx.strokeStyle = 'hsla(210, 95%, 74%, ' + a + ')';
    ctx.lineWidth = near ? 2.0 : 1.2;
    ctx.beginPath();
    ctx.moveTo(cx - len / 2, splitY);
    ctx.lineTo(cx + len / 2, splitY);
    ctx.stroke();
  }

  /** 左右两端画谱号（高音谱号 𝄞 / 低音谱号 𝄢） */
  function drawClefs() {
    const splitY = H * STAFF_SPLIT;
    const x = 34;

    ctx.globalCompositeOperation = 'source-over';

    // 高音谱号
    ctx.save();
    ctx.font = '600 54px "Bravura", "Segoe UI Symbol", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'hsla(' + HUE_TREBLE + ', 85%, 70%, 0.30)';
    ctx.fillText('\uD834\uDD1E', x, lineYAt(true, 2));   // 𝄞
    ctx.restore();

    // 低音谱号
    ctx.save();
    ctx.font = '600 48px "Bravura", "Segoe UI Symbol", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'hsla(' + HUE_BASS + ', 85%, 70%, 0.30)';
    ctx.fillText('\uD834\uDD22', x, lineYAt(false, 1));  // 𝄢
    ctx.restore();

    ctx.globalCompositeOperation = 'lighter';
  }

  function drawSparks() {
    for (let i = 0; i < sparks.length; i++) {
      const sp = sparks[i];
      const ln = lines[sp.li];
      if (!ln) continue;

      sp.s += sp.v * 0.016;
      if (sp.s > 1) sp.s -= 1;

      const x = sp.s * (W + 40) - 20;
      let y = lineY(ln, x) + sp.jitter;

      const g = gridAt(x, y);
      let xx = x;
      if (g) { xx += g.x * 1.1; y += g.y * 1.1; }

      // 拖尾沿切线 —— 谱线是波浪，粒子跟着线走
      const slope = lineSlope(ln, x);
      const len = (5 + sp.size * 3.4);
      const inv = 1 / Math.hypot(1, slope);
      const tx = -len * inv;
      const ty = -len * slope * inv;

      const hue = (ln.treble ? HUE_TREBLE : HUE_BASS) + sp.hueJit;
      ctx.strokeStyle = 'hsla(' + hue + ', 100%, 76%, ' +
        (0.30 + 0.45 * sp.bright * ln.lum).toFixed(3) + ')';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xx, y);
      ctx.lineTo(xx + tx, y + ty);
      ctx.stroke();
    }
  }

  function drawHandAura() {
    if (!hand) return;
    const t = performance.now() / 1000;

    const isPinch = pinchAmt > 0.35;
    const isPoint = pointAmt > 0.35 && !isPinch;
    // 青（单音）/ 金（和弦）/ 粉（颤音）
    const col = isPinch ? '255, 213, 74' : (isPoint ? '255, 130, 200' : '120, 225, 255');

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const R = isPinch ? 52 : (isPoint ? 44 : 62);
    const g = ctx.createRadialGradient(hand.x, hand.y, 0, hand.x, hand.y, R);
    g.addColorStop(0, 'rgba(' + col + ', 0.20)');
    g.addColorStop(0.55, 'rgba(' + col + ', 0.07)');
    g.addColorStop(1, 'rgba(' + col + ', 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, R, 0, Math.PI * 2);
    ctx.fill();

    // ---- 当前音高：在手的高度画一条横向指示线 + 音名 ----
    if (handPitch) {
      const splitY = H * STAFF_SPLIT;
      const step = pitchStepPx();
      // 吸附到的那个半音位置（steps 是以中央 C 为原点的半音数）
      const snapY = splitY - handPitch.steps * step;

      ctx.strokeStyle = 'rgba(' + col + ', 0.45)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(hand.x - 130, snapY);
      ctx.lineTo(hand.x + 130, snapY);
      ctx.stroke();
      ctx.setLineDash([]);

      // 音名
      ctx.globalCompositeOperation = 'source-over';
      ctx.font = '600 16px ui-monospace, Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(' + col + ', 0.85)';
      ctx.fillText(midiToName(handPitch.midi), hand.x, snapY - 8);
      ctx.globalCompositeOperation = 'lighter';
    }

    // ---- 手指：颤音时画一圈跳动的环 ----
    if (isPoint) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 15);
      ctx.strokeStyle = 'rgba(' + col + ', ' + (0.30 + 0.30 * pulse).toFixed(3) + ')';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(hand.x, hand.y, 26 + 5 * pulse, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ---- 捏合：和弦时画三个向上散开的亮点 ----
    if (isPinch) {
      for (let i = 0; i < 3; i++) {
        const a = -Math.PI / 2 + (i - 1) * 0.5;
        const rr = 30 + 6 * Math.sin(t * 3 + i);
        ctx.fillStyle = 'rgba(' + col + ', 0.6)';
        ctx.beginPath();
        ctx.arc(hand.x + Math.cos(a) * rr, hand.y + Math.sin(a) * rr, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // 手势识别
  // -------------------------------------------------------------------------
  function setHands(hands) {
    let ok = false;
    if (hands && hands.length) {
      const h = hands[0];
      const p = h && h.points && h.points[0];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        const gname = h.gesture || 'None';
        let gyro = 'open';
        const thumb = h.points[4], index = h.points[8], middle = h.points[12];
        if (thumb && index && middle) {
          const handScale = Math.hypot(p.x - middle.x, p.y - middle.y) || 1;
          const pinchRatio = Math.hypot(thumb.x - index.x, thumb.y - index.y) / handScale;
          const dIndex = Math.hypot(index.x - p.x, index.y - p.y);
          const dMiddle = Math.hypot(middle.x - p.x, middle.y - p.y);
          if (pinchRatio < 0.30 || gname === 'Closed_Fist') gyro = 'pinch';
          else if (gname === 'Pointing_Up' || (dIndex > dMiddle * 1.18 && pinchRatio > 0.42)) gyro = 'point';
        }
        hand = { x: p.x, y: p.y, gyro };
        lastHandSeenAt = performance.now();
        ok = true;
      }
    }

    // 摄像头偶尔会掉一帧（hands 变空），这时不要把 hand 清掉：
    // 手其实还在，只是这一帧没识别到。保留一会儿，避免手势忽有忽无。
    if (!ok) {
      const idle = performance.now() - lastHandSeenAt;
      // lastHandSeenAt 为 0 表示从没见过手 —— 此时 idle 是「页面打开至今」，
      // 肯定大于阈值，清空是对的。见过手之后才按时间窗保留。
      if (lastHandSeenAt === 0 || idle > HAND_LOST_MS) {
        hand = null;
        prevHand = null;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 悬停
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
      if (hotBtnId) { const o = el(hotBtnId); if (o) o.classList.remove('hand-hover'); }
      if (found) { const n2 = el(found); if (n2) n2.classList.add('hand-hover'); }
      hotBtnId = found;
    }
  }

  // -------------------------------------------------------------------------
  // 状态面板
  // -------------------------------------------------------------------------
  function statusItems() {
    const songOk = safe(() => typeof songReady === 'function' && songReady(), false);
    const chartOk = safe(() => typeof chartNotes !== 'undefined' && chartNotes.length > 0, false);
    const camOk = safe(() => cameraReady === true, false);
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
      let extra = '';
      if (!it.ok) {
        if (it.state === 'loading') extra = ' ' + (it.pct || 0) + '%';
        else if (it.state === 'fail') extra = ' 不可用';
        else extra = ' …';
      }
      const cls = it.ok ? 'ok' : (it.state === 'fail' ? 'fail' : 'wait');
      return '<span class="ms-pill ' + cls + '"><i></i>' + it.k + extra + '</span>';
    }).join('');

    const gest = items[items.length - 1];
    let hint;
    if (allOk) hint = '手在谱上移动选音高 · 捏合 = 和弦 · 手指 = 颤音';
    else if (gest.state === 'fail') hint = '手势模型加载失败，可用鼠标操作；刷新页面可重试';
    else hint = '正在加载手势模型，完成后即可用手势演奏';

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
      if (audioReady) silence();
      lastT = now;
      return;
    }

    const dt = lastT ? Math.min(now - lastT, 60) : 16.67;
    lastT = now;
    phase += dt * 0.001;

    // 音量跟着设置里的音效旋钮走：用户拧滑块时这里自动跟上。
    syncVolume();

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
  function init() {
    canvas = el('menu-fx');
    if (!canvas) return false;
    ctx = canvas.getContext('2d');
    if (!ctx) return false;

    resize();
    resetGrid();
    resetScene();
    renderStatus();

    // 音频必须等用户第一次交互 —— 浏览器自动播放策略。
    // 这里挂在一次性监听上，用户点/碰任意处就会解锁。
    const unlock = function () {
      ensureAudio();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);

    // resize 监听只挂一次，重复 init 时不要把同一个回调挂多份
    if (!initDone) {
      window.addEventListener('resize', function () {
        resize();
        resetScene();
      });
      initDone = true;
    }

    // 允许 stop() 之后再次 init()：把循环重新拉起来
    if (!running) {
      running = true;
      lastT = 0;                 // 重置，避免 dt 用上一次的旧值
      rafId = requestAnimationFrame(loop);
    }
    return true;
  }

  function stop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    running = false;
    silence();
  }

  return {
    init, stop, setHands, renderStatus, silence, applyVolume,
    /** 调试用：手动推进一帧（测试音高映射时不依赖 rAF） */
    __tick(dt) {
      stepGesture(dt || 16.7);
      draw();
    },
    /** 调试用：查看手势与音高状态 */
    __state() {
      return {
        hasHand: !!hand,
        hand: hand ? { x: Math.round(hand.x), y: Math.round(hand.y), gyro: hand.gyro } : null,
        pinchAmt: +pinchAmt.toFixed(3),
        pointAmt: +pointAmt.toFixed(3),
        pitch: handPitch ? {
          midi: handPitch.midi,
          name: midiToName(handPitch.midi),
          staff: handPitch.staff,
          steps: handPitch.steps,
        } : null,
        lastNoteMidi,
        lastNoteName: lastNoteMidi >= 0 ? midiToName(lastNoteMidi) : null,
        vibratoMidi,
        chordRoot,
        mode: modeSign,
        audioReady,
        // 最近发声记录（调试用）：[{ midi, at }]
        notes: _noteLog.slice(-24).map(function (x) {
          return { midi: x.midi, name: midiToName(x.midi), at: Math.round(x.at) };
        }),
      };
    },
  };
})();

// 自动启动。
//
// 脚本放在 body 末尾，正常情况下 DOM 已经就绪；但用 defer / 动态插入时
// 可能还没解析完，所以两个分支都要处理。
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', function () { MenuFX.init(); });
} else {
  MenuFX.init();
}
