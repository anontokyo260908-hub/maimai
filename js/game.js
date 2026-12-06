/**
 * 游戏画布渲染（p5.js 全局模式）
 * 中心大圆盘 + 外围 8 个判定点 + 音符（tap / hold / star）。
 *
 * 本文件的时间基准全部统一为「谱面时间」（chartTimeMs），
 * 由音乐播放进度驱动，暂停时冻结。所有音符的 hitTime 都是谱面时间。
 */

// ---------------------------------------------------------------------------
// 音符颜色常量（全部为红/黄，靠形状区分）
// ---------------------------------------------------------------------------
const TAP_COLOR = '#ff3b6b';   // 红：点击音符（--accent）
const HOLD_COLOR = '#ffd54a';  // 黄：长按音符（--hold）
const STAR_COLOR = '#ffd54a';  // 黄：星星滑动音符（与 hold 同色，靠形状区分）
const HOLD_GRAY = '#8a90a0';   // 灰：长按没接住时的颜色
const ROTATION_OFFSET = -Math.PI / 8; // 判定圈整体旋转（-22.5°）

// ---------------------------------------------------------------------------
// 判定常量
// ---------------------------------------------------------------------------
const JUDGE_WINDOWS = { perfect: 100, great: 200, good: 320 }; // 判定时间窗(ms)
const JUDGE_COLORS = {
  perfect: '#ff3b6b', // 红
  great: '#ffd54a',   // 黄
  good: '#3ddc84',    // 绿
  miss: '#4a90e2',    // 蓝
};

// ---------------------------------------------------------------------------
// 全局状态
// ---------------------------------------------------------------------------
let gameStarted = false;
let paused = false;

let notes = [];                     // 当前场上（已生成）的音符
let chartNotes = [];                // 整首谱面（开局一次性生成，按 hitTime 升序）
let spawnCursor = 0;                // 下一个要生成的谱面下标

const BPM = 120;                    // 节拍速度
const BEAT_MS = 60000 / BPM;        // 一拍毫秒数
const STARTUP_DELAY = 4 * BEAT_MS;  // 开局 4 拍倒计时后再出第一个音符

const BASE_NOTE_TRAVEL = 2000;      // 流速 5 时 tap/hold 从圆心到判定圈的毫秒数
const BASE_STAR_TRAVEL = 1500;      // 流速 5 时 star 滑过一段的毫秒数
const HOLD_BEATS = 0.5;             // 长按时值（拍），决定按住多久
const DOUBLE_CHANCE = 0.25;         // 出现「双压」的概率
const NOTE_BUSY_MARGIN = 250;       // 判定点占用时间余量（毫秒）

let judgeCounts = { perfect: 0, great: 0, good: 0, miss: 0 }; // 各判定计数
let particles = [];                 // 命中星星散落粒子
let missEffects = [];               // miss 淡蓝圆环
let emptyEffects = [];              // 空判黄色波纹
const HOLD_TICK_INTERVAL = 50;
let lastHoldTick = 0;
const TICK_BASE_FREQ = 5000;
const TICK_VARIATION = 150;
let song = null;                    // 背景歌曲
let songStarted = false;

// 分数与连击
let score = 0;
let combo = 0;
let maxCombo = 0;
let gameEnded = false;

const SCORE_TABLE = { perfect: 1000, great: 500, good: 100 };

// ---------------------------------------------------------------------------
// 时间轴：统一挂到音乐上
// ---------------------------------------------------------------------------
let clockMode = 'audio';   // 'audio' 用歌曲进度；'wall' 用系统时钟（歌曲加载失败时兜底）
let audioStartWall = 0;    // 歌曲开始播放时的 millis()，用于兜底时钟
let pausedRawTime = 0;     // 暂停瞬间冻结的「原始音乐时间」(ms)

/** 原始音乐时间（毫秒），不含 offset 补偿 */
function rawTimeMs() {
  if (paused) return pausedRawTime;
  if (clockMode === 'audio' && songReady()) return songCurrentTime() * 1000;
  return millis() - audioStartWall;
}

/**
 * 谱面时间（毫秒）= 音乐时间 - offset。
 * offset 为正表示判定整体延后，用于补偿手部识别延迟。
 */
function chartTimeMs() {
  return rawTimeMs() - settings.offset;
}

/** 暂停时用来画静止画面的时间（就是冻结的谱面时间） */
function pausedNow() {
  return pausedRawTime - settings.offset;
}

/** 当前设置下的 tap/hold 飞行时间 */
function noteTravelTime() {
  return BASE_NOTE_TRAVEL * (5 / settings.speed);
}

/** 当前设置下的 star 滑动时间 */
function starTravelTime() {
  return BASE_STAR_TRAVEL * (5 / settings.speed);
}

/** 歌曲总时长（毫秒），未加载时按 2 分钟兜底 */
function songDurationMs() {
  if (songReady() && songDuration() > 0) return songDuration() * 1000;
  return 120000;
}

// ---------------------------------------------------------------------------
// 设置（读写 localStorage）
// ---------------------------------------------------------------------------
const SETTINGS_KEY = 'maimai-gesture-settings';
const settings = {
  speed: 5,          // 流速 1~10
  offset: 0,         // 延迟补偿(ms)，正值 = 判定延后
  cameraAlpha: 255,  // 摄像头背景透明度 0~255
};

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (typeof saved.speed === 'number') settings.speed = constrain(saved.speed, 1, 10);
    if (typeof saved.offset === 'number') settings.offset = constrain(saved.offset, -200, 200);
    if (typeof saved.cameraAlpha === 'number') settings.cameraAlpha = constrain(saved.cameraAlpha, 0, 255);
  } catch (e) {
    console.warn('[设置] 读取失败，使用默认值', e);
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (e) {
    console.warn('[设置] 保存失败', e);
  }
}

// ---------------------------------------------------------------------------
// 手势引擎（MediaPipe Gesture Recognizer）
// ---------------------------------------------------------------------------
const MP_VERSION = "0.10.21";
const MP_URLS = [
  `https://registry.npmmirror.com/@mediapipe/tasks-vision/${MP_VERSION}/files`,
  `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`,
];
const MODEL_URLS = [
  "gesture_recognizer.task",
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task",
];

/**
 * file:// 下本地 .task 文件会被 CORS 拦掉，直接把顺序换成 CDN 优先，
 * 省得先打印一串吓人的报错。
 */
function modelUrls() {
  if (isFileProtocol()) return MODEL_URLS.slice().reverse();
  return MODEL_URLS;
}

let video, recognizer = null, hands = [], lastVideoTime = -1;
let lastPoseLog = 0;

// ---------------------------------------------------------------------------
// 运行环境提示条
// ---------------------------------------------------------------------------
function warnRuntime(html) {
  const el = document.getElementById('runtime-hint');
  if (!el) { console.warn('[环境]', html); return; }
  el.innerHTML = html;
  el.hidden = false;
}

function hideRuntimeHint() {
  const el = document.getElementById('runtime-hint');
  if (el) el.hidden = true;
}

/**
 * file:// 打开时的提示。
 * 去掉 p5.sound 之后，游戏本体（画面 / 音乐 / 音效）在 file:// 下已经能正常工作，
 * 只剩下「手势识别要加载本地 .task 模型」这一项会被 CORS 拦。
 * 所以这里只在识别真的失败后才提示，不再一进来就吓人。
 */
function checkRuntimeEnv() {
  if (isFileProtocol()) {
    console.log('[环境] file:// 模式：画面与音乐可用，手势模型将尝试从 CDN 加载');
  }
}

