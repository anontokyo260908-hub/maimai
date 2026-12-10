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
  let hand = null;             // 主手：{ x, y, gyro }，决定当前音高
  let hand2 = null;            // 副手：{ x, y, gyro }，只弹自己的音
  let lastHandSeenAt = 0;      // 最后一次看到主手的时刻
  let lastHand2SeenAt = 0;     // 最后一次看到副手的时刻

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
  let audioUnlocked = false;   // 浏览器是否真的允许出声（需要一次真实用户手势）
  let _noteLog = [];           // 调试：最近发出的音（只在 __state 里读）

  // 颤音间隔：130ms ≈ 7.7Hz，接近人声颤音的速度
  const VIBRATO_MS = 130;

  // ---- 防嘈杂的两道闸门（见「张开：单音」那段注释）----
  // MIN_NOTE_GAP：两次单音之间至少隔这么久。
  //   手快速划过音域时，如果不限频，一秒能触发二三十个音，
  //   全部叠在一起就是噪音。
  //   实测：±16px 抖动（真实摄像头的典型值）下，
  //   110ms 仍会触发 16 次/2 秒，偏吵；拉到 200ms 后降到 6~8 次，
  //   听感是「有节奏的点缀」而不是「一片嗡嗡」。
  const MIN_NOTE_GAP = 200;

  // 手停着不动时的「续音」间隔。
  //
  // 光靠「音高变了才响」，静止时 2 秒只发 1 声 —— 听感像没声音。
  // 每 520ms 补一次轻轻的续音，既保持连续听感，
  // 又不会像颤音（130ms）那样密集到糊。
  const SUSTAIN_REPLUCK_MS = 520;

  // 音高稳定性确认：同一个音连续出现几帧才认为「手真的停在这里」
  let pendingMidi = -1;
  let pendingCount = 0;

  // 实际已经发声的音（和 lastNoteMidi 区分：后者还兼做「已处理」标记）
  let lastPlayedMidi = -1;

  // 和弦的节流状态（和弦更厚，间隔要比单音更长）
  let lastChordAt = 0;
  let chordPending = -1;
  let chordPendingCount = 0;

  // 当前手对应的音高信息（给 draw 用，画高亮）
  let handPitch = null;        // 主手 { midi, staff, steps }
  let hand2Pitch = null;       // 副手

  // 副手的独立发声状态（主手用的是 lastNoteMidi / vibratoMidi / chordRoot）
  const h2 = {
    pinch: 0, point: 0,
    lastNote: -1, vibrato: -1, chordRoot: -1, lastAt: 0,
    // 防嘈杂：已发声的音 + 候选音 + 连续帧计数
    played: -1, pending: -1, pendingCount: 0,
  };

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

  // 首页音的基准音量 —— 独立刻度，不再跟随设置里的音效音量。
  //
  // 为什么脱钩：音效旋钮主要服务于游戏内的判定音（那已经调到合适了），
  // 首页的氛围音和它需求差很远 —— 跟着旋钮走的话，
  // 要么判定音太大、要么首页音太小，两头不能同时满足。
  // 现在首页有自己的刻度，改这一个数字就能单独调。
  //
  // 1.1 下的实测峰值：单音约 0.66、和弦约 0.85，都不削波。
  // 移除限幅器后链路不再衰减，同样的增益听起来比之前响。
  const HOME_BASE_GAIN = 1.1;

  /** 首页音的实际总增益（不再读 settings.sfxVolume） */
  function homeGain() {
    return HOME_BASE_GAIN;
  }

  function ensureAudio() {
    if (actx) {
      if (actx.state === 'suspended') {
        actx.resume().then(function () {
          audioUnlocked = (actx.state === 'running');
        }).catch(function () {});
      }
      return true;
    }
    try {
      // ★ 优先复用游戏已经创建好的 AudioContext。
      //
      // 为什么：Chrome 对同一页面里同时存在的 AudioContext 数量有限制，
      // 而且【后创建的那个常常被静默挂起】——
      // 表现就是「游戏内声音正常，首页完全没声音」。
      //
      // 时机很重要：如果首页比游戏先建 context，
      // 就会变成「首页抢到了，但游戏那个才是用户点过的那一个」。
      // 所以这里先等一小会儿，让 game.js 的 ensureSounds() 有机会先跑。
      let shared = null;
      try {
        if (window.__gameAudioCtx && typeof window.__gameAudioCtx.createGain === 'function') {
          shared = window.__gameAudioCtx;
        }
      } catch (e) { /* 忽略 */ }

      if (shared) {
        actx = shared;
        if (actx.state === 'suspended') actx.resume().catch(function () {});
        if (actx.state === 'running') audioUnlocked = true;
        console.log('[首页音] 复用游戏 AudioContext，状态', actx.state);
      } else {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return false;
        actx = new Ctx();
        console.log('[首页音] 新建独立 AudioContext，状态', actx.state);
      }

      // 链路：所有音 → agate（总增益）→ destination
      //
      // 不再挂 DynamicsCompressor。之前为了防削波加了一个限幅器，
      // 但它在 Chrome 里即使 threshold 设到 -1dB 也会持续衰减 10%~15%，
      // 听感明显变小。防削波改由各音源自身的增益保证
      // （三个和弦音之和只有 0.62）。
      //
      // 如果复用了游戏的 context，destination 是同一个，
      // 但我们的 agate 是独立节点，互不影响。
      if (!agate) {
        agate = actx.createGain();
        agate.gain.value = homeGain();
        agate.connect(actx.destination);
      }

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
   * 注意：首页音量已和音效旋钮脱钩，这个函数现在只是「按当前
   * HOME_BASE_GAIN 重设一次增益」，留着是为了外部调用不报错。
   */
  function applyVolume() {
    if (!actx || !agate) return;
    try {
      agate.gain.setTargetAtTime(homeGain(), actx.currentTime, 0.02);
    } catch (e) {}
  }

  // 注意：首页音量已经和设置里的音效旋钮脱钩（见 HOME_BASE_GAIN 的说明），
  // 所以不需要每帧同步音量了。要让首页更响/更轻，
  // 直接改 HOME_BASE_GAIN 即可。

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
    // ★ 每次都尝试 ensureAudio()，而不是「audioReady 就不管」。
    //
    // 之前写成 `if (!audioReady && !ensureAudio()) return;` ——
    // 只要第一次成功过一次，后面就再也不会调用 ensureAudio，
    // 于是 actx.resume() 永远执行不到。
    // 而浏览器在切换标签页、系统省电、或首帧解锁失败时，
    // 会把 AudioContext 置为 suspended，之后就一直没声音。
    // 这就是「后台测试有声、自己播放没声」的第二个原因。
    if (!ensureAudio()) return;
    if (!actx || !agate) return;
    // 再补一道：如果真的在 suspended，主动恢复
    if (actx.state === 'suspended') actx.resume().catch(function () {});

    // 调试记录：最近发过的音（__state 会读它）
    _noteLog.push({ midi, at: performance.now() });
    if (_noteLog.length > 120) _noteLog.shift();

    const t0 = actx.currentTime;
    let freq = midiToFreq(midi);

    // ===================== 极低音上移八度 =====================
    //
    // 26Hz 以下的声音：人耳几乎听不到，绝大多数笔记本喇叭也放不出来，
    // 强行播放只是白白消耗 CPU，还会让混音变浑。
    // 所以低于 55Hz（A1）的音，直接升 1~2 个八度播放 ——
    // 音高关系保留（还是那个音），但落在能听见的频段。
    let octaveShift = 0;
    while (freq < 55 && octaveShift < 2) {
      freq *= 2;
      octaveShift++;
    }

    // ===================== 低频补偿 =====================
    //
    // 问题：低声部（MIDI 20~40，约 26~82Hz）几乎听不见。
    // 原因有三：
    //   ① 人耳对 100Hz 以下的敏感度极低（等响曲线）
    //   ② 笔记本 / 耳机的小喇叭根本还原不出 50Hz 以下
    //   ③ 相同的振幅下，低频的感知响度远低于中频
    //
    // 解决：给低频加「倍频增强」——
    //   在基频之上额外叠一个八度（×2）和一个十二度（×3），
    //   让耳朵通过谐波「推断」出低音的存在（心理声学上的缺失基频效应）。
    //   同时整体提一点增益补偿。
    const isLow = freq < 110;          // A2 以下算低声部
    // 低频增益 1.9 → 1.35：1.9 时实测 C2 峰值到了 1.046，已经削波。
    // 1.35 配合下面的 ×3 谐波，响度够但不失真。
    const lowBoost = isLow ? 1.35 : 1.0;

    // ===================== 高频收敛 =====================
    //
    // 问题：高声部刺耳。
    // 原因：高音的基频本身就在 1~4kHz（人耳最敏感的区域），
    //   再加泛音就冲到了 5~8kHz，那是「刺」的直接来源。
    //
    // 解决：
    //   ① 泛音音量随音高衰减：低音给足（补厚度），高音几乎不给
    //   ② 低通截止频率跟着基频走，始终只放行基频附近，不让高次谐波漏出去
    const isHigh = freq > 700;

    // 泛音比例：低音 0.30（补厚度）→ 中音 0.14 → 高音 0.10
    // 高音从 0.03 提到 0.10：完全不给泛音会让高音太干、太弱（实测 RMS 只有 0.20）。
    // 0.10 保留一点晶莹感，又不至于刺耳。
    const harmRatio = isHigh ? 0.10 : (isLow ? 0.30 : 0.14);

    // 低通截止：始终跟着基频走。
    //
    // ★ 高音的倍数必须 < 2，否则二次泛音（基频×2）会被放过去。
    //   之前用 2.2 倍，C7（2093Hz）的截止是 4600Hz，
    //   正好把 4186Hz 的二次泛音全放进去 —— 实测 4~8kHz 段有 14.4% 能量，
    //   那就是「刺耳」的直接来源。
    //   现在高音用 1.55 倍：C7 → 3244Hz，把 4186Hz 彻底挡在外面。
    //   低音/中音仍用 3.2 倍（它们的高次谐波不刺耳，保留能增加厚度）。
    const cutoff = Math.max(180, Math.min(3200, freq * (isHigh ? 1.55 : 3.2)));

    // 主音：sine。
    // 之前用 triangle 想让它「更实」，但 triangle 的奇次谐波很强，
    // 多个音叠在一起时高次谐波会互相拍频，听起来发毛、发吵。
    const osc = actx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    if (detune) osc.detune.value = detune;

    // 泛音：高八度，比例按音高自适应（见上面的 harmRatio）
    const osc2 = actx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.value = freq * 2;
    const g2 = actx.createGain();
    g2.gain.value = harmRatio;

    // 低音的额外谐波：叠一个十二度（×3），让低音「有存在感」。
    // 只在低声部启用，中高音不需要。
    let osc3 = null, g3 = null;
    if (isLow) {
      osc3 = actx.createOscillator();
      osc3.type = 'sine';
      osc3.frequency.value = freq * 3;
      g3 = actx.createGain();
      g3.gain.value = 0.22;
    }

    // 低通滤波：截止频率跟着基频自适应（见上面的 cutoff）
    const lp = actx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = cutoff;
    lp.Q.value = 0.7;          // 不加共振峰，避免嗡嗡声

    const env = actx.createGain();
    env.gain.setValueAtTime(0, t0);
    // 起音稍微放缓（8ms → 18ms）：太陡的起音会有「咔」的瞬态噪声
    env.gain.linearRampToValueAtTime(gain * lowBoost, t0 + 0.018);

    // 包络形状：起音 → 保持一小段 → 明显衰减 → 收尾
    //
    // 之前是一路 exponentialRamp 到 0.0001，200ms 就掉一半，
    // 听感是「叮一下就没了」，所以怎么调增益都觉得小。
    // 现在加了短暂的 sustain 让它「站住」，但【不能太长】——
    // 保持到 35% 时长会让声音一直很响（实测 1 秒内都不衰减），
    // 糊成一片反而不清楚。取 12% 时长做保持，然后开始衰减。
    const holdEnd = t0 + dur * 0.12;
    // 包络的后续几段也要带上 lowBoost，否则低频只会「起音那一下」响
    const gPeak = gain * lowBoost;
    env.gain.setValueAtTime(gPeak, holdEnd);
    env.gain.exponentialRampToValueAtTime(gPeak * 0.45, t0 + dur * 0.40);
    env.gain.exponentialRampToValueAtTime(gPeak * 0.12, t0 + dur * 0.70);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(env);
    osc2.connect(g2);
    g2.connect(env);
    if (osc3 && g3) {
      osc3.connect(g3);
      g3.connect(env);
    }
    env.connect(lp);
    lp.connect(agate);

    osc.start(t0);
    osc2.start(t0);
    osc.stop(t0 + dur + 0.02);
    osc2.stop(t0 + dur + 0.02);
    if (osc3) {
      osc3.start(t0);
      osc3.stop(t0 + dur + 0.02);
    }

    // 回收
    osc.onended = function () {
      try {
        env.disconnect();
        g2.disconnect();
        if (g3) g3.disconnect();
      } catch (e) {}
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
  /**
   * 谱线 = 每一个可发声的半音都有一条线。
   *
   * 之前是固定 10 条（高音谱 5 + 低音谱 5），跟实际音域完全脱节 ——
   * 手滑到某个音，画面上根本没有对应的线，看起来「线没跟上」。
   *
   * 现在按 MIDI 0~127 逐半音铺线：手在哪，那条线就在哪，一定对得上。
   * 但 128 条线全画出来会糊成一片，所以只画【一个八度内】的 C 大调音级
   * （C D E F G A B，7 条），加上两端的八度记号 —— 视觉上是完整的
   * 五线谱网格，又不会密到看不清。
   *
   * 每条线记住自己的 midi，绘制时按「手离这个音多近」决定亮度。
   */
  function resetScene() {
    lines = [];
    const step = pitchStepPx();

    // 铺满屏幕能显示的每一个 C 大调音（每 12 个半音一个八度，取 7 个调内音）
    const splitY = H * STAFF_SPLIT;
    // 屏幕顶部对应的大致 midi
    const topMidi = MIDI_CENTER_C + Math.ceil((splitY / step) / 1);
    const botMidi = MIDI_CENTER_C - Math.ceil((H - splitY) / step);

    for (let midi = botMidi; midi <= topMidi; midi++) {
      const pc = ((midi % 12) + 12) % 12;
      if (C_MAJOR.indexOf(pc) === -1) continue;   // 只画调内音
      const y0 = splitY - (midi - MIDI_CENTER_C) * step;
      if (y0 < -40 || y0 > H + 40) continue;

      const isC = pc === 0;
      lines.push({
        midi,
        y0,
        // 中途的线（C）画得粗一点、亮一点，像谱表的「主刻度」
        isC,
        // 潮汐起伏：幅度按位置微调，让整片看起来是水而不是尺子
        amp: WAVE_AMP * (0.35 + 0.65 * Math.sin(((y0 / H)) * Math.PI)),
        k: rand(0.0035, 0.0058),
        w: rand(0.42, 0.80) * (y0 < splitY ? 1 : -1),
        ph: rand(0, Math.PI * 2),
        hue: isC ? HUE_C : (y0 < splitY ? HUE_TREBLE : HUE_BASS),
      });
    }

    sparks = [];
    for (let i = 0; i < SPARKS; i++) {
      sparks.push({
        li: Math.floor(rand(0, Math.max(1, lines.length))),
        s: rand(0, 1),
        v: rand(0.008, 0.030),
        jitter: rand(-2.4, 2.4),
        size: rand(0.9, 2.3),
        bright: rand(0.45, 1.0),
        hueJit: rand(-12, 12),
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
      // 只在音高【稳定变化】时才整组重弹。
      //
      // 三个音同时发声，如果跟着手抖每帧重弹，会瞬间叠成几十个振荡器，
      // 那是「嘈杂」最严重的来源。所以和弦也要求：
      //   ① 音高真的变了
      //   ② 距上次至少 220ms（和弦比单音更慢，因为它本来就更「厚」）
      if (p.midi !== chordRoot && now - lastChordAt > 220) {
        // 稳定性确认：连续两帧同一个音才发
        if (p.midi === chordPending) {
          chordPendingCount++;
        } else {
          chordPending = p.midi;
          chordPendingCount = 1;
        }
        if (chordPendingCount >= 3) {
          chordRoot = p.midi;
          chordPendingCount = 0;
          lastChordAt = now;
          chordPending = -1;
          // 三个音一起响：根音、+4 半音、+7 半音。
          //
          // 音量必须压得很低：三个正弦同时达到峰值时，
          // 幅度是【相加】的 —— 实测 0.50+0.40+0.36 = 1.26，
          // 再乘总增益 1.25 就是 1.57，远超削波线 1.0，
          // 削波产生的方波化失真就是「嘈杂刺耳」的直接原因。
          // 现在三者之和 0.62，乘 1.25 约 0.78，留足余量。
          //
          // 失谐（detune）全部为 0：
          //   音分级的失谐会让两个正弦之间产生拍频，
          //   在 2 秒的长音里就是明显的「嗡嗡」抖动，听着发毛。
          pluck(clampMidi(p.midi), 0.26, 2.2, 0);
          pluck(clampMidi(p.midi + 4), 0.21, 2.0, 0);
          pluck(clampMidi(p.midi + 7), 0.19, 1.9, 0);
        }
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
        // 颤音发得很密（130ms 一次），每次音量要小一点，
        // 否则连续的音会叠在一起变得刺耳。
        pluck(p.midi, 0.38, 0.34, 0);
      }
      lastNoteMidi = p.midi;
      return;
    }
    vibratoMidi = -1;

    // ---- 张开：单音 ----
    //
    // ★ 关键是【节流】+【音高吸附】，否则会非常嘈杂。
    //
    // MediaPipe 的手部坐标每帧都在抖（±几个像素），
    // 而半音步长 pitchStepPx() 只有几个像素宽 ——
    // 手停在某个位置不动，p.midi 也会在相邻两三个音之间来回跳。
    // 原来的逻辑「音高变了就重弹」会因此每帧都触发一次，
    // 一秒发几十个音，听起来就是一片咕噜咕噜的噪声。
    //
    // 两道闸门：
    //   ① 音高必须真的变了（用 lastPlayedMidi 记录，而不是每帧比）
    //   ② 距上次发声至少 MIN_NOTE_GAP 毫秒（手快速划过时不至于刷成噪音）
    modeSign = 'single';
    const wantMidi = p.midi;

    // ---- 保底：手停着不动也要「持续有声音」----
    //
    // 只靠「音高变了才响」时，手完全静止 2 秒只发 1 声，
    // 听感就是「没声音」—— 这正是「自己播放没声音」的真正原因之一。
    // 真实乐器按住是持续发声的，这里用「周期性重拨」模拟：
    // 同一个音停着不动，每隔 SUSTAIN_REPLUCK_MS 再轻轻弹一次，
    // 音量递减，听感像余音未落又被补了一下，连绵不断。
    if (wantMidi === lastPlayedMidi && now - lastNoteAt > SUSTAIN_REPLUCK_MS) {
      lastNoteAt = now;
      pluck(wantMidi, 0.26, 1.8, 0);   // 续音比首击轻一点
    }

    if (wantMidi !== lastPlayedMidi && now - lastNoteAt > MIN_NOTE_GAP) {
      // 只有「稳定停留」的音才认 —— 记录候选音，连续两帧都是它才发。
      // 这样抖动产生的一帧噪声会被滤掉。
      if (wantMidi === pendingMidi) {
        pendingCount++;
      } else {
        pendingMidi = wantMidi;
        pendingCount = 1;
      }
      if (pendingCount >= 3) {
        lastPlayedMidi = wantMidi;
        lastNoteMidi = wantMidi;
        lastNoteAt = now;
        pendingCount = 0;
        pluck(wantMidi, 0.55, 1.8, 0);
      }
    }

    // =====================================================================
    // 副手：独立发声
    //
    // 副手不参与「当前音高」（那个由主手独占），
    // 但它自己也能弹 —— 两只手各走各的旋律线，和钢琴两手分工一样。
    // 每个手的「上一个音」状态分开记，否则两手会互相打断。
    // =====================================================================
    stepHand2(dt);
  }

  /**
   * 副手的发声。逻辑和主手一致，但状态独立。
   *
   * 主手负责「决定当前音高 / 驱动画面上那条主音轨」，
   * 副手只负责自己发声 + 自己在屏幕上那一小簇音符。
   */
  function stepHand2(dt) {
    if (!hand2) {
      hand2Pitch = null;
      h2.lastNote = -1;
      h2.vibrato = -1;
      h2.chordRoot = -1;
      return;
    }

    const now = performance.now();
    const pp = yToPitch(hand2.y);
    hand2Pitch = { midi: pp.midi, staff: pp.staff, steps: pp.steps };

    // 副手的手势用自己那一份平滑值
    const k = Math.min(dt / 16.67, 2.4);
    const wantPinch = hand2.gyro === 'pinch' ? 1 : 0;
    const wantPoint = hand2.gyro === 'point' ? 1 : 0;
    h2.pinch += (wantPinch - h2.pinch) * (wantPinch > h2.pinch ? 0.30 : 0.12) * k;
    h2.point += (wantPoint - h2.point) * (wantPoint > h2.point ? 0.26 : 0.10) * k;

    // ---- 捏合：也发和弦，但音量略低（副手是伴奏）----
    if (h2.pinch > 0.55) {
      h2.vibrato = -1;
      if (pp.midi !== h2.chordRoot) {
        h2.chordRoot = pp.midi;
        pluck(clampMidi(pp.midi), 0.18, 2.0, 0);
        pluck(clampMidi(pp.midi + 4), 0.15, 1.8, 0);
        pluck(clampMidi(pp.midi + 7), 0.13, 1.7, 0);
      }
      h2.lastNote = pp.midi;
      return;
    }
    h2.chordRoot = -1;

    // ---- 伸手指：颤音 ----
    if (h2.point > 0.55) {
      if (h2.vibrato !== pp.midi) { h2.vibrato = pp.midi; h2.lastAt = 0; }
      if (now - h2.lastAt > VIBRATO_MS) {
        h2.lastAt = now;
        pluck(pp.midi, 0.26, 0.34, 0);
      }
      h2.lastNote = pp.midi;
      return;
    }
    h2.vibrato = -1;

    // ---- 张开：单音（和主手一样的节流 + 稳定性确认）----
    if (pp.midi !== h2.played && now - h2.lastAt > MIN_NOTE_GAP) {
      if (pp.midi === h2.pending) {
        h2.pendingCount++;
      } else {
        h2.pending = pp.midi;
        h2.pendingCount = 1;
      }
      if (h2.pendingCount >= 3) {
        h2.played = pp.midi;
        h2.lastAt = now;
        h2.pendingCount = 0;
        pluck(pp.midi, 0.40, 1.7, 0);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 绘制
  // -------------------------------------------------------------------------
  const HUE_TREBLE = 196;    // 高音谱：青蓝（蓝眼泪的主色）
  const HUE_BASS = 258;      // 低音谱：蓝紫
  const HUE_C = 178;         // 每个 C（八度主音）：偏青绿，作为「主刻度」

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    // ---- ① 谱线（每个 C 大调音级一条，潮汐形状）----
    //
    // 亮度按「离当前音高多远」决定：
    //   手正对着的那条线 → 全亮 + 加粗（这是「音符所在的线」）
    //   相邻一两个半音的线 → 微亮
    //   其余 → 很淡，只是谱表的底纹
    const step = pitchStepPx();
    for (let li = 0; li < lines.length; li++) {
      const ln = lines[li];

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

      // 离当前音的半音距离
      const semis = handPitch ? Math.abs(ln.midi - handPitch.midi) : 99;
      // 0 → 1.0, 1~2 → 0.45, 其余 → 0.12
      const closeness = semis === 0 ? 1 : (semis <= 2 ? 0.45 : 0);

      const baseA = ln.isC ? 0.26 : 0.13;          // C 线（八度主音）更明显
      const alpha = baseA + closeness * 0.70;
      const width = (ln.isC ? 1.5 : 1.0) + closeness * 2.4;

      ctx.strokeStyle = 'hsla(' + ln.hue + ', 92%, ' +
        (62 + closeness * 22) + '%, ' + alpha.toFixed(3) + ')';
      ctx.lineWidth = width;
      ctx.stroke(path);
    }

    // ---- ② 谱号 + 中央 C 分界线（上高音 / 下低音）----
    // 必须画在谱线之后、音符之前：谱号是背景装饰，
    // 不能让音符盖住它，但也不能盖住音符。
    drawClefs();

    // ---- ③ 蓝眼泪粒子（只在「有音符的线」附近聚成光带）----
    drawSparks();

    // ---- ④ 当前音高的光效（单音 / 和弦 / 颤音 各一套）----
    drawPitchGlyph();

    // ---- ⑤ 手：光晕 ----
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

  /**
   * 当前音高的光效 —— 三种模式三种画法。
   *
   *   单音（张开）：音符所在的线上，粒子向手的位置聚成一团光
   *   和弦（捏合）：3 个音符的光点绕着手转圈
   *   颤音（手指）：单个音符的光点变大变小（呼吸）
   *
   * 这一层是「正在发声」的视觉反馈，比泛泛的谱线亮很多，
   * 所以看起来是「音符在那条线上亮了」，而不是一堆光纤。
   */
  function drawPitchGlyph() {
    if (!hand || !handPitch) return;

    const t = performance.now() / 1000;
    const step = pitchStepPx();
    const splitY = H * STAFF_SPLIT;
    const snapY = splitY - handPitch.steps * step;

    // 当前音所在的线（tone 是吸附后的音，用它的 y）
    const toneY = splitY - (handPitch.midi - MIDI_CENTER_C) * step;

    // 三种模式的主色。
    // 饱和度打到 100%、亮度 84%，是为了盖过底下那层青色谱线 ——
    // 之前用 78% 亮度，混色后看不出是金色还是粉色。
    const isChord = modeSign === 'chord';
    const isTrem = modeSign === 'tremolo';
    const hue = isChord ? 44 : (isTrem ? 320 : 190);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // ===================== 单音：音符沿音轨流动 =====================
    //
    // 效果描述：
    //   音符在这条「音轨」（当前的五线谱线）上从左往右流动，
    //   越靠近识别点中心越大、颜色越亮；
    //   向两侧依次衰减（变小、变暗、变透明）。
    //   每颗音符自己还有呼吸式的大小起伏，所以整体像水流一样连绵。
    if (!isChord && !isTrem) {
      const N = 16;                    // 轨道上的音符数量（少了才不挤）
      const SPAN = 260;                // 单侧延伸距离（px）
      const FLOW_SPEED = 0.22;         // 流动速度（每秒流过多少个单位的相位）
      const fract = function (x) { return x - Math.floor(x); };

      // 流动相位：让整串音符一起往右移动
      const flow = (t * FLOW_SPEED) % 1;

      for (let i = 0; i < N; i++) {
        // ---- 位置：均匀分布在轨道上，整体随时间向右流动 ----
        // i/N 给基础位置，+ flow 让它们整体平移；用 fract 保证循环
        const u = fract(i / N + flow);
        // 映射到 [-1, 1]：0 → 最左，1 → 最右
        const rel = u * 2 - 1;
        const px = hand.x + rel * SPAN;

        // ---- 距中心的归一化距离（0 = 正中，1 = 最远）----
        const dNorm = Math.abs(rel);

        // ---- 亮度 / 尺寸 / 颜色：从中心向两侧衰减 ----
        // 用 1-dNorm 的平方，中心附近亮得更集中
        const focus = Math.pow(1 - dNorm, 2.2);

        // 透明度：中心 0.95 → 边缘 0
        const a = focus * 0.95;
        if (a <= 0.02) continue;

        // ---- 自身呼吸：每颗音符有独立的相位和频率 ----
        // 这样不会整齐划一地一起变大变小，看起来更自然
        const breathPhase = i * 1.7 + t * 2.4;
        const breath = 1 + 0.22 * Math.sin(breathPhase);

        // ---- 尺寸：中心大、两侧小，再乘呼吸 ----
        // 基准 4.6：中心最大时整颗音符约 27 × 58px（约 2.2 倍线距），
        // 符头 17px、符干 38px —— 在这个距离上看得很清楚。
        const sc = (0.65 + 3.95 * focus) * breath;

        // ---- 上下轻微起伏：像音符浮在流动的水面上 ----
        const bob = Math.sin(i * 0.9 + t * 1.8) * 2.2 * (0.3 + dNorm);

        // ---- 颜色：中心用本色，两侧往深色偏 ----
        // 亮度从 82%（中心）降到 52%（边缘），饱和度保持不变
        const light = 52 + 30 * focus;

        // ---- 音符时值：四分 / 八分 / 十六分 ----
        //
        // 之前用 rel<0 决定符干朝向，结果左边符干朝上、右边朝下 ——
        // 那在乐谱里正好是「高音区 / 低音区」的写法，看起来两边是两种东西。
        // 现在符干方向【统一朝上】，左右完全一致，
        // 只靠音符本身的时值区分：符尾越多时值越短。
        //   四分音符 ♩   符尾 0 条（实心符头 + 符干）
        //   八分音符 ♪   符尾 1 条
        //   十六分音符 ♬ 符尾 2 条
        const stemUp = true;

        // 按 0/1/2 循环，三种时值交替出现，像一段有节奏的音型
        // i 从 0 开始，配合流动相位会自然错开
        const flags = i % 3;   // 0 = 四分, 1 = 八分, 2 = 十六分

        drawNoteGlyph(px, toneY + bob, sc, hue, a, flags, stemUp, light);
      }

      // ---- 音轨本身也随流动亮起来 ----
      // 中心一段最亮，两侧渐隐，强化「这条轨道正在发声」
      const g = ctx.createLinearGradient(hand.x - SPAN, 0, hand.x + SPAN, 0);
      g.addColorStop(0, 'hsla(' + hue + ', 100%, 62%, 0)');
      g.addColorStop(0.30, 'hsla(' + hue + ', 100%, 68%, 0.18)');
      g.addColorStop(0.5, 'hsla(' + hue + ', 100%, 84%, 0.62)');
      g.addColorStop(0.70, 'hsla(' + hue + ', 100%, 68%, 0.18)');
      g.addColorStop(1, 'hsla(' + hue + ', 100%, 62%, 0)');
      ctx.strokeStyle = g;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(hand.x - 170, toneY);
      ctx.lineTo(hand.x + 170, toneY);
      ctx.stroke();
    }

    // ===================== 和弦：一圈大小不等的音符绕着手转 =====================
    //
    // 不是光点，也不是「画一条椭圆轨道」——
    // 是一整圈【音符】自己在转，大小、远近、时值都不一样，
    // 像被吸在手里的一团音云。轨道线去掉了（那根圈圈显得很刻意）。
    if (isChord) {
      // 音符数量：比之前的 3 个多得多，才有「一圈」的感觉
      const COUNT = 11;
      const baseR = 66 + 10 * Math.sin(t * 1.6);   // 整体呼吸式涨缩

      for (let k = 0; k < COUNT; k++) {
        // ---- 角度：均匀分布 + 各自转速略有差异 ----
        // 每个音符自己的相位（k * 黄金角）保证它们不会排成整齐一圈，
        // 再叠一个随时间的自转，形成持续流动感。
        const spread = (k / COUNT) * Math.PI * 2;
        const a = orbitAngle * 1.35 + spread;

        // ---- 半径：每个音符离手的距离不同 ----
        // 用黄金角的等差序列（0.618 取模）决定内外档，
        // 比 k%3 的循环更「散」—— 不会出现每 3 个就重复一次的规律感。
        const frac = (k * 0.6180339887) % 1;
        const ringOffset = (frac < 0.33 ? 20 : (frac < 0.66 ? -7 : 9));
        const wobble = Math.sin(t * 1.1 + k * 2.1) * 9;
        const r = baseR + ringOffset + wobble;

        const px = hand.x + Math.cos(a) * r;
        const py = hand.y + Math.sin(a) * r * 0.62;   // 压扁成椭圆，有立体感

        // ---- 大小：明显不同 ----
        // 也是黄金角分配三档，避免「大中小大中小」这种可预测的节奏。
        // 最大 1.85 / 最小 0.72，差 2.5 倍以上。
        const tier = frac < 0.33 ? 0 : (frac < 0.66 ? 1 : 2);
        const baseSc = tier === 0 ? 1.85 : (tier === 1 ? 1.15 : 0.72);
        const breath = 1 + 0.14 * Math.sin(t * 3.2 + k * 1.7);
        const sc = baseSc * breath;

        // ---- 时值：四分 / 八分 / 十六分都有（用另一个序列，和大小不同步）----
        const flags = (k * 5) % 3;

        // ---- 亮度：大的更亮，小的稍暗（有层次）----
        const light = tier === 0 ? 88 : (tier === 1 ? 80 : 72);
        // 透明度也跟大小走，避免小音符太抢眼
        const alpha = tier === 0 ? 0.98 : (tier === 1 ? 0.82 : 0.62);

        // ---- 轻微的切向倾斜 + 自身缓慢自转 ----
        //
        // tilt：跟着公转的角度做一点切向倾斜，像被离心力甩着
        // spin：每颗音符【自己】也在慢慢转，速度各不相同（慢一点更耐看）
        //   用 k * 0.37 做相位错开，避免所有音符同步转到某个角度
        const tilt = Math.sin(a + Math.PI / 2) * 0.22;
        const spin = t * 0.35 * (k % 2 === 0 ? 1 : -1) + k * 0.37;

        // 音符下方一层极淡的光，帮它在暗背景上浮起来
        const gr = sc * 7;
        const gg = ctx.createRadialGradient(px, py, 0, px, py, gr);
        gg.addColorStop(0, 'hsla(' + hue + ', 100%, 76%, ' + (0.16 * alpha).toFixed(3) + ')');
        gg.addColorStop(1, 'hsla(' + hue + ', 100%, 76%, 0)');
        ctx.fillStyle = gg;
        ctx.beginPath();
        ctx.arc(px, py, gr, 0, Math.PI * 2);
        ctx.fill();

        // 音符本体（切向倾斜 + 自身自转，两者叠加）
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(tilt + spin);
        ctx.translate(-px, -py);
        drawNoteGlyph(px, py, sc, hue, alpha, flags, true, light);
        ctx.restore();
      }
    }

    // ===================== 颤音：单个音符变大变小 =====================
    //
    // 不是圆形光点 —— 是【一颗音符】在原地做呼吸式的胀缩。
    // 音符在音轨上（音的线上），位置略高于手的中心，
    // 这样看起来是「那个音在跳动」，而不是手在发光。
    if (isTrem) {
      // 呼吸：1.0 ~ 1.9 倍，速度 15.4 约等于每秒 2.5 次（和颤音的听感对上）
      const breath = 1 + 0.9 * (0.5 + 0.5 * Math.sin(t * 15.4));
      const baseSc = 3.0;                    // 基准大小（比轨道上的音符大）
      const sc = baseSc * breath;

      const px = hand.x;
      // 音符画在音的线上，稍微往上抬一点（符头正落在线上）
      const py = toneY;

      drawNoteGlyph(px, py, sc, hue, 0.96, 1, true, 86);

      // 音符底下一层很淡的光晕，跟着一起胀缩（只是衬底，不抢戏）
      const gg = ctx.createRadialGradient(px, py, 0, px, py, Math.max(1, sc * 11));
      gg.addColorStop(0, 'hsla(' + hue + ', 100%, 80%, ' + (0.30 * breath * 0.6).toFixed(3) + ')');
      gg.addColorStop(1, 'hsla(' + hue + ', 100%, 80%, 0)');
      ctx.fillStyle = gg;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(1, sc * 11), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * 画一个音符（符头 + 符干 + 符尾）。
   *
   * 真正的乐谱音符长这样：
   *   ♪  八分音符 —— 一个斜椭圆符头，右侧一根竖直符干，顶端一撇符尾
   *   ♫  十六分音符 —— 同样的符头，但顶端有两撇符尾
   *
   * 关键的比例关系（这决定了「像不像音符」）：
   *   符头高 ≈ 2.0 单位，宽 ≈ 1.4（斜椭圆）
   *   符干高 ≈ 7 单位（约符头的 3.5 倍，这是乐谱的标准比例）
   *   符尾长度 ≈ 2.5 单位
   * 之前画成圆圈就是因为没有符干和符尾 —— 音符的辨识度全在这根杆上。
   *
   * @param {number} x,y   符头中心
   * @param {number} scale 整体缩放（1 ≈ 12px 高）
   * @param {number} hue   色相
   * @param {number} alpha 透明度
   * @param {number} flags 符尾数量（0 = 四分音符，1 = 八分，2 = 十六分）
   * @param {boolean} stemUp 符干是否朝上
   * @param {number} light 亮度百分比（默认 76；中心亮、两侧暗靠它区分）
   */
  function drawNoteGlyph(x, y, scale, hue, alpha, flags, stemUp, light) {
    const L = light === undefined ? 76 : light;
    const u = scale * 1.10;         // 基本单位
    const headW = 1.7 * u;          // 符头半径（横）
    const headH = 1.15 * u;         // 符头半径（纵）
    const stemH = 7.5 * u;          // 符干长度（约符头的 3.3 倍，乐谱标准比例）
    const dir = stemUp ? -1 : 1;    // 朝上还是朝下

    ctx.save();
    ctx.translate(x, y);

    // ---- 符头：斜椭圆 ----
    ctx.fillStyle = 'hsla(' + hue + ', 95%, ' + L + '%, ' + alpha.toFixed(3) + ')';
    ctx.beginPath();
    ctx.ellipse(0, 0, headW, headH, -0.35, 0, Math.PI * 2);   // 倾斜 20°
    ctx.fill();

    // ---- 符干：从符头右侧竖直伸出 ----
    const stemX = headW * 0.78;
    ctx.strokeStyle = 'hsla(' + hue + ', 95%, ' + L + '%, ' + alpha.toFixed(3) + ')';
    ctx.lineWidth = Math.max(1.0, 0.55 * u);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(stemX, 0);
    ctx.lineTo(stemX, dir * stemH);
    ctx.stroke();

    // ---- 符尾：从符干顶端向右下方弯出去 ----
    // 十六分音符画两撇，八分音符画一撇
    for (let f = 0; f < flags; f++) {
      const topY = dir * (stemH - f * 2.4 * u);
      const len = 2.6 * u;
      ctx.strokeStyle = 'hsla(' + hue + ', 95%, ' + Math.min(96, L + 2) + '%, ' + (alpha * 0.9).toFixed(3) + ')';
      ctx.lineWidth = Math.max(0.9, 0.5 * u);
      ctx.beginPath();
      // 从符干顶端起笔，向下弯（贝塞尔），像手写的一撇
      ctx.moveTo(stemX, topY);
      ctx.bezierCurveTo(
        stemX + len * 0.7, topY + dir * 0.4 * u,
        stemX + len, topY + dir * 1.5 * u,
        stemX + len * 0.85, topY + dir * 2.6 * u
      );
      ctx.stroke();
    }

    ctx.restore();
  }

  /**
   * 左右两端画谱号，并以【中央 C】为界分成上下两段：
   *   上方 = 高音谱号 𝄞（中央 C 以上）
   *   下方 = 低音谱号 𝄢（中央 C 以下）
   *
   * 中央 C 正好在屏幕中线（splitY），所以两段的分界就是那条加线。
   */
  function drawClefs() {
    const splitY = H * STAFF_SPLIT;
    const x = 40;

    ctx.globalCompositeOperation = 'source-over';

    // ---- 高音谱号：放在上半段（中央 C 之上）----
    ctx.save();
    ctx.font = '600 58px "Bravura", "Segoe UI Symbol", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'hsla(' + HUE_TREBLE + ', 88%, 72%, 0.42)';
    // 位置：屏幕中线往上 90px（高音谱的视觉中心）
    ctx.fillText('\uD834\uDD1E', x, splitY - 90);   // 𝄞
    ctx.restore();

    // ---- 低音谱号：放在下半段（中央 C 之下）----
    ctx.save();
    ctx.font = '600 50px "Bravura", "Segoe UI Symbol", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'hsla(' + HUE_BASS + ', 88%, 72%, 0.42)';
    ctx.fillText('\uD834\uDD22', x, splitY + 88);   // 𝄢
    ctx.restore();

    // ---- 中央 C 的分界线：一条横贯屏幕的细线 ----
    // 它同时是两段谱的「分界」和「中央 C 所在的加线」。
    //
    // 但别画太亮 —— 它正好穿过手中心，
    // 一亮起来就会把「手在发光」的错觉带回来，抢掉音符的注意力。
    // 所以用很低的 alpha + 只有 1px 宽。
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, 'hsla(' + HUE_C + ', 95%, 70%, 0.22)');
    grad.addColorStop(0.5, 'hsla(' + HUE_C + ', 95%, 74%, 0.08)');
    grad.addColorStop(1, 'hsla(' + HUE_C + ', 95%, 70%, 0.22)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.moveTo(0, splitY);
    ctx.lineTo(W, splitY);
    ctx.stroke();

    ctx.globalCompositeOperation = 'lighter';
  }

  /**
   * 蓝眼泪粒子。
   *
   * 和之前不同：不再均匀铺在每条线上（那样看起来是一堆平行的光纤），
   * 而是**集中在当前音所在的那条线附近** —— 粒子被「正在响的音」吸过去，
   * 形成一条流动的光带。其余线只有极少量粒子，保持淡淡的海水质感。
   */
  function drawSparks() {
    const step = pitchStepPx();
    const splitY = H * STAFF_SPLIT;
    const toneY = handPitch ? splitY - (handPitch.midi - MIDI_CENTER_C) * step : -9999;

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

      // 拖尾沿切线
      const slope = lineSlope(ln, x);
      const len = (4 + sp.size * 3.0);
      const inv = 1 / Math.hypot(1, slope);
      const tx = -len * inv;
      const ty = -len * slope * inv;

      // ---- 亮度：越靠近「正在响的那条线」越亮 ----
      const distToTone = Math.abs(ln.y0 - toneY);
      const hot = distToTone < 20 ? 1 : (distToTone < 80 ? 0.35 : 0.10);

      const a = (0.10 + 0.62 * hot) * sp.bright;
      if (a < 0.03) continue;

      const hue = ln.hue + sp.hueJit;
      ctx.strokeStyle = 'hsla(' + hue + ', 100%, 78%, ' + a.toFixed(3) + ')';
      ctx.lineWidth = 1.0 + hot * 1.1;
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

    // 手中心的光晕：做得很淡。
    //
    // 「有没有在发声、在哪个音」应该由【音符】来表达（线上流动 / 绕指旋转 / 呼吸），
    // 手只负责标出「识别点在哪」，不该自己抢成主角。
    // 之前中心 alpha 0.20 太亮，看起来像手在发光，现在压到 0.08。
    const R = isPinch ? 46 : (isPoint ? 38 : 54);
    const g = ctx.createRadialGradient(hand.x, hand.y, 0, hand.x, hand.y, R);
    g.addColorStop(0, 'rgba(' + col + ', 0.08)');
    g.addColorStop(0.55, 'rgba(' + col + ', 0.03)');
    g.addColorStop(1, 'rgba(' + col + ', 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, R, 0, Math.PI * 2);
    ctx.fill();

    // ---- 音名显示 ----
    // 具体的「音符光效」由 drawPitchGlyph 负责（线上流动 / 绕指旋转 / 呼吸），
    // 这里只画一个小小的音名标签，避免和那层打架。
    if (handPitch) {
      const splitY = H * STAFF_SPLIT;
      const step = pitchStepPx();
      const snapY = splitY - handPitch.steps * step;

      ctx.globalCompositeOperation = 'source-over';
      ctx.font = '600 15px ui-monospace, Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(' + col + ', 0.72)';
      ctx.fillText(midiToName(handPitch.midi), hand.x, snapY - 10);
      ctx.globalCompositeOperation = 'lighter';
    }

    // ---- 副手：一圈大小不等的小音符绕着它转 + 音名 ----
    //
    // 副手不参与主音轨（那个由主手独占），但它自己在发声，
    // 所以给它一圈音符，说明「这只手也在弹」。
    // 和主手同一套做法：大小分档、半径错落、不带轨道线。
    if (hand2 && hand2Pitch) {
      const t2 = performance.now() / 1000;
      const baseR2 = 28;
      const n2 = 6;

      // 极淡的光斑，标明第二只手的识别点（不是圆圈，是柔光）
      const g2 = ctx.createRadialGradient(hand2.x, hand2.y, 0, hand2.x, hand2.y, baseR2 + 22);
      g2.addColorStop(0, 'rgba(160, 215, 255, 0.06)');
      g2.addColorStop(1, 'rgba(160, 215, 255, 0)');
      ctx.fillStyle = g2;
      ctx.beginPath();
      ctx.arc(hand2.x, hand2.y, baseR2 + 22, 0, Math.PI * 2);
      ctx.fill();

      for (let k2 = 0; k2 < n2; k2++) {
        const a2 = t2 * 1.6 + (k2 / n2) * Math.PI * 2;
        // 半径错落：内外交错，不再是整齐一圈
        const rOff = (k2 % 2 === 0) ? 7 : -5;
        const r2 = baseR2 + rOff + Math.sin(t2 * 1.3 + k2) * 4;
        const px2 = hand2.x + Math.cos(a2) * r2;
        const py2 = hand2.y + Math.sin(a2) * r2 * 0.6;

        // 大小分两档，比主手小一半左右
        const tier2 = k2 % 2;
        const sc2 = (tier2 === 0 ? 0.95 : 0.62) * (1 + 0.12 * Math.sin(t2 * 3 + k2 * 2));

        // 自身缓慢自转（和主手同样的做法，速度再慢一点）
        const spin2 = t2 * 0.28 * (k2 % 2 === 0 ? 1 : -1) + k2 * 0.51;
        ctx.save();
        ctx.translate(px2, py2);
        ctx.rotate(spin2);
        ctx.translate(-px2, -py2);

        drawNoteGlyph(px2, py2, sc2, 205,
          tier2 === 0 ? 0.78 : 0.55, k2 % 3, true, tier2 === 0 ? 82 : 74);

        ctx.restore();
      }

      // 副手的音名（画在下面，和主手区分开）
      ctx.globalCompositeOperation = 'source-over';
      ctx.font = '600 13px ui-monospace, Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(160, 215, 255, 0.60)';
      ctx.fillText(midiToName(hand2Pitch.midi), hand2.x, hand2.y + R2 + 6);
      ctx.globalCompositeOperation = 'lighter';
    }

    // 注意：这里【不再画】手指的跳动环和弦的三个亮点 ——
    // 那些位置现在是音符本身（绕指旋转的音符 / 呼吸的音符），
    // 再叠一层光点只会让画面变浑浊。

    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // 手势识别（支持两只手）
  // -------------------------------------------------------------------------
  /**
   * 从一只手的 landmarks 里判断手势类型。
   */
  function classifyHand(h) {
    const p = h && h.points && h.points[0];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;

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
    return { x: p.x, y: p.y, gyro };
  }

  /**
   * 接住摄像头这一帧的手。
   *
   * 支持两只手：
   *   hand  —— 主手（第一只）：驱动「当前音高」，所有音效和音符光效都跟它走
   *   hand2 —— 副手（第二只）：也能独立发声，并且也会画自己的音符
   *
   * 为什么主/副而不是对等：
   *   两只手都改变「当前音高」会打架 —— 音高必须有唯一来源。
   *   所以主手定调，副手只负责自己的旋律线，各弹各的音。
   */
  function setHands(hands) {
    const now = performance.now();

    // 逐只解析
    const parsed = [];
    if (hands && hands.length) {
      for (let i = 0; i < hands.length && parsed.length < 2; i++) {
        const h = classifyHand(hands[i]);
        if (h) parsed.push(h);
      }
    }

    if (parsed.length > 0) {
      hand = parsed[0];
      lastHandSeenAt = now;
    }
    if (parsed.length > 1) {
      hand2 = parsed[1];
      lastHand2SeenAt = now;
    }

    // 丢帧保护：摄像头偶尔漏一帧，别立刻清空，否则手势会一闪一闪
    if (parsed.length === 0) {
      const idle = now - lastHandSeenAt;
      if (lastHandSeenAt === 0 || idle > HAND_LOST_MS) {
        hand = null;
        prevHand = null;
      }
    }
    if (parsed.length < 2) {
      const idle2 = now - lastHand2SeenAt;
      if (lastHand2SeenAt === 0 || idle2 > HAND_LOST_MS) {
        hand2 = null;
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
    if (allOk) {
      // 浏览器要求「必须有一次真实用户手势」才能出声。
      // 如果一直没解锁，就明确告诉用户点一下页面 ——
      // 否则他会以为是游戏坏了（这正是之前「手势正常但没声音」的原因）。
      hint = audioUnlocked
        ? '手在谱上移动选音高 · 捏合 = 和弦 · 手指 = 颤音'
        : '点击一下页面任意处即可开启声音';
    } else if (gest.state === 'fail') {
      hint = '手势模型加载失败，可用鼠标操作；刷新页面可重试';
    } else {
      hint = '正在加载手势模型，完成后即可用手势演奏';
    }

    html += '<span class="ms-hint' + (!audioUnlocked && allOk ? ' ms-hint-warn' : '') + '">' +
      hint + '</span>';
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

    stepGesture(dt);
    decayGrid();
    injectHand(hand);
    draw();
    updateHover();

    // 定期检查音频是否真的解锁了。
    // AudioContext 的 state 可能被浏览器随时改成 suspended（切换标签页、
    // 系统省电），所以这里每帧顺手同步一下 unlocked 状态，
    // 让提示能正确地在「点击开启声音」和正常提示之间切换。
    if (actx) {
      const running = actx.state === 'running';
      if (running && !audioUnlocked) audioUnlocked = true;
      if (!running && audioUnlocked) audioUnlocked = false;
    }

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
    //
    // 覆盖尽可能多的交互方式：点击 / 触摸 / 键盘 / 鼠标移动都算。
    // 特别是 pointermove —— 用户可能只是把手移到摄像头前演奏，
    // 根本没有点击页面；如果只监听 click，AudioContext 永远解不开。
    const unlock = function () {
      // ★ 先让游戏那边建 context。
      //
      // Chrome 只允许「用户手势触发的那次调用」解挂 AudioContext。
      // game.js 的 ensureSounds() 会建好一个全局 context 并挂到
      // window.__gameAudioCtx，首页再复用它 —— 这样全程只有一个
      // context，不会出现「后建的那个被静默挂起」的问题。
      // 如果首页先建，就成了两个 context，首页那个往往不响。
      try {
        if (typeof ensureSounds === 'function') ensureSounds();
      } catch (e) { /* game.js 还没加载 */ }

      ensureAudio();
      if (actx && actx.state === 'suspended') {
        actx.resume().then(function () {
          audioUnlocked = (actx.state === 'running');
        }).catch(function () {});
      }
    };
    const opts = { passive: true };
    window.addEventListener('pointerdown', unlock, opts);
    window.addEventListener('pointerup', unlock, opts);
    window.addEventListener('pointermove', unlock, opts);
    window.addEventListener('touchstart', unlock, opts);
    window.addEventListener('keydown', unlock, opts);
    window.addEventListener('mousemove', unlock, opts);
    window.addEventListener('wheel', unlock, opts);

    // 主动尝试一次：如果页面打开时就已经有用户手势（比如从游戏返回），
    // 这里能立刻把音频拉起来，不用等下一次点击。
    unlock();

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
    /**
     * 调试用：导出音频内部状态，用来排查「为什么没声音」。
     * 返回 AudioContext 状态、各节点增益、以及实时电平。
     */
    __audio() {
      if (!actx) return { ok: false, reason: 'no AudioContext' };
      return {
        ok: true,
        ctxState: actx.state,
        currentTime: +actx.currentTime.toFixed(2),
        sampleRate: actx.sampleRate,
        destinationChannels: actx.destination.channelCount,
        gateGain: agate ? +agate.gain.value.toFixed(3) : null,
        homeGainExpected: +homeGain().toFixed(3),
        audioReady: audioReady,
        noteLogLen: _noteLog.length,
      };
    },
    /** 调试用：查看手势与音高状态 */
    __state() {
      return {
        hasHand: !!hand,
        hand: hand ? { x: Math.round(hand.x), y: Math.round(hand.y), gyro: hand.gyro } : null,
        // 副手（第二只手）的状态
        hasHand2: !!hand2,
        hand2: hand2 ? { x: Math.round(hand2.x), y: Math.round(hand2.y), gyro: hand2.gyro } : null,
        pitch2: hand2Pitch ? {
          midi: hand2Pitch.midi,
          name: midiToName(hand2Pitch.midi),
          staff: hand2Pitch.staff,
        } : null,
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
        // 谱线概况（调试用）：每条线对应一个半音
        lineCount: lines.length,
        lineMidis: lines.map(function (l) { return l.midi; }),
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