async function loadGestureRecognizer() {
  console.log('[手势] 开始加载手势模型…');
  for (const base of MP_URLS) {
    let vision, fileset;
    try {
      vision = await import(`${base}/vision_bundle.mjs`);
      fileset = await vision.FilesetResolver.forVisionTasks(`${base}/wasm`);
      console.log('[手势] vision bundle 加载成功：', base);
    } catch (e) {
      console.warn('[手势] CDN 加载失败：', base, e);
      continue;
    }
    for (const model of modelUrls()) {
      for (const delegate of ["GPU", "CPU"]) {
        try {
          recognizer = await vision.GestureRecognizer.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: model, delegate },
            runningMode: "VIDEO",
            numHands: 2,
          });
          console.log('[手势] 模型加载成功：', model, 'delegate=', delegate);
          return;
        } catch (e) {
          console.warn('[手势] 模型创建失败：', model, delegate, e);
        }
      }
    }
  }
  console.error('[手势] 手势模型加载全部失败！');
}

/**
 * 每一帧：向模型要最新的手势与 21 个手部关键点，换算成镜像后的画布像素坐标。
 * id 固定用「第几只手」而不是左右手，避免 MediaPipe 左右手判定抖动导致长按被误断。
 */
function updateHands() {
  if (!recognizer || !video) return;
  if (video.elt.readyState < 2) return;
  if (video.elt.currentTime === lastVideoTime) return;
  lastVideoTime = video.elt.currentTime;

  const result = recognizer.recognizeForVideo(video.elt, performance.now());
  const sides = result.handedness || result.handednesses || [];
  hands = result.landmarks.map((lm, i) => {
    const best = (result.gestures[i] && result.gestures[i][0]) || { categoryName: "None", score: 0 };
    return {
      id: `hand${i}`,
      gesture: best.categoryName || "None",
      score: best.score,
      side: sides[i] && sides[i][0] ? sides[i][0].categoryName : "",
      points: lm.map((p) => ({ x: (1 - p.x) * width, y: p.y * height, z: p.z })),
    };
  });

  // 挥动采样必须跟「摄像头帧」走。若每帧渲染都采样，同一位置会被重复写入，
  // 把角速度稀释掉，星星就会变得难以触发。
  const sampleTime = performance.now();
  for (const hand of hands) trackHandSwipe(hand, sampleTime);
}

// 手腕触发判定点的半径与状态
const TRIGGER_RATIO = 0.40;  // 触发半径 = 判定圈半径 × 此比例（随窗口缩放）
const PINCH_RATIO = 0.4;     // 小于此值算「捏合」
const RELEASE_RATIO = 0.8;   // 大于此值才算「完全张开」（长按松手）
const PINCH_SMOOTH = 0.45;   // 捏合比 EMA 平滑系数（0=不平滑，1=完全不更新）
const FIST_DEBOUNCE = 3;     // 连续多少帧认定手势切换

/** 触发半径（像素）。用函数而不是常量，保证跟随判定圈缩放。 */
function triggerRadius() {
  return judgeRadius * TRIGGER_RATIO;
}

let fistState = {};          // handId → 当前是否捏合
let holdTracker = {};        // handId → 正在长按的音符
let fistFrames = {};         // handId → { fist, count }
let pinchSmooth = {};        // handId → 平滑后的捏合比

// ---------------------------------------------------------------------------
// 挥动识别（星星用）：跟踪手腕相对圆心的角度变化
// ---------------------------------------------------------------------------
const SWIPE_WINDOW_MS = 90;       // 用最近多少毫秒的角度差算角速度
const SWIPE_MIN_SPEED = 0.0025;   // 最小角速度（判定点索引/毫秒），约 400ms 划过一格
const SWIPE_MIN_RADIUS = 0.4;     // 手必须在这个半径比例以外才是「划圈」而不是「点中心」

let handTrack = {}; // handId → { samples: [{ angle, radius, t }] }

/**
 * 记录手腕极坐标采样，并算出最近 SWIPE_WINDOW_MS 内的角速度。
 * angle 用「判定点索引」为单位（0~8 循环），和 star 的 startAngle 同一量纲。
 */
function trackHandSwipe(hand, now) {
  const wrist = hand.points[0];
  if (!wrist || !Number.isFinite(wrist.x) || !Number.isFinite(wrist.y)) return;

  const dx = wrist.x - centerX;
  const dy = wrist.y - centerY;
  const r = sqrt(dx * dx + dy * dy);
  if (!Number.isFinite(r)) return;
  // 转成判定圈角度单位：判定点 i 的弧度 = i*2PI/8 - PI/2 + ROTATION_OFFSET
  const angleRad = atan2(dy, dx) - (-PI / 2 + ROTATION_OFFSET);
  let angleUnit = angleRad / (TWO_PI / 8);
  // 归一到 [-, ] 附近连续，避免 ±8 跳变
  const prev = handTrack[hand.id];
  if (prev && prev.lastAngle !== undefined) {
    while (angleUnit - prev.lastAngle > 4) angleUnit -= 8;
    while (angleUnit - prev.lastAngle < -4) angleUnit += 8;
  }

  const samples = prev ? prev.samples : [];
  samples.push({ angle: angleUnit, radius: r, t: now });
  while (samples.length && now - samples[0].t > SWIPE_WINDOW_MS) samples.shift();

  const first = samples[0];
  const speed = samples.length >= 2 ? (angleUnit - first.angle) / max(now - first.t, 1) : 0;

  handTrack[hand.id] = {
    samples,
    lastAngle: angleUnit,
    angleUnit,
    radius: r,
    speed,
  };
}

/** 取最近一段时间内手腕的角速度（单位：判定点索引/毫秒，带方向） */
function handSwipe(handId) {
  const t = handTrack[handId];
  return t || null;
}

// ---------------------------------------------------------------------------
// 尺寸常量（每帧根据画布尺寸重新计算）
// ---------------------------------------------------------------------------
let discRadius;
let judgeRadius;
let centerX, centerY;
let showDebug = false; // 按 D 切换调试可视化

// ---------------------------------------------------------------------------
// 音乐播放层：原生 HTMLAudioElement（不依赖 p5.sound）
// ---------------------------------------------------------------------------
// 为什么不用 p5.sound：
//   p5.sound 启动时会从 blob:null/... 加载 AudioWorklet，
//   在 file:// 下这个请求被浏览器拒绝，它的 Promise 永远不 resolve，
//   于是 p5._preloadCount 一直卡在 1，p5 就永远不会调用 setup()。
//   表现就是「页面全黑 + 左上角 Loading... 不消失」。
//   换成原生 Audio 后，file:// 和 http:// 都能正常加载本地 mp3。

let songLoading = false;

/** 是否是用 file:// 直接打开 */
function isFileProtocol() {
  return location.protocol === 'file:';
}

/** 歌曲是否已就绪 */
function songReady() {
  return !!song && song.readyState >= 1 && song.duration > 0;
}

/** 播放位置（秒） */
function songCurrentTime() {
  return song ? song.currentTime : 0;
}

/** 总时长（秒） */
function songDuration() {
  return song && song.duration > 0 ? song.duration : 0;
}

/**
 * 逐个执行启动步骤，任何一步失败都只记录，不中断后续步骤。
 *
 * 这一点很关键：p5 的 setup() 一旦抛异常，就永远不会进入 draw()，
 * 同时 p5 的 "Loading..." 遮罩也不会被移除 —— 表现就是「全黑 + 左上角 Loading...」。
 */
function safeStep(name, fn) {
  try {
    fn();
  } catch (e) {
    console.error('[启动] ' + name + ' 失败：', e);
    if (typeof warnRuntime === 'function') {
      warnRuntime('启动步骤「' + name + '」失败：' +
        (e && e.message ? e.message : e) +
        '<br>按 F12 打开控制台可以看完整报错。');
    }
  }
}

function setup() {
  console.log('[启动] setup 开始');
  safeStep('创建画布', () => createCanvas(windowWidth, windowHeight).parent('game'));
  safeStep('读取设置', loadSettings);
  safeStep('绑定设置面板', bindSettingsUI);
  safeStep('环境检查', checkRuntimeEnv);
  safeStep('加载音乐', loadSong);

  // 音效延迟到用户第一次点击时再创建（见 ensureSounds），
  // 避免 file:// 或自动播放策略下在 setup 里创建 AudioContext 抛异常。
  removeLoadingOverlay();
  console.log('[启动] setup 完成，画布', width, 'x', height);
}

// ---------------------------------------------------------------------------
// 启动诊断：p5 没起来时，别让用户对着黑屏干瞪眼
// ---------------------------------------------------------------------------
console.log('[启动] p5 =', typeof window.p5, '| p5.sound =',
  typeof (window.p5 && window.p5.SoundFile));

window.addEventListener('error', (e) => {
  // 只关心自己脚本里的错误，MediaPipe 的内部报错不弹横幅
  const src = (e.filename || '') + (e.message || '');
  if (/game\.js|main\.js/.test(src)) {
    console.error('[未捕获错误]', e.message, e.filename + ':' + e.lineno);
  }
});

window.addEventListener('load', () => {
  setTimeout(() => {
    const canvas = document.querySelector('#game canvas');
    if (!canvas) {
      warnRuntime(
        '画布没有创建成功 —— p5.js 可能没有正常启动。<br>' +
        '请按 F12 打开控制台，把红色的报错发给我；' +
        '如果你是用 file:// 双击打开的，请改用 <b>启动游戏.bat</b>。'
      );
    } else if (typeof frameCount !== 'undefined' && frameCount < 2) {
      warnRuntime('画布已创建但画面没有刷新，p5 的 draw() 可能没有运行。请按 F12 查看报错。');
    }
  }, 4000);
});

/** 收掉 p5 的 "Loading..." 遮罩（setup 抛异常时会残留） */
function removeLoadingOverlay() {
  const el = document.getElementById('p5_loading');
  if (el && el.parentNode) el.parentNode.removeChild(el);
}

/** 异步加载歌曲（原生 Audio，不阻塞 setup，也不依赖 p5.sound） */
function loadSong() {
  songLoading = true;
  try {
    song = new Audio('assets/songs/song.mp3');
    song.preload = 'auto';

    song.addEventListener('loadedmetadata', () => {
      songLoading = false;
      console.log('[音乐] 加载完成，时长', song.duration.toFixed(2), '秒');
      hideRuntimeHint();
      if (pendingStart) {
        const fromResult = pendingFromResult;
        pendingStart = false;
        hideToast();
        requestStart(fromResult);
      }
    });

    song.addEventListener('error', () => {
      songLoading = false;
      const code = song.error ? song.error.code : '?';
      console.error('[音乐] 加载失败，error code =', code);
      warnRuntime('音乐加载失败（error code ' + code + '）。<br>' +
        '请确认 assets/songs/song.mp3 存在且可读；<br>' +
        '如果一直失败，试试用 <b>启动游戏.bat</b> 启动。');
      releasePendingStart();
    });

    // 有些浏览器缓存命中时不会再触发 loadedmetadata，主动查一次
    song.load();
  } catch (e) {
    songLoading = false;
    song = null;
    console.error('[音乐] 异常', e);
    warnRuntime('音乐加载异常：' + (e && e.message ? e.message : e));
    releasePendingStart();
  }
}

/** 音乐不可用时也不要卡住「开始游戏」 */
function releasePendingStart() {
  if (!pendingStart) return;
  const fromResult = pendingFromResult;
  pendingStart = false;
  hideToast();
  requestStart(fromResult);
}

// ---------------------------------------------------------------------------
// 轻量提示条（音乐加载中等）
// ---------------------------------------------------------------------------
let toastTimer = 0;

function showToast(text, ms) {
  const el = document.getElementById('toast');
  if (!el) { console.log('[提示]', text); return; }
  el.textContent = text;
  el.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(hideToast, ms);
}

function hideToast() {
  const el = document.getElementById('toast');
  if (el) el.hidden = true;
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
}

/**
 * 开始游戏入口。
 * 去掉 preload 之后音乐是异步加载的，所以这里要等它加载完，
 * 否则会出现「进了游戏但没声音、时钟退回系统时间」的怪状态。
 */
let pendingStart = false;
let pendingFromResult = false;

function requestStart(fromResult) {
  if (songLoading) {
    pendingStart = true;
    pendingFromResult = !!fromResult;
    showToast('音乐加载中，请稍候…');
    return;
  }
  hideToast();
  pendingStart = false;
  if (fromResult) hide('result');
  hide('menu');
  show('game');
  startGame();
}

function draw() {
  background(11, 11, 20); // --bg #0b0b14
  discRadius = min(width, height) * 0.30;
  judgeRadius = min(width, height) * 0.38;
  centerX = width * 0.5;
  centerY = height * 0.55;

  if (!gameStarted) {
    updateCalibration(); // 设置面板里的延迟校准测试
    return;
  }

  // 摄像头背景（镜像铺满），透明度由设置控制
  drawCamera();

  if (paused) {
    drawDisc();
    drawJudgePoints();
    drawNotes(pausedNow());
    drawMissEffects();
    drawEmptyEffects();
    drawParticles();
    return;
  }

  const now = chartTimeMs();

  drawDisc();
  drawJudgePoints();

  updateNotes(now);
  drawNotes(now);
  drawMissEffects();
  drawEmptyEffects();
  drawParticles();

  // 手势：更新 → 悬停特效 → 命中检测
  updateHands();
  drawHover();
  checkHandHits(now);

  // 长按期间持续「嗒」声
  if (Object.keys(holdTracker).length > 0 && millis() - lastHoldTick > HOLD_TICK_INTERVAL) {
    lastHoldTick = millis();
    playHoldTick();
  }

  if (showDebug) drawDebug();

  if (millis() - lastPoseLog > 2000) {
    lastPoseLog = millis();
    console.log('[手势] 状态:', 'recognizer=', !!recognizer,
      'video就绪=', !!video && video.elt.readyState >= 2,
      '检测到手数=', hands.length);
  }

  checkSongEnd(now);
}

/** 窗口缩放：让画布跟随视口尺寸 */
function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}

/**
 * 75% 不透明的黄色（alpha 191），用于 hold 连接条与 star 箭头轨道。
 */
function yellow75() {
  const c = color(HOLD_COLOR);
  c.setAlpha(191);
  return c;
}

// ---------------------------------------------------------------------------
// 绘制：中心圆盘
// ---------------------------------------------------------------------------
function drawDisc() {
  push();
  translate(centerX, centerY);

  noFill();
  stroke(0, 212, 255, 255); // --cyan
  strokeWeight(2);
  circle(0, 0, discRadius * 2);

  noFill();
  stroke(0, 212, 255, 70);
  strokeWeight(1.5);
  circle(0, 0, discRadius * 1.4);

  pop();
}

/**
 * 把摄像头画面镜像后铺满整个画布，作为游戏背景。
 */
function drawCamera() {
  if (!video || !video.elt || video.elt.readyState < 2) return;
  if (settings.cameraAlpha <= 0) return;
  push();
  translate(width, 0);
  scale(-1, 1);            // 镜像，让动作方向跟画面一致
  tint(255, settings.cameraAlpha);
  image(video, 0, 0, width, height);
  pop();
}

// ---------------------------------------------------------------------------
// 绘制：外围 8 个判定点
// ---------------------------------------------------------------------------
function judgePointPosition(i) {
  const ang = i * TWO_PI / 8 - PI / 2 + ROTATION_OFFSET;
  return {
    x: centerX + cos(ang) * judgeRadius,
    y: centerY + sin(ang) * judgeRadius,
  };
}

function drawJudgePoints() {
  for (let i = 0; i < 8; i++) {
    const pos = judgePointPosition(i);
    push();
    noFill();
    stroke(255, 255, 255, 200);
    strokeWeight(2);
    circle(pos.x, pos.y, 16);
    pop();
  }
}

// ---------------------------------------------------------------------------
// 音符系统：谱面生成 / 时间推进 / 绘制
// ---------------------------------------------------------------------------

/**
 * 开局一次性生成整首谱面。
 * 每个音符的 hitTime 都是谱面时间（毫秒），与音乐严格对应。
 */
function buildChart() {
  const chart = [];
  const busy = []; // 判定点占用区间 { angle, start, end }

  const isBusy = (a, s, e) =>
    busy.some((b) => b.angle === a && s <= b.end && e >= b.start);
  const occupy = (a, s, e) => busy.push({ angle: a, start: s, end: e });

  const pickFree = (s, e) => {
    for (let tries = 0; tries < 24; tries++) {
      const a = floor(random(8));
      if (!isBusy(a, s, e)) return a;
    }
    return -1;
  };

  const travel = BASE_NOTE_TRAVEL;
  const endTime = songDurationMs() - 4000; // 留 4 秒尾巴给最后一个音符
  let t = STARTUP_DELAY + travel;

  while (t < endTime) {
    if (random() < DOUBLE_CHANCE) {
      // 双压：两个不同点、同时到达的 tap
      const s = t - NOTE_BUSY_MARGIN;
      const e = t + NOTE_BUSY_MARGIN;
      const a1 = pickFree(s, e);
      if (a1 !== -1) {
        let a2 = -1;
        for (let tries = 0; tries < 24; tries++) {
          const a = floor(random(8));
          if (a !== a1 && !isBusy(a, s, e)) { a2 = a; break; }
        }
        if (a2 !== -1) {
          chart.push({ type: 'tap', angle: a1, targetAngle: a1, hitTime: t, isDouble: true });
          chart.push({ type: 'tap', angle: a2, targetAngle: a2, hitTime: t, isDouble: true });
          occupy(a1, s, e);
          occupy(a2, s, e);
        }
      }
    } else {
      const type = random(['tap', 'tap', 'tap', 'hold', 'star']);
      const s = t - NOTE_BUSY_MARGIN;
      const e = t + NOTE_BUSY_MARGIN;

      if (type === 'star') {
        const startAngle = floor(random(8));
        const direction = random() < 0.5 ? 1 : -1;
        const targetAngle = (startAngle + direction + 8) % 8;
        if (!isBusy(targetAngle, s, e)) {
          chart.push({ type: 'star', startAngle, direction, angle: targetAngle, targetAngle, hitTime: t });
          occupy(targetAngle, s, e);
        }
      } else {
        const holdDuration = type === 'hold' ? HOLD_BEATS * BEAT_MS : 0;
        const angle = pickFree(s, e + holdDuration);
        if (angle !== -1) {
          const n = { type, angle, targetAngle: angle, hitTime: t };
          if (type === 'hold') {
            n.holdDuration = holdDuration;
            n.holdEndTime = t + holdDuration;
            n.holding = false;
            n.grayed = false;
            n.holdGrade = null;
          }
          chart.push(n);
          occupy(angle, s, e + holdDuration);
        }
      }
    }
    t += 2 * BEAT_MS; // 每 2 拍一个音符
  }

  return chart;
}

/** 音符的飞行时间（star 用另一套） */
function noteTravel(n) {
  return n.type === 'star' ? starTravelTime() : noteTravelTime();
}

/** 音符当前进度：0 = 刚出现，1 = 到达判定圈 */
function noteProgress(n, now) {
  return (now - (n.hitTime - noteTravel(n))) / noteTravel(n);
}

/**
 * 音符当前在屏幕上的位置。
 * tap/hold 沿半径从圆心向外；star 沿判定圈弧线从 startAngle 滑向 targetAngle。
 */
function notePosition(n, now) {
  const p = constrain(noteProgress(n, now), 0, 1);
  if (n.type === 'star') {
    const idx = n.startAngle + n.direction * p;
    return polarPosition(idx, judgeRadius);
  }
  return polarPosition(n.angle, p * judgeRadius);
}

function polarPosition(angleIndex, radius) {
  const ang = angleIndex * TWO_PI / 8 - PI / 2 + ROTATION_OFFSET;
  return { x: centerX + cos(ang) * radius, y: centerY + sin(ang) * radius, ang };
}

/**
 * 推进谱面：按 chartTime 生成音符，处理超时 miss。
 */
function updateNotes(now) {
  // 生成：飞行时间之外的音符先不上场
  while (spawnCursor < chartNotes.length &&
         chartNotes[spawnCursor].hitTime - noteTravel(chartNotes[spawnCursor]) <= now) {
    notes.push(chartNotes[spawnCursor]);
    spawnCursor++;
  }

  // 倒序便于 splice
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];

    if (n.type === 'hold') {
      if (n.holding) continue;                    // 正被按住，等 completeHold
      if (now > n.holdEndTime) {                  // 尾部过完还没按 → miss
        applyMiss(n);
        continue;
      }
      if (!n.grayed && now > n.hitTime + JUDGE_WINDOWS.good) {
        n.grayed = true;                          // 头部过窗没接住 → 变灰
      }
      continue;
    }

    if (!n.judged && now > n.hitTime + JUDGE_WINDOWS.good) {
      applyMiss(n);
    }
  }
}

/**
 * 绘制音符。
 */
function drawNotes(now) {
  for (const n of notes) {
    if (n.type === 'star') { drawStarNote(n, now); continue; }
    if (n.type === 'hold') { drawHoldNote(n, now); continue; }

    // tap：从圆心沿指定方向向外移动（双压时变黄提示）
    const pos = notePosition(n, now);
    push();
    noFill();
    stroke(n.isDouble ? HOLD_COLOR : TAP_COLOR);
    strokeWeight(6);
    circle(pos.x, pos.y, 34);
    pop();
  }
}

/**
 * hold 音符：两端中空圆环 + 中间 75% 半透明连接条。
 * 胶囊像素长度由「时值 × 流速 × 判定圈半径」推出，不再写死像素。
 */
function drawHoldNote(n, now) {
  const travel = noteTravel(n);
  const lengthPx = (n.holdDuration || 0) / travel * judgeRadius;

  // 头部最多走到判定圈外一点就停住，避免长按期间一直往外飞
  const headR = min(noteProgress(n, now), 1.15) * judgeRadius;
  const tailR = max(0, headR - lengthPx);

  const head = polarPosition(n.angle, headR);
  const tail = polarPosition(n.angle, tailR);

  push();

  const barCol = color(n.grayed ? HOLD_GRAY : HOLD_COLOR);
  barCol.setAlpha(191);
  const ringCol = color(n.grayed ? HOLD_GRAY : HOLD_COLOR);

  strokeCap(ROUND);
  stroke(barCol);
  strokeWeight(24);
  line(tail.x, tail.y, head.x, head.y);

  noFill();
  stroke(ringCol);
  strokeWeight(6);
  circle(head.x, head.y, 34);
  if (tailR > 0) circle(tail.x, tail.y, 34);

  pop();
}

/**
 * star 音符：判定圈上的箭头轨道 + 圆润大星本体。
 */
function drawStarNote(n, now) {
  const startAngle = n.startAngle;
  const direction = n.direction;

  // ---- 箭头轨道 ----
  push();
  noFill();
  strokeCap(ROUND);
  strokeJoin(ROUND);
  stroke(yellow75());
  strokeWeight(6);

  const arrows = 5;
  const armLen = 16;
  for (let k = 0; k < arrows; k++) {
    const t = (k + 0.5) / arrows;
    const angIndex = startAngle + direction * t;
    const angRad = angIndex * TWO_PI / 8 - PI / 2 + ROTATION_OFFSET;
    const x = centerX + cos(angRad) * judgeRadius;
    const y = centerY + sin(angRad) * judgeRadius;

    const tangent = angRad + (direction > 0 ? HALF_PI : -HALF_PI);
    const tx = cos(tangent);
    const ty = sin(tangent);

    const backX = x - tx * armLen;
    const backY = y - ty * armLen;
    const wingX = -ty * armLen * 0.75;
    const wingY = tx * armLen * 0.75;

    line(x, y, backX + wingX, backY + wingY);
    line(x, y, backX - wingX, backY - wingY);
  }
  pop();

  // ---- 星星本体 ----
  const pos = notePosition(n, now);
  drawStar(pos.x, pos.y, 26, 11);
}

/**
 * 在 (cx, cy) 处画一个圆角大五角星。
 */
function drawStar(cx, cy, outerR, innerR) {
  push();
  translate(cx, cy);

  fill(STAR_COLOR);
  stroke(STAR_COLOR);
  strokeWeight(8);
  strokeJoin(ROUND);
  strokeCap(ROUND);

  beginShape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = i * PI / 5 - PI / 2;
    vertex(cos(a) * r, sin(a) * r);
  }
  endShape(CLOSE);

  pop();
}

// ---------------------------------------------------------------------------
// 判定系统
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 音效：纯 WebAudio 合成（不依赖 p5.sound）
// ---------------------------------------------------------------------------
// 用 AudioContext 直接画短促的音量包络。好处是：
//   · 不依赖 p5.sound，file:// 也能用
//   · 不会像 Oscillator 那样泄漏节点（每次播放都自建自销毁）

let audioCtx = null;

/** 懒创建 AudioContext：必须在用户手势之后调用，否则会被浏览器挂起 */
function ensureSounds() {
  if (audioCtx) {
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return;
  }
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) { console.warn('[音效] 浏览器不支持 WebAudio，静音运行'); return; }
    audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    console.log('[音效] AudioContext 就绪，状态', audioCtx.state);
  } catch (e) {
    console.warn('[音效] 创建 AudioContext 失败，静音运行', e);
    audioCtx = null;
  }
}

/**
 * 播放一个带包络的音。
 * @param {number} freq 频率 Hz
 * @param {number} dur  时长 秒
 * @param {number} vol  音量 0~1
 * @param {string} type 波形
 */
function blip(freq, dur, vol, type) {
  if (!audioCtx) return;
  try {
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t);

    // 极快起音 + 指数衰减，听起来像「嗒」
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(vol, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);

    // 播完自动断开，避免节点堆积
    osc.onended = () => {
      try { osc.disconnect(); gain.disconnect(); } catch (e) { /* 已断开 */ }
    };
  } catch (e) {
    // 音效失败不应该影响游戏
  }
}

function playHoldTick() {
  blip(TICK_BASE_FREQ + random(-TICK_VARIATION, TICK_VARIATION), 0.05, 0.05, 'triangle');
}

function playJudgeSound(type) {
  const freq = { perfect: 880, great: 660, good: 440, miss: 220 }[type];
  const dur = type === 'miss' ? 0.18 : 0.12;
  blip(freq, dur, 0.16, 'sine');
}

/** 测试用：手工生成一个指定类型的音符（随机方向），按 t/h/s 触发 */
function spawnOne(type) {
  const now = chartTimeMs();
  const hitTime = now + noteTravelTime();
  if (type === 'star') {
    const startAngle = floor(random(8));
    const direction = random() < 0.5 ? 1 : -1;
    notes.push({
      type: 'star', startAngle, direction,
      angle: (startAngle + direction + 8) % 8,
      targetAngle: (startAngle + direction + 8) % 8,
      hitTime,
    });
  } else {
    const angle = floor(random(8));
    const n = { type, angle, targetAngle: angle, hitTime };
    if (type === 'hold') {
      n.holdDuration = HOLD_BEATS * BEAT_MS;
      n.holdEndTime = hitTime + n.holdDuration;
      n.holding = false;
      n.grayed = false;
      n.holdGrade = null;
    }
    notes.push(n);
  }
}

function keyPressed() {
  // 校准测试中：空格打拍
  if (calibrating) {
    if (key === ' ') { tapCalibration(); return; }
  }

  if (!gameStarted) return;

  if (key >= '1' && key <= '8') {
    const angleIndex = int(key) - 1;
    hitJudge(angleIndex);
  }

  if (key === 't' || key === 'T') spawnOne('tap');
  if (key === 'h' || key === 'H') spawnOne('hold');
  if (key === 's' || key === 'S') spawnOne('star');
  if (key === 'd' || key === 'D') showDebug = !showDebug;
}

/**
 * 手腕悬停特效：让玩家实时看到自己的手在屏幕上的位置。
 */
function drawHover() {
  push();
  noStroke();
  for (const hand of hands) {
    const w = hand.points[0];
    fill(255, 255, 255, 60);
    circle(w.x, w.y, 46);
    fill(0, 212, 255, 120);
    circle(w.x, w.y, 30);
  }
  pop();
}

/**
 * 调试可视化：判定点触发范围 + 手腕位置 + 捏合比。
 */
function drawDebug() {
  push();
  noFill();
  stroke(0, 212, 255, 55);
  strokeWeight(1);
  for (let i = 0; i < 8; i++) {
    const pos = judgePointPosition(i);
    circle(pos.x, pos.y, triggerRadius() * 2);
  }

  for (const hand of hands) {
    const w = hand.points[0];
    noStroke();
    fill(0, 212, 255);
    circle(w.x, w.y, 10);

    const ratio = pinchSmooth[hand.id];
    fill(255);
    textSize(14);
    textAlign(CENTER, CENTER);
    text(
      (isPinching(hand) ? '捏合 ' : '张开 ') + (ratio === undefined ? '?' : ratio.toFixed(2)),
      w.x, w.y - 24
    );
  }
  pop();
}

/**
 * 计算捏合比：拇指尖(4)↔食指尖(8) 距离 ÷ 手腕(0)↔中指指尖(12) 距离。
 * 手不可用（太小/不可见）时返回 null。
 */
function pinchRatio(hand) {
  const wrist = hand.points[0];
  const thumbTip = hand.points[4];
  const indexTip = hand.points[8];
  const middleTip = hand.points[12];

  const handScale = dist(wrist.x, wrist.y, middleTip.x, middleTip.y);
  if (handScale < 1) return null;

  const pinch = dist(thumbTip.x, thumbTip.y, indexTip.x, indexTip.y);
  return pinch / handScale;
}

/** 是否处于「捏合」状态（使用平滑后的比例） */
function isPinching(hand) {
  const r = pinchSmooth[hand.id];
  return r !== undefined && r < PINCH_RATIO;
}

/**
 * 每帧手势判定：
 * 1. 对捏合比做 EMA 平滑（抑制快速挥动时的抖动）
 * 2. 带防抖地检测「张开 → 捏合」的瞬间
 * 3. 长按中的松开检测
 * 4. 星星：用手腕划圈的角速度判定，不吃捏合
 */
function checkHandHits(now) {
  const activeIds = new Set();

  for (const hand of hands) {
    activeIds.add(hand.id);

    // 平滑
    const raw = pinchRatio(hand);
    if (raw === null) {
      // 本帧测不出捏合比（关键点丢失/深度异常）。
      // 如果这只手正在长按，视为「手消失」，直接断按，
      // 否则会一直卡在 holding 状态，直到长按尾部超时白给一个 MISS。
      if (holdTracker[hand.id]) breakHold(hand.id);
      continue;
    }
    const prev = pinchSmooth[hand.id];
    const smoothed = prev === undefined ? raw : prev + (raw - prev) * (1 - PINCH_SMOOTH);
    pinchSmooth[hand.id] = smoothed;

    const isFist = smoothed < PINCH_RATIO;

    // 防抖
    let f = fistFrames[hand.id];
    if (!f || f.fist !== isFist) {
      f = { fist: isFist, count: 1 };
    } else {
      f.count = Math.min(f.count + 1, FIST_DEBOUNCE);
    }
    fistFrames[hand.id] = f;

    if (f.count >= FIST_DEBOUNCE) {
      const wasFist = !!fistState[hand.id];
      if (isFist && !wasFist) {
        graspStart(hand, now);
      }
      fistState[hand.id] = isFist;
    }

    // 长按中：接近完全张开才算松开
    if (holdTracker[hand.id] && smoothed > RELEASE_RATIO) {
      breakHold(hand.id);
    }
  }

  // 星星挥动判定（优先于捏合，且不需要捏合）
  checkStarSwipes(now);
  // 长按可以被任何手接替（换手/手短暂丢失时不至于直接断）
  reassignHolds();

  // 清理已离开画面的手
  for (const id in fistState) {
    if (!activeIds.has(id)) { delete fistState[id]; delete fistFrames[id]; delete pinchSmooth[id]; }
  }
  for (const id in handTrack) {
    if (!activeIds.has(id)) delete handTrack[id];
  }
  for (const id in holdTracker) {
    if (!activeIds.has(id)) breakHold(id);
  }

  // 长按到点 → 完成结算
  for (const id in holdTracker) {
    if (now >= holdTracker[id].holdEndTime) completeHold(id);
  }
}

/**
 * 星星判定：手腕在判定圈附近、且角速度方向与星星一致、且速度够快时，判定为划过。
 * 这是「跟着箭头挥手臂」的核心——不要求捏合，所以星星不会再识别不到。
 */
function checkStarSwipes(now) {
  for (const hand of hands) {
    const track = handSwipe(hand.id);
    if (!track) continue;
    // 防御：识别异常帧可能给出非有限值，不能让 NaN 穿过所有比较
    if (!Number.isFinite(track.radius) || !Number.isFinite(track.speed)) continue;
    if (track.radius < judgeRadius * SWIPE_MIN_RADIUS) continue; // 手太靠近圆心，不算划圈
    if (abs(track.speed) < SWIPE_MIN_SPEED) continue;            // 划得太慢

    for (const n of notes) {
      if (n.type !== 'star' || n.judged) continue;

      // 时间窗
      const diff = abs(now - n.hitTime);
      if (diff > JUDGE_WINDOWS.good) continue;

      // 方向必须一致
      if (track.speed * n.direction <= 0) continue;

      // 手当前角度要贴着星星（星星此刻在 startAngle + direction*p）
      const starPos = notePosition(n, now);
      const d = dist(hand.points[0].x, hand.points[0].y, starPos.x, starPos.y);
      if (d > triggerRadius() * 1.35) continue;

      let grade;
      if (diff <= JUDGE_WINDOWS.perfect) grade = 'perfect';
      else if (diff <= JUDGE_WINDOWS.great) grade = 'great';
      else grade = 'good';

      applyJudge(n, grade, now);
      break; // 一只手一次只吃一个星星
    }
  }
}

/**
 * 长按换手：如果长按的那只手消失了（或被判为松开），
 * 但另一只手正捏合并停在同一个判定点附近，就把长按转交给它。
 * 这样「换手」「手被遮挡一瞬」不会被记成 miss。
 */
function reassignHolds() {
  for (const id in holdTracker) {
    const note = holdTracker[id];
    if (!note || !note.holding) continue;

    // 原来的手仍在画面里且仍捏合 → 不动
    const stillHolding = hands.some((h) => h.id === id && isPinching(h));
    if (stillHolding) continue;

    // 找另一只停在判定点的捏合手
    const pos = judgePointPosition(note.targetAngle);
    const alt = hands.find((h) =>
      h.id !== id && isPinching(h) &&
      dist(h.points[0].x, h.points[0].y, pos.x, pos.y) < triggerRadius()
    );

    if (alt) {
      delete holdTracker[id];
      holdTracker[alt.id] = note;
    }
  }
}

/**
 * 刚捏合：找手附近「当前时刻可视化位置最近」的音符。
 * 用音符的实时位置而不是固定判定点，这样星星滑到哪就算哪，
 * 也避免手在不同角度被误判到相邻音符。
 */
function graspStart(hand, now) {
  const w = hand.points[0];
  const target = findJudgeTarget(w, now);

  if (!target) {
    // 没有可判定的音符：找最近判定点画个空判波纹
    let idx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < 8; i++) {
      const pos = judgePointPosition(i);
      const d = dist(w.x, w.y, pos.x, pos.y);
      if (d < bestDist) { bestDist = d; idx = i; }
    }
    if (idx !== -1 && bestDist < triggerRadius()) {
      const pos = judgePointPosition(idx);
      spawnEmptyEffect(pos.x, pos.y);
    }
    return;
  }

  if (target.note.type === 'hold') {
    startHold(target.note, target.grade, hand.id);
  } else {
    applyJudge(target.note, target.grade, now);
  }
}

/**
 * 找离手最近、且处于判定窗口内、且未被判定的音符。
 * 星星优先交给挥动识别（checkStarSwipes），所以只有当附近没有 tap/hold 时
 * 才允许捏合吃掉星星——避免「想点红色音符却把星星判掉」。
 * 返回 { note, grade } 或 null。
 */
function findJudgeTarget(handPos, now) {
  let best = null;
  let bestDist = Infinity;
  let bestStar = null;
  let bestStarDist = Infinity;

  for (const n of notes) {
    if (n.judged || n.holding) continue;
    if (abs(now - n.hitTime) > JUDGE_WINDOWS.good) continue;

    const pos = notePosition(n, now);
    const d = dist(handPos.x, handPos.y, pos.x, pos.y);
    if (d >= triggerRadius()) continue;

    if (n.type === 'star') {
      if (d < bestStarDist) { bestStarDist = d; bestStar = n; }
    } else if (d < bestDist) {
      bestDist = d;
      best = n;
    }
  }

  const picked = best || bestStar;
  if (!picked) return null;

  const diff = abs(now - picked.hitTime);
  let grade;
  if (diff <= JUDGE_WINDOWS.perfect) grade = 'perfect';
  else if (diff <= JUDGE_WINDOWS.great) grade = 'great';
  else grade = 'good';

  return { note: picked, grade };
}

/** 键盘输入用：按角度找目标直接判定 */
function hitJudge(angleIndex) {
  const now = chartTimeMs();
  const pos = judgePointPosition(angleIndex);
  const t = findJudgeTarget(pos, now);
  if (!t) return;
  applyJudge(t.note, t.grade, now);
}

/**
 * 应用判定结果：计数、计分、连击、音效、特效、移除。
 */
function applyJudge(note, type, now) {
  note.judged = true;
  judgeCounts[type]++;
  updateJudgeHud();
  playJudgeSound(type);

  score += SCORE_TABLE[type];
  combo++;
  maxCombo = max(maxCombo, combo);
  updateScore();
  updateCombo();

  const pos = notePosition(note, now === undefined ? chartTimeMs() : now);
  spawnHitEffect(pos.x, pos.y, JUDGE_COLORS[type]);

  const idx = notes.indexOf(note);
  if (idx !== -1) notes.splice(idx, 1);
}

/**
 * miss 处理：计数、断连击、miss 音效与特效、移除。
 */
function applyMiss(note) {
  note.judged = true;
  if (holdTracker) {
    for (const id in holdTracker) {
      if (holdTracker[id] === note) delete holdTracker[id];
    }
  }
  judgeCounts.miss++;
  updateJudgeHud();
  playJudgeSound('miss');
  spawnMissEffect(note);
  combo = 0;
  updateCombo();

  const idx = notes.indexOf(note);
  if (idx !== -1) notes.splice(idx, 1);
}

/**
 * 开始长按：标记正在被按住，记录初始判定等级。
 */
function startHold(note, grade, handId) {
  note.holding = true;
  note.grayed = false;
  note.holdGrade = grade;
  holdTracker[handId] = note;
}

/**
 * 长按完成：持续捏合到 holdEndTime，按初始等级结算。
 */
function completeHold(handId) {
  const note = holdTracker[handId];
  if (!note) return;
  delete holdTracker[handId];
  applyJudge(note, note.holdGrade || 'good');
}

/**
 * 长按中断：中途松开/手消失，变灰等补抓。
 */
function breakHold(handId) {
  const note = holdTracker[handId];
  if (!note) return;
  delete holdTracker[handId];
  note.holding = false;
  note.grayed = true;
  note.holdGrade = null;
}

// ---------------------------------------------------------------------------
// HUD / 结算
// ---------------------------------------------------------------------------
function updateScore() {
  const el = document.getElementById('score-box');
  if (el) el.textContent = score;
}

function updateCombo() {
  const box = document.getElementById('combo-box');
  const num = document.getElementById('combo-num');
  if (!box || !num) return;

  if (combo >= 2) {
    box.hidden = false;
    num.textContent = combo;
    num.classList.remove('pop');
    void num.offsetWidth;
    num.classList.add('pop');
  } else {
    box.hidden = true;
    num.textContent = 0;
  }
}

function updateJudgeHud() {
  const map = {
    'judge-perfect': judgeCounts.perfect,
    'judge-great': judgeCounts.great,
    'judge-good': judgeCounts.good,
    'judge-miss': judgeCounts.miss,
  };
  for (const id in map) {
    const el = document.getElementById(id);
    if (el) el.textContent = map[id];
  }
}

/**
 * 歌曲放完 → 结算。
 * 必须用「原始音乐时间」而不是谱面时间（谱面时间被 offset 偏移过，
 * offset 为正时 now 永远追不上总时长，会导致结算不触发）。
 */
function checkSongEnd(now) {
  if (gameEnded) return;
  if (!songStarted) return;
  if (rawTimeMs() >= songDurationMs() - 150) endGame();
}

function endGame() {
  if (gameEnded) return;
  gameEnded = true;
  gameStarted = false;
  paused = false;
  stopSong();

  // 总音符数取谱面长度，而不是「已判定数」——后者在提前结束时会对不上
  const judged = judgeCounts.perfect + judgeCounts.great + judgeCounts.good + judgeCounts.miss;
  const total = chartNotes.length;
  const body = document.getElementById('result-body');
  if (body) {
    body.innerHTML = `
      <p>分数：${score}</p>
      <p>最大连击：${maxCombo}</p>
      <p>PERFECT：${judgeCounts.perfect}</p>
      <p>GREAT：${judgeCounts.great}</p>
      <p>GOOD：${judgeCounts.good}</p>
      <p>MISS：${judgeCounts.miss}</p>
      <p>已判定 / 总音符：${judged} / ${total}</p>
    `;
  }

  hide('game');
  show('result');
}

// ---------------------------------------------------------------------------
// 特效
// ---------------------------------------------------------------------------
function spawnHitEffect(x, y, color) {
  const count = 16;
  for (let i = 0; i < count; i++) {
    const a = random(TWO_PI);
    const sp = random(1.5, 5);
    particles.push({
      x, y,
      vx: cos(a) * sp,
      vy: sin(a) * sp,
      angle: random(TWO_PI),
      spin: random(-0.2, 0.2),
      size: random(5, 14),
      color,
      start: millis(),
    });
  }
}

function drawParticles() {
  const now = millis();
  const LIFE = 500;

  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    const elapsed = now - p.start;

    if (elapsed > LIFE) { particles.splice(i, 1); continue; }

    p.x += p.vx;
    p.y += p.vy;
    p.angle += p.spin;

    const a = 220 * (1 - elapsed / LIFE);
    const c = color(p.color);
    c.setAlpha(a);

    drawSparkle(p.x, p.y, p.angle, p.size, c);
  }
}

function drawSparkle(x, y, angle, s, col) {
  push();
  translate(x, y);
  rotate(angle);
  noStroke();
  fill(col);

  beginShape();
  vertex(0, -s);
  vertex(s * 0.25, -s * 0.25);
  vertex(s, 0);
  vertex(s * 0.25, s * 0.25);
  vertex(0, s);
  vertex(-s * 0.25, s * 0.25);
  vertex(-s, 0);
  vertex(-s * 0.25, -s * 0.25);
  endShape(CLOSE);

  pop();
}

function spawnMissEffect(note) {
  const pos = notePosition(note, chartTimeMs());
  missEffects.push({ x: pos.x, y: pos.y, start: millis() });
}

function drawMissEffects() {
  const now = millis();
  const LIFE = 300;

  push();
  noFill();
  strokeWeight(3);

  for (let i = missEffects.length - 1; i >= 0; i--) {
    const e = missEffects[i];
    const p = (now - e.start) / LIFE;
    if (p >= 1) { missEffects.splice(i, 1); continue; }

    const r = map(p, 0, 1, 10, 50);
    const c = color(JUDGE_COLORS.miss);
    c.setAlpha(255 * (1 - p));
    stroke(c);
    circle(e.x, e.y, r * 2);
  }
  pop();
}

function spawnEmptyEffect(x, y) {
  emptyEffects.push({ x, y, start: millis() });
}

function drawEmptyEffects() {
  const now = millis();
  const LIFE = 300;

  push();
  noFill();
  strokeWeight(3);

  for (let i = emptyEffects.length - 1; i >= 0; i--) {
    const e = emptyEffects[i];
    const p = (now - e.start) / LIFE;
    if (p >= 1) { emptyEffects.splice(i, 1); continue; }

    const r = map(p, 0, 1, 10, 50);
    const c = color(HOLD_COLOR);
    c.setAlpha(255 * (1 - p));
    stroke(c);
    circle(e.x, e.y, r * 2);
  }
  pop();
}

// ---------------------------------------------------------------------------
// 游戏初始化入口
// ---------------------------------------------------------------------------
function startGame() {
  gameStarted = true;
  gameEnded = false;
  paused = false;
  score = 0;
  combo = 0;
  maxCombo = 0;
  judgeCounts = { perfect: 0, great: 0, good: 0, miss: 0 };
  particles = [];
  missEffects = [];
  emptyEffects = [];

  // 谱面：开局一次性生成
  chartNotes = buildChart();
  spawnCursor = 0;
  notes = [];

  updateScore();
  updateJudgeHud();
  updateCombo();

  // 摄像头 + 手势模型（只创建一次，避免重复开流）
  if (!video) {
    video = createCapture(VIDEO);
    video.size(640, 480);
    video.hide();
  }
  if (!recognizer) loadGestureRecognizer();

  // 手势状态重置
  fistState = {};
  holdTracker = {};
  fistFrames = {};
  pinchSmooth = {};

  // 音效在这里懒加载：用户点击属于合法手势，AudioContext 才能正常创建
  ensureSounds();

  // 播放歌曲（从头开始）
  audioStartWall = millis();
  clockMode = 'audio';
  if (songReady()) {
    song.currentTime = 0;
    const p = song.play();
    if (p && typeof p.catch === 'function') {
      p.catch((e) => {
        // 自动播放被拒时退回系统时钟，画面照常能玩
        console.warn('[音乐] 播放被拒绝，改用系统时钟', e);
        clockMode = 'wall';
        audioStartWall = millis();
      });
    }
    songStarted = true;
  } else {
    clockMode = 'wall';
    songStarted = true;
    console.warn('[音乐] 歌曲未加载，使用系统时钟兜底');
  }
}

/** 停止并归零歌曲 */
function stopSong() {
  if (!song) return;
  try {
    song.pause();
    song.currentTime = 0;
  } catch (e) { /* 忽略 */ }
}

// ---------------------------------------------------------------------------
// 暂停
// ---------------------------------------------------------------------------
let pausedAt = 0;

function pauseGame() {
  if (!gameStarted || gameEnded) return;
  pausedRawTime = rawTimeMs(); // 冻结音乐时间
  paused = true;
  if (song && songStarted) {
    try { song.pause(); } catch (e) { /* 忽略 */ }
  }
  show('pause');
}

function resumeGame() {
  if (!gameStarted) { hide('pause'); return; }
  paused = false;
  // 从冻结的位置继续播放
  if (song && songStarted && clockMode === 'audio') {
    try {
      song.currentTime = pausedRawTime / 1000;
      const p = song.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => { clockMode = 'wall'; audioStartWall = millis() - pausedRawTime; });
      }
    } catch (e) {
      clockMode = 'wall';
      audioStartWall = millis() - pausedRawTime;
    }
  } else {
    audioStartWall = millis() - pausedRawTime;
  }
  hide('pause');
}

function pauseRestart() {
  paused = false;
  hide('pause');
  startGame();
}

function pauseQuit() {
  paused = false;
  gameStarted = false;
  stopSong();
  hide('pause');
  hide('game');
  show('menu');
}

/** 安全绑定：元素不存在时静默跳过，避免整份脚本因一个缺失元素而中断 */
function on(id, event, handler) {
  const el = document.getElementById(id);
  if (el) el.addEventListener(event, handler);
}

on('btn-pause', 'click', pauseGame);
on('btn-resume', 'click', resumeGame);
on('btn-pause-restart', 'click', pauseRestart);
on('btn-quit', 'click', pauseQuit);

// ---------------------------------------------------------------------------
// 设置面板：流速 / 延迟 / 背景透明度 / 延迟校准
// ---------------------------------------------------------------------------
let calibrating = false;
let calibLastBeat = -1;
let calibStartWall = 0;
let calibLastTapWall = 0;
let calibTaps = [];
const CALIB_BEATS = 8;
const CALIB_INTERVAL = 500; // 120 BPM

function bindSettingsUI() {
  const speedSlider = document.getElementById('speed-slider');
  const speedValue = document.getElementById('speed-value');
  const offsetSlider = document.getElementById('offset-slider');
  const offsetValue = document.getElementById('offset-value');
  const camSlider = document.getElementById('camera-slider');
  const camValue = document.getElementById('camera-value');

  if (speedSlider) {
    speedSlider.value = settings.speed;
    if (speedValue) speedValue.textContent = settings.speed;
    speedSlider.addEventListener('input', () => {
      // 流速只影响「飞入时长」，hitTime 是绝对谱面时间，所以中途改也安全
      settings.speed = Number(speedSlider.value);
      if (speedValue) speedValue.textContent = settings.speed;
      saveSettings();
    });
  }

  if (offsetSlider) {
    offsetSlider.value = settings.offset;
    if (offsetValue) offsetValue.textContent = settings.offset;
    offsetSlider.addEventListener('input', () => {
      settings.offset = Number(offsetSlider.value);
      if (offsetValue) offsetValue.textContent = settings.offset;
      saveSettings();
    });
  }

  if (camSlider) {
    camSlider.value = settings.cameraAlpha;
    if (camValue) camValue.textContent = Math.round(settings.cameraAlpha / 255 * 100) + '%';
    camSlider.addEventListener('input', () => {
      settings.cameraAlpha = Number(camSlider.value);
      if (camValue) camValue.textContent = Math.round(settings.cameraAlpha / 255 * 100) + '%';
      saveSettings();
    });
  }

  const calibBtn = document.getElementById('btn-calibrate');
  if (calibBtn) calibBtn.addEventListener('click', startCalibration);

  const beatBox = document.getElementById('beat-indicator');
  if (beatBox) beatBox.addEventListener('click', () => { if (calibrating) tapCalibration(); });
}

function startCalibration() {
  ensureSounds();
  calibrating = true;
  calibLastBeat = -1;
  calibTaps = [];
  calibStartWall = millis() + 1200; // 1.2 秒预备
  calibLastTapWall = 0;

  const feedback = document.getElementById('calibrate-feedback');
  if (feedback) feedback.textContent = '准备…';
  const result = document.getElementById('calibrate-result');
  if (result) result.textContent = '跟着鼓点按空格 / 点击方框';
}

/**
 * 每帧推进校准节拍：按 120 BPM 打点，并高亮当前拍。
 */
function updateCalibration() {
  if (!calibrating) return;
  const now = millis();
  const beatBox = document.getElementById('beat-indicator');
  const feedback = document.getElementById('calibrate-feedback');

  if (now < calibStartWall) {
    if (feedback) feedback.textContent = '准备…';
    return;
  }

  const beat = Math.floor((now - calibStartWall) / CALIB_INTERVAL);

  if (beat >= CALIB_BEATS) {
    finishCalibration();
    return;
  }

  // 只在节拍变化时打点
  if (beat !== calibLastBeat) {
    calibLastBeat = beat;
    playJudgeSound(beat === 0 ? 'perfect' : 'good');
    if (beatBox) {
      beatBox.innerHTML = Array.from({ length: CALIB_BEATS }, (_, i) =>
        `<span class="beat-dot${i === beat ? ' on' : ''}"></span>`
      ).join('');
    }
  }

  if (feedback && now - calibLastTapWall > 400) {
    feedback.textContent = `第 ${Math.min(beat + 1, CALIB_BEATS)} / ${CALIB_BEATS} 拍`;
  }
}

/**
 * 记录一次打拍，算出距离最近节拍的偏差。
 */
function tapCalibration() {
  if (!calibrating) return;
  const now = millis();
  if (now < calibStartWall) return;

  const beat = Math.round((now - calibStartWall) / CALIB_INTERVAL);
  if (beat < 0 || beat >= CALIB_BEATS) return;

  const delta = now - (calibStartWall + beat * CALIB_INTERVAL);
  calibTaps.push(delta);
  calibLastTapWall = now;

  const feedback = document.getElementById('calibrate-feedback');
  if (feedback) feedback.textContent = delta > 30 ? '慢' : delta < -30 ? '快' : '准';
}

function finishCalibration() {
  calibrating = false;

  const beatBox = document.getElementById('beat-indicator');
  if (beatBox) beatBox.innerHTML = '';

  const result = document.getElementById('calibrate-result');
  const feedback = document.getElementById('calibrate-feedback');

  // 去掉最大最小各一个，减少手滑
  let taps = calibTaps.slice();
  if (taps.length >= 4) {
    taps.sort((a, b) => a - b);
    taps = taps.slice(1, -1);
  }

  if (taps.length < 3) {
    if (feedback) feedback.textContent = '';
    if (result) result.textContent = '有效打拍太少，请再测一次';
    return;
  }

  const avg = taps.reduce((a, b) => a + b, 0) / taps.length;
  const offset = Math.round(constrain(avg, -200, 200));
  settings.offset = offset;
  saveSettings();

  const slider = document.getElementById('offset-slider');
  if (slider) slider.value = offset;
  const value = document.getElementById('offset-value');
  if (value) value.textContent = offset;

  if (feedback) feedback.textContent = '';
  if (result) {
    result.textContent = `平均偏差 ${avg.toFixed(0)}ms → 已把延迟设为 ${offset}ms`;
  }
}
