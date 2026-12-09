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
// 触摸音符用【黄色】。
// 原来用青色，但在曲绘背景上太融了（尤其深海少女那种偏青蓝的曲绘），
// 黄色在绝大多数曲绘上都够跳，也更接近 maimai 内屏的观感。
const TOUCH_COLOR = '#ffd54a'; // 黄：内屏触摸
// 内屏格子底纹仍用青色（和音符区分，避免误以为是音符）
const TOUCH_GRID_COLOR = '#00d4ff';
const HOLD_GRAY = '#8a90a0';   // 灰：长按没接住时的颜色

// HOLD_COLOR 的 RGB 三元组，给 HoldFX 这类需要数值色的地方用
// （'#ffd54a' → [255, 213, 74]）
const HOLD_COLOR_RGB = [255, 213, 74];
const ROTATION_OFFSET = -Math.PI / 8; // 判定圈整体旋转（-22.5°）

// ---------------------------------------------------------------------------
// 判定常量
// ---------------------------------------------------------------------------
// 判定时间窗（毫秒）。
//
// 数值取舍：
//   good 决定「音符到达判定圈后要停留多久才判 MISS」。
//   原来 good=400，音符会在判定线上停 400ms 不动，视觉上像卡住。
//   收到 260 后停留时间减半，同时仍然给手势识别留了足够容错。
//
//   perfect/great 也相应收紧，让手感更接近音游：
//     原版 maimai 的 PERFECT 大约 ±60ms，这里放宽到 ±110ms
//     因为手势识别本身有延迟，太严会全是 MISS。
const JUDGE_WINDOWS = { perfect: 110, great: 190, good: 260 };

// 命中窗口：比 GOOD 宽一些，给「看到音符进圈就捏」留容错。
// 这个值必须和 findJudgeTarget / updateNotes 的 miss 判定保持一致，
// 否则会出现「提前捏合已经打中了，但音符到 GOOD 窗口就被判 miss」的矛盾。
const HIT_WINDOW = JUDGE_WINDOWS.good * 1.6;   // ≈ 416ms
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
let chartNotes = [];                // 整首谱面（从 simai 解析而来，按 hitTime 升序）
let spawnCursor = 0;                // 下一个要生成的谱面下标
let chartNeedsReload = false;       // 教程退出后谱面被清空，开局前需要重新载入
let chartCache = null;              // 上次成功载入的谱面副本 { index, notes, info }
let countInPending = false;         // 开场鼓点进行中，音乐还没开始

// ---- 曲绘 ----
// jacket 支持两种写法：
//   'https://...'  → 直接当远程图加载（推荐，CDN 比本地快，也不占仓库体积）
//   'assets/...'   → 本地基名，自动试 png/jpg/jpeg/webp
// jacketLocal 是兜底：远程图崩了（CDN 抽风 / 被墙 / 断网）就退回本地这张，
// 保证画面不会开天窗。
const JACKET_SHENHAI = 'https://res.cloudinary.com/nhy8dtin/image/upload/v1796806916/yc5edfxtmhypyknvnyzn.webp';
const JACKET_SHENHAI_LOCAL = 'assets/jackets/shenhai';

// 谱面来源（可在设置里换）
const CHART_SOURCES = [
  {
    url: 'assets/charts/10315_深海少女DX/maidata.txt', level: 3,
    name: '深海少女 DX · lv6.5',
    jacket: JACKET_SHENHAI,
    jacketLocal: JACKET_SHENHAI_LOCAL,
    lv: '6.5', diff: 'advanced', diffLabel: '高级',
  },
  {
    url: 'assets/charts/10315_深海少女DX/maidata.txt', level: 4,
    name: '深海少女 DX · lv9.5',
    jacket: JACKET_SHENHAI,
    jacketLocal: JACKET_SHENHAI_LOCAL,
    lv: '9.5', diff: 'expert', diffLabel: '专家',
  },
  {
    url: 'assets/charts/10106_BADENDNIGHT_DX/maidata.txt', level: 3,
    name: 'BAD∞END∞NIGHT · lv7.8',
    jacket: 'assets/jackets/badend',
    lv: '7.8', diff: 'advanced', diffLabel: '高级',
  },
];

// 选曲页里的一首歌。一首歌可以挂多张谱面（= 多个难度）。
// charts 里存的是 CHART_SOURCES 的下标 —— 引擎仍然只认那个下标，
// 这样加曲目不用动 loadChart / settings 那一套。
const SONGS = [
  {
    title: '深海少女',
    artist: 'ゆうゆ',
    jacket: JACKET_SHENHAI,
    jacketLocal: JACKET_SHENHAI_LOCAL,
    charts: [0, 1],
  },
  {
    title: 'BAD∞END∞NIGHT',
    artist: 'ひとしずくP・やま△',
    jacket: 'assets/jackets/badend',
    charts: [2],
  },
];
const SETTINGS_DEFAULT_CHART = 0;   // 默认用第一个

let chartInfo = null;               // SimaiChart.parse 的结果（bpm / notes / totalMs / title…）
let chartLoading = false;

const BPM_FALLBACK = 120;           // 谱面没有 BPM 时的兜底

// 谱面起始偏移：谱面第 0 拍对应歌曲的第几毫秒（自动对齐算出，可手动微调）
let chartOffsetMs = 0;

/**
 * 开播预滚：正式开局前，让歌曲先「空跑」这么多毫秒，
 * 使得第一个音符出现时人已经就位。
 *
 * 为什么需要：谱面第 0 拍在歌曲第 40 秒左右，如果老老实实等，
 * 开局要干等 40 秒才能看到第一个音符（虽然能听到前奏）。
 * 所以开局时直接从「谱面开始前 N 秒」这个位置进去。
 */
const LEAD_IN_MS = 3000;

const BASE_NOTE_TRAVEL = 2000;      // 流速 5 时 tap/hold 从圆心到判定圈的毫秒数
const BASE_STAR_TRAVEL = 1500;      // 流速 5 时 slide 滑过一段的毫秒数

// ---------------------------------------------------------------------------
// 完成度（达成率）—— 参考 maimai DX，上限 101%
// ---------------------------------------------------------------------------
// 每个音符按判定给分，累加后除以「满分」，再乘 1.01。
//   PERFECT 100%、GREAT 70%、GOOD 40%、MISS 0%
// 这样全 PERFECT 就是 101.0000%，和原版一致。
const ACHIEVE_WEIGHT = { perfect: 1.0, great: 0.7, good: 0.4, miss: 0 };
const ACHIEVE_MAX = 1.01;

/** 当前完成度，0 ~ 1.01 */
function achievement() {
  if (!chartNotes.length) return 0;
  let sum = 0;
  sum += judgeCounts.perfect * ACHIEVE_WEIGHT.perfect;
  sum += judgeCounts.great * ACHIEVE_WEIGHT.great;
  sum += judgeCounts.good * ACHIEVE_WEIGHT.good;
  // miss 权重是 0，不用加
  return (sum / chartNotes.length) * ACHIEVE_MAX;
}

/** 完成度百分比文字，例如 "87.34%" */
function achievementText() {
  return (achievement() * 100).toFixed(2) + '%';
}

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
let seekTargetMs = 0;      // 开局时希望跳到歌曲的哪个位置（用于判断 seek 是否生效）
let seekDoneAt = 0;        // seek 完成时刻
let tutorialStartWall = 0; // 教程本课开始时刻（millis），由教程模块写入

/** 原始音乐时间（毫秒），不含 offset 补偿 */
function rawTimeMs() {
  if (paused) return pausedRawTime;

  // 开场鼓点期间：音乐还没开始，时间轴冻结在 0，
  // 否则音符会在鼓点的时候就提前飞出来。
  if (countInPending) return 0;

  // 教程模式：没有音乐，时间完全由系统时钟驱动。
  // 教程模块在每课开始时把 lessonStartWall 记进 tutorialStartWall，
  // 这里直接返回「从本课开始到现在过了多久」。
  if (isTutorialMode()) {
    return millis() - tutorialStartWall;
  }

  if (clockMode === 'audio' && songReady()) {
    const t = songCurrentTime() * 1000;
    // seek 兜底：某些浏览器（含无头模式）设置 currentTime 后不生效，
    // 表现为音乐从头开始播。这时用系统时钟补足被跳过的部分。
    if (seekTargetMs > 0 && t < seekTargetMs - 500) {
      return (millis() - audioStartWall);
    }
    return t;
  }
  return millis() - audioStartWall;
}

/** 当前是否处于教程模式 */
function isTutorialMode() {
  return typeof Tutorial !== 'undefined' && Tutorial.isActive();
}

/**
 * 谱面时间（毫秒）：音符「应在何时到达判定圈」。
 *
 * 只由音乐时间和谱面起始偏移决定，【不包含】判定偏移。
 * 这样音符的视觉位置永远严格跟随音乐，玩家看到的就是真实时刻。
 */
function chartTimeMs() {
  return rawTimeMs() - chartOffsetMs;
}

/**
 * 判定时间（毫秒）：用来和音符的 hitTime 比较，决定 PERFECT/GREAT/GOOD。
 *
 * = 谱面时间 + 判定偏移
 *
 * 判定偏移（settings.judgeOffset）按音游惯例：
 *   正值 -> 判定提前（觉得「我按准了却判晚了」就把值调大）
 *   负值 -> 判定延后
 * 它只影响「什么时候算命中」，不影响音符画在哪、飞到哪。
 */
function judgeTimeMs() {
  return chartTimeMs() + settings.judgeOffset;
}

/** 暂停时用来画静止画面的时间（音符位置用，不含判定偏移） */
function pausedNow() {
  return pausedRawTime - chartOffsetMs;
}

/** 当前谱面的 BPM */
function chartBpm() {
  return (chartInfo && chartInfo.bpm) || BPM_FALLBACK;
}

/** 一拍多少毫秒 */
function beatMs() {
  return 60000 / chartBpm();
}

/**
 * 流速 1~10 映射到飞行时间。
 *
 * 不用简单的 5/speed：那样 1 档要飞 10 秒（看不过来）、10 档只飞 1 秒（来不及反应）。
 * 改用指数曲线，让每一档的「观感变化」接近相等：
 *   1 档 ≈ 4.0 秒（很慢，适合新手认音符）
 *   5 档 ≈ 2.0 秒（默认）
 *   10 档 ≈ 1.0 秒（很快，接近高难谱面手感）
 */
function travelBaseBySpeed(speed) {
  const s = constrain(speed, 1, 10);
  // speed=5 时为 1.0；speed=1 时约 2.0；speed=10 时约 0.5
  return Math.pow(2, (5 - s) / 4.5);
}

/** 当前设置下的 tap/hold 飞行时间 */
function noteTravelTime() {
  return BASE_NOTE_TRAVEL * travelBaseBySpeed(settings.speed);
}

/** 当前设置下的 slide 滑动时间 */
function starTravelTime() {
  return BASE_STAR_TRAVEL * travelBaseBySpeed(settings.speed);
}

/**
 * 一颗星星从起点滑到终点的毫秒数 —— 严格按谱面的 [x:y] 时值算。
 *
 * 谱面里星星的写法是 `1-4[4:3]`：起点 1、终点 4、时长 3/4 拍。
 * 解析器把它存进 durationBeats（单位：拍），这里换算成毫秒。
 *
 * 为什么不用星noteTravelTime()：
 *   那是「音符从画面外飞到判定点」的渲染时长，跟音乐节拍无关。
 *   星星的滑动是【音乐时间轴上的事件】，必须由 BPM 决定，
 *   否则滑到终点的那一刻和鼓点完全对不上（这就是之前的问题）。
 *
 * 没有 [x:y] 时（少数谱面省略），按 1 拍兜底 —— 至少和节拍对齐，
 * 而不是跟着渲染速度乱飘。
 */
function slideSpanMs(n) {
  const beats = (n.durationBeats && n.durationBeats > 0) ? n.durationBeats : 1;
  const raw = beats * beatMs();
  // 下限 160ms：谱面里最细的星星只有 1/8 拍（137BPM 下约 55ms），
  // 人手根本来不及滑，尾判必然全 MISS。给一个下限保证可玩，
  // 同时不影响正常长度的星星（都是 1/2 拍以上）。
  return Math.max(raw, SLIDE_MIN_SPAN_MS);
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
  speed: 5,           // 流速 1~10（越大音符飞得越快）
  judgeOffset: 0,     // 判定偏移(ms)：正值 = 判定提前，负值 = 判定延后
  chartOffsetMs: 0,   // 谱面起始偏移(ms)：谱面第 0 拍 = 歌曲第几毫秒
  bgDim: 0.40,        // 背景曲绘亮度 0.1~1.0（越小越暗，音符越醒目）
  chartIndex: SETTINGS_DEFAULT_CHART, // 使用哪个谱面
  musicVolume: 0.7,   // 音乐音量 0~1
  sfxVolume: 0.85,    // 音效音量 0~1
};

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (typeof saved.speed === 'number') settings.speed = constrain(saved.speed, 1, 10);
    // 兼容旧字段名 offset
    const jo = typeof saved.judgeOffset === 'number' ? saved.judgeOffset : saved.offset;
    if (typeof jo === 'number') settings.judgeOffset = constrain(jo, -300, 300);
    if (typeof saved.bgDim === 'number') settings.bgDim = constrain(saved.bgDim, 0.1, 1.0);
    if (typeof saved.chartIndex === 'number') {
      settings.chartIndex = constrain(saved.chartIndex, 0, CHART_SOURCES.length - 1);
    }
    if (typeof saved.chartOffsetMs === 'number') {
      settings.chartOffsetMs = constrain(saved.chartOffsetMs, -5000, 200000);
    }
    if (typeof saved.musicVolume === 'number') settings.musicVolume = constrain(saved.musicVolume, 0, 1);
    if (typeof saved.sfxVolume === 'number') settings.sfxVolume = constrain(saved.sfxVolume, 0, 1);
  } catch (e) {
    console.warn('[设置] 读取失败，使用默认值', e);
  }  chartOffsetMs = settings.chartOffsetMs;
  loadBestScores();
}

// ---------------------------------------------------------------------------
// 最高分（按谱面记录，存 localStorage）
// ---------------------------------------------------------------------------
const BEST_KEY = 'maimai-best-score';
let bestScores = {};

function loadBestScores() {
  try {
    const raw = JSON.parse(localStorage.getItem(BEST_KEY) || '{}');
    bestScores = raw && typeof raw === 'object' ? raw : {};
  } catch (e) {
    bestScores = {};
  }
}

/** 某张谱面的历史最高分，没有则返回 null */
function bestOf(chartIndex) {
  const b = bestScores[String(chartIndex)];
  return b && typeof b.score === 'number' && b.score > 0 ? b : null;
}

/** 结算时刷新最高分，返回这次是否破纪录 */
function recordBest(chartIndex, sc, ach) {
  if (!(sc > 0)) return false;
  const key = String(chartIndex);
  const prev = bestScores[key];
  if (prev && prev.score >= sc) return false;
  bestScores[key] = { score: Math.round(sc), ach: Math.round(ach * 100) / 100 };
  try {
    localStorage.setItem(BEST_KEY, JSON.stringify(bestScores));
  } catch (e) {
    console.warn('[最高分] 保存失败', e);
  }
  return true;
}

function saveSettings() {
  try {
    settings.chartOffsetMs = chartOffsetMs;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (e) {
    console.warn('[设置] 保存失败', e);
  }
}

// ---------------------------------------------------------------------------
// 手势引擎（MediaPipe Gesture Recognizer）
// ---------------------------------------------------------------------------
// 运行时和模型都【自托管】在同源目录下（vendor/ 和根目录的 .task），
// 不走任何外部 CDN。这样在 Cloudflare Pages 上：
//   · 全部同源 → 没有跨域、没有连接重置，也不会被墙
//   · 走 Cloudflare 边缘缓存 → 别人第二次访问是秒开的
//   · 版本锁定，不会被上游 CDN 改坏
const MP_VERSION = "0.10.21";
// 路径要以【站点根】为基准，不能写相对路径：
//   动态 import() 的说明符是相对【当前 JS 文件】解析的，
//   game.js 在 js/ 下，写 './vendor/...' 会变成 /js/vendor/... → 404。
//   这里用 window.location 拼绝对地址，放在哪个目录下都对。
const MP_ROOT = new URL("vendor/mediapipe", document.baseURI).href.replace(/\/$/, "");

// 自托管失败时的兜底 CDN（只在自托管真的读不到时才用）
const MP_URLS_FALLBACK = [
  `https://registry.npmmirror.com/@mediapipe/tasks-vision/${MP_VERSION}/files`,
  `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`,
];

// 本地模型永远优先；file:// 下读不了本地文件，才退回 Google 的地址。
const MODEL_LOCAL = "gesture_recognizer.task";
const MODEL_CDN = "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";

/**
 * 按优先级给出「运行时根目录」候选。
 *   http(s) → 先用同源自托管，实在不行再回落到 CDN
 *   file:// → 直接 CDN（本地文件会被 CORS 拦）
 */
function mpRootUrls() {
  if (isFileProtocol()) return MP_URLS_FALLBACK.slice();
  return [MP_ROOT].concat(MP_URLS_FALLBACK);
}

/** 模型地址候选：本地优先，file:// 下反过来 */
function modelUrls() {
  if (isFileProtocol()) return [MODEL_CDN, MODEL_LOCAL];
  return [MODEL_LOCAL, MODEL_CDN];
}

let video, recognizer = null, hands = [], lastVideoTime = -1;
let lastPoseLog = 0;
let recognizerLoading = false;   // 防重入：模型加载中就不要重复请求
let recognizerFailed = false;    // 加载失败过，避免反复重试拖慢页面
let recognizerStartedAt = 0;     // 开始加载的时刻（用于首页进度提示）
let recognizerDoneAt = 0;        // 加载完成（成功或失败）的时刻
let recognizerProgress = 0;      // 模型下载百分比 0~100（首页进度条用）
let recognizerPhase = 'runtime'; // 'runtime' 下载运行时 / 'model' 下载模型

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

/**
 * 加载手势模型。
 *
 * 顺序经过实测优化：
 *   ① 运行时：同源自托管优先（Cloudflare 上同源 + 边缘缓存，最快）
 *   ② delegate：先 CPU 再 GPU。原来先 GPU，实测在无 GPU / 驱动不支持时
 *      必失败一次，白白多花好几秒才回落 —— 而 CPU 本来就够快。
 *   ③ 模型：本地 .task 优先（同源，0 额外延迟）
 *
 * 全程用 recognizerProgress 记录真实下载百分比，
 * 首页的状态条据此显示「手势 45%」这样的进度。
 */
async function loadGestureRecognizer() {
  if (recognizer) return;
  if (recognizerLoading) return;      // 防重入
  if (recognizerFailed) return;       // 失败过就不再重试，避免反复卡顿

  recognizerLoading = true;
  recognizerStartedAt = millis();
  recognizerDoneAt = 0;
  recognizerProgress = 0;
  recognizerPhase = 'runtime';
  console.log('[手势] 开始加载手势模型…');

  try {
    for (const base of mpRootUrls()) {
      let vision, fileset;
      try {
        vision = await import(/* @vite-ignore */ `${base}/vision_bundle.mjs`);
        fileset = await vision.FilesetResolver.forVisionTasks(`${base}/wasm`);
        console.log('[手势] 运行时加载成功：', base);
      } catch (e) {
        console.warn('[手势] 运行时加载失败：', base, e);
        continue;
      }

      recognizerPhase = 'model';
      for (const model of modelUrls()) {
        // ---- 先把模型下载下来，带真实进度 ----
        //
        // 为什么不用 createFromOptions 直接传 URL：
        //   那样内部用 fetch 但不暴露 onprogress，首页只能显示「…」，
        //   玩家不知道是卡住了还是在动。这里自己下成 Blob，
        //   再用 objectURL 交给它，进度条就是真的。
        const modelUrl = await fetchModelWithProgress(model);
        if (!modelUrl) continue;

        // CPU 优先：GPU delegate 在没有可用 GPU 时必失败，且失败很慢
        for (const delegate of ["CPU", "GPU"]) {
          try {
            recognizer = await vision.GestureRecognizer.createFromOptions(fileset, {
              baseOptions: { modelAssetPath: modelUrl, delegate },
              runningMode: "VIDEO",
              numHands: 2,
            });
            const cost = ((millis() - recognizerStartedAt) / 1000).toFixed(1);
            recognizerProgress = 100;
            console.log('[手势] 模型加载成功：', model, 'delegate=', delegate, `（${cost}s）`);
            return;
          } catch (e) {
            console.warn('[手势] 模型创建失败：', model, delegate, e);
          }
        }
      }
    }
    recognizerFailed = true;
    console.error('[手势] 手势模型加载全部失败！');
  } finally {
    recognizerLoading = false;
    recognizerDoneAt = millis();
  }
}

/**
 * 下载模型文件并上报真实进度。
 *
 * 返回一个 objectURL（成功）或 null（失败）。
 * 拿不到 Content-Length 时（chunked / 被代理剥掉头），
 * 退化成「按已下载字节估算」的假进度，至少让进度条在动。
 */
async function fetchModelWithProgress(url) {
  try {
    const res = await fetch(url, { cache: 'force-cache' });
    if (!res.ok) {
      console.warn('[手势] 模型下载失败：', url, res.status);
      return null;
    }

    const total = Number(res.headers.get('Content-Length')) || 0;

    // 读不到 Content-Length：直接整包拿，进度条按阶段跳
    if (!total || !res.body) {
      const blob = await res.blob();
      recognizerProgress = 100;
      return URL.createObjectURL(blob);
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      // 留 2% 给后面的初始化和建 recognizer
      recognizerProgress = Math.min(97, Math.round(received / total * 97));
    }

    const blob = new Blob(chunks, { type: 'application/octet-stream' });
    console.log('[手势] 模型下载完成：',
      (received / 1048576).toFixed(1) + ' MB');
    return URL.createObjectURL(blob);
  } catch (e) {
    console.warn('[手势] 模型下载异常：', url, e);
    return null;
  }
}

/** 手势加载进度：给首页状态条用。{ state, pct, ms } */
function gestureLoadState() {
  const ms = recognizerDoneAt
    ? recognizerDoneAt - recognizerStartedAt
    : (recognizerStartedAt ? millis() - recognizerStartedAt : 0);

  if (recognizer) return { state: 'ok', pct: 100, ms };
  if (recognizerLoading) return { state: 'loading', pct: recognizerProgress, ms };
  if (recognizerFailed) return { state: 'fail', pct: 0, ms };
  return { state: 'idle', pct: 0, ms: 0 };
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
// 双压时放宽的捏合阈值。
//
// 注意不能太宽：手自然半张时 ratio 约 0.55~0.60，
// 之前的 0.62 会让「只是把手放在判定圈上、没有捏」也判成命中。
// 现在收紧到 0.50，并且还要求「相对这只手自己的张开基线有收拢」。
const PINCH_RATIO_DOUBLE = 0.50;

/** 触发半径（像素）。用函数而不是常量，保证跟随判定圈缩放。 */
function triggerRadius() {
  return judgeRadius * TRIGGER_RATIO;
}

let handOpenBaseline = {};   // handId → 这只手「张开时」的捏合比基线

// ---- 手势运行时状态 ----
// 这几个必须在这里声明，不能只靠 startGame() 里赋值：
//   ① 赋值会给未声明的名字隐式创建全局变量，但【读】会抛 ReferenceError；
//   ② 校准时还没进 startGame，drawHandIndicators 已经在读它们了 ——
//      没有声明的话校准界面每帧都会报 "pinchSmooth is not defined"，画面直接卡死。
let pinchSmooth = {};        // handId → 捏合比的 EMA 平滑值（判定与显示共用）
let fistState = {};          // handId → 这一帧是否判定为「捏合」
let fistFrames = {};         // handId → 手势防抖计数 { fist, count }
let holdTracker = {};        // handId → 正在长按的音符

// ---------------------------------------------------------------------------
// 挥动识别（星星用）：跟踪手腕相对圆心的角度变化
// ---------------------------------------------------------------------------
const SWIPE_WINDOW_MS = 90;       // 用最近多少毫秒的角度差算角速度
const SWIPE_MIN_SPEED = 0.0025;   // 最小角速度（判定点索引/毫秒），约 400ms 划过一格
const SWIPE_MIN_RADIUS = 0.4;     // 手必须在这个半径比例以外才是「划圈」而不是「点中心」

// 星星：指尖指到多近算命中（相对判定圈半径）。
// 0.22 大约是判定圈半径的 1/5，屏幕上约 60px，刚好覆盖手指的落点误差。
const SLIDE_FINGER_RATIO = 0.22;

// 星星滑到终点之后，还允许这么久之内指到（给玩家反应余量）
// 星星滑到终点之后，还允许这么久之内指到（给玩家一点反应余量）。
//
// 原来是 800ms，但星星在屏幕上「多留」的这段时间会直接压到下一颗星星头上：
// 谱面里很多星星只隔 1752ms 就来了，加上 800 的尾巴就会重叠。
// 220ms 足够覆盖手滑过去的一点误差，又几乎不会和下一颗撞上。
const SLIDE_GRACE_MS = 220;

// 星星滑动的时长下限（毫秒）。
// 谱面里最细的星星是 1/8 拍（137BPM 下约 55ms），人手根本来不及完成滑动，
// 尾判必然全 MISS。给一个下限保证可玩；正常的星星都是 1/2 拍以上，不受影响。
const SLIDE_MIN_SPAN_MS = 160;

// 星星「提前多久出现」（毫秒，流速 5 时）。
//
// 星星不像 tap 那样从画面外飞进来 —— 它一开始就停在起点等提示圈收缩，
// 所以这个值只决定「玩家能提前多久看到下一颗星星要来」，
// 不能太大，否则会跟前一颗还在滑的星星挤在一起。
//
// 800ms ≈ 1.8 拍（137BPM），看得清又不打架。
const SLIDE_APPEAR_MS = 620;

// 星星：手指要滑到终点多近才算完成（比接住的 0.22 稍宽）
const SLIDE_END_RATIO = 0.28;

// ---- 星星本体 / 起点提示圈的尺寸 ----
// 提示圈和星星同时出现，圈一路收缩；收到「和星星外沿一样大」的那一帧
// 就是 hitTime —— 该接住的时机。收到重合之后，星星才出发。
const SLIDE_STAR_R = 26;                    // 星星外接半径（drawStar 的 outerR）
const SLIDE_STAR_DIA = SLIDE_STAR_R * 2;    // 星星外沿直径 52 = 提示圈的终点
const SLIDE_RING_START_DIA = 96;            // 提示圈一开始的直径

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

// ---------------------------------------------------------------------------
// 摄像头预热
// ---------------------------------------------------------------------------
// 为什么要在页面加载时就申请，而不是等点「开始游戏」：
//   浏览器弹权限框时，整个 JS 主线程会被挂起几百毫秒到几秒。
//   如果这发生在音乐刚开始播放的那一刻，游戏时间会直接跳掉，
//   开局几拍的音符全部错位。
//   所以提前在页面加载后申请，把这次停顿挪到「还没开始玩」的时候。

let cameraPending = false;   // 是否正在申请摄像头
let cameraReady = false;     // 摄像头是否已可用
let cameraError = null;      // 申请失败原因

function warmupCamera() {
  if (cameraPending || cameraReady || video) return;
  cameraPending = true;
  cameraWarmupStart = millis();

  // 先查一下浏览器是否支持
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    cameraPending = false;
    cameraError = '浏览器不支持摄像头（或不是安全上下文）';
    console.warn('[摄像头]', cameraError);
    return;
  }

  // createCapture 内部走 getUserMedia。这里直接调用它，
  // 让它尽早触发权限框。
  const WARMUP_TIMEOUT_MS = 10000;   // 超过这个时间还没就绪就放弃等待
  const t0 = millis();

  try {
    video = createCapture(VIDEO, () => {
      cameraPending = false;
      cameraReady = true;
      console.log('[摄像头] 已就绪');
    });
    video.size(640, 480);
    video.hide();

    // createCapture 的回调在部分浏览器上不触发，用轮询兜底
    const poll = setInterval(() => {
      if (video && video.elt && video.elt.readyState >= 2) {
        cameraReady = true;
        cameraPending = false;
        clearInterval(poll);
        console.log('[摄像头] 已就绪（轮询确认）');
      } else if (millis() - t0 > WARMUP_TIMEOUT_MS) {
        cameraPending = false;
        clearInterval(poll);
        if (!cameraReady) {
          cameraError = '摄像头未就绪（可能被拒绝、无设备，或浏览器未授权）';
          console.warn('[摄像头]', cameraError);
          // 明确告诉用户：没摄像头也能用键盘玩
          if (typeof showToast === 'function') {
            showToast('摄像头未就绪，手势识别不可用。可按键盘 1~8 游玩。', 5000);
          }
        }
      }
    }, 300);
  } catch (e) {
    cameraPending = false;
    cameraError = e && e.message ? e.message : String(e);
    console.error('[摄像头] 申请失败：', e);
  }
}

/** 摄像头当前是否可用（用于开局判断） */
function cameraUsable() {
  return cameraReady && video && video.elt && video.elt.readyState >= 2;
}

function setup() {
  console.log('[启动] setup 开始');
  safeStep('创建画布', () => createCanvas(windowWidth, windowHeight).parent('game'));
  safeStep('读取设置', loadSettings);
  safeStep('绑定设置面板', bindSettingsUI);
  // 把保存的背景亮度应用到曲绘
  safeStep('应用背景亮度', () => {
    if (typeof Background !== 'undefined') Background.setDim(settings.bgDim);
  });
  safeStep('环境检查', checkRuntimeEnv);
  safeStep('加载音乐', loadSong);
  safeStep('加载谱面', () => { bootstrapChart(); });
  // 尽早申请摄像头权限：权限框会挂起主线程，必须挪到开局之前
  safeStep('预热摄像头', warmupCamera);

  // 手势模型【在首页就开始加载】。
  //
  // 之前只在 startGame/startTutorial/校准里才触发，玩家在首页看到的
  // 「手势」永远停在等待中，而点开始之后又要干等十几秒下 8MB 模型。
  // 现在和摄像头一起在 setup 里启动，玩家读规则的时间正好用来下载。
  // 这里不 await：setup 不能阻塞，p5 的 draw 要马上跑起来。
  safeStep('预加载手势模型', () => { loadGestureRecognizer(); });

  // 音效延迟到用户第一次点击时再创建（见 ensureSounds），
  // 避免 file:// 或自动播放策略下在 setup 里创建 AudioContext 抛异常。
  removeLoadingOverlay();
  console.log('[启动] setup 完成，画布', width, 'x', height);
}

/** 启动时异步加载谱面（不阻塞 setup） */
async function bootstrapChart() {
  await loadChart(settings.chartIndex);
  syncChartSelect();
  syncChartOffsetUI();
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
 *
 * 会等两件事就绪才真正开局，避免开局瞬间卡顿导致时间轴错位：
 *   1. 音乐加载完成（否则没声音、时钟退回系统时间）
 *   2. 摄像头权限已处理完（权限框会挂起主线程，卡在开局那一秒就全乱了）
 *
 * 等待期间显示提示，不让玩家以为点了没反应。
 */
let pendingStart = false;
let pendingFromResult = false;

/**
 * 是否需要等摄像头。
 *
 * 只在「权限框可能还开着」时才等：
 *   · cameraPending 为 true 且还没超过等待上限
 *   · 一旦就绪、失败、或超时，都立即放行，绝不让开局无限卡住
 */
const CAMERA_WAIT_LIMIT_MS = 12000;  // 最多等这么久
let cameraWarmupStart = 0;

function needWaitCamera() {
  if (!cameraPending) return false;
  if (cameraReady || cameraError) return false;
  // 超过上限就不再等：宁可没摄像头，也不能卡住游戏
  if (cameraWarmupStart && millis() - cameraWarmupStart > CAMERA_WAIT_LIMIT_MS) {
    cameraError = cameraError || '摄像头准备超时';
    return false;
  }
  return true;
}

function requestStart(fromResult) {
  if (songLoading) {
    pendingStart = true;
    pendingFromResult = !!fromResult;
    showToast('音乐加载中，请稍候…');
    return;
  }
  // 摄像头权限框还没处理完：等它，别让游戏在弹框期间跑起来
  if (needWaitCamera()) {
    pendingStart = true;
    pendingFromResult = !!fromResult;
    showToast('正在准备摄像头…请在浏览器提示中允许使用摄像头');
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
  try {
    drawFrame();
  } catch (e) {
    // 关键防御：任何一帧里的异常都不能让整个渲染循环停下。
    // 之前出现过一个「变量未定义」的笔误，导致每帧都抛异常，
    // 表现就是画面完全静止（而音乐还在放）。
    // 这里捕获后只打印一次，画面继续跑，至少不会卡死。
    reportFrameError(e);
  }
}

let lastFrameErrorMsg = '';
let frameErrorCount = 0;

function reportFrameError(e) {
  const msg = (e && e.message) ? e.message : String(e);
  frameErrorCount++;
  // 同样的错误只打印前 3 次，避免刷屏
  if (msg !== lastFrameErrorMsg || frameErrorCount <= 3) {
    console.error('[渲染] 第 ' + frameErrorCount + ' 次异常：', e);
    lastFrameErrorMsg = msg;
  }
  // 次数过多说明有持续性 bug，明确提示用户
  if (frameErrorCount === 200 && typeof warnRuntime === 'function') {
    warnRuntime('渲染出现持续异常（' + msg + '），游戏可能显示不正常。<br>' +
      '请按 F12 查看控制台红色报错，把第一条发给开发者。');
  }
}

function drawFrame() {
  background(11, 11, 20); // --bg #0b0b14
  discRadius = min(width, height) * 0.30;
  judgeRadius = min(width, height) * 0.38;
  centerX = width * 0.5;
  centerY = height * 0.55;

  // 有待开始请求时，每帧检查前置条件是否都满足了
  if (pendingStart && !gameStarted) {
    if (!songLoading && !needWaitCamera()) {
      const fromResult = pendingFromResult;
      pendingStart = false;
      hideToast();
      if (fromResult) hide('result');
      hide('menu');
      show('game');
      startGame();
    } else if (needWaitCamera()) {
      showToast('正在准备摄像头…请在浏览器提示中允许使用摄像头');
    }
  }

  if (!gameStarted) {
    // 校准阶段也要识别手 + 画标识。
    // 否则玩家在校准器里捏合时完全看不到反馈，等于盲操作。
    updateHands();
    // 首页：把手的位置喂给粒子特效，用来做按钮悬停。
    // 只在菜单可见时才有意义，MenuFX 自己会判断。
    if (typeof MenuFX !== 'undefined') MenuFX.setHands(hands);
    drawCalibrationHands();
    updateCalibration();
    return;
  }

  // ---- 背景 ----
  // 教程模式：不画曲绘，用纯深色底，让玩家专注看音符和文字提示。
  // 正式游玩：曲绘驱动（全屏毛玻璃+压暗，圆盘内屏清晰），
  //           两层都随完成度从黑白被逐块点亮成彩色。
  if (isTutorialMode()) {
    drawTutorialBackdrop();
  } else {
    const prog = achievement();
    if (typeof Background !== 'undefined') {
      Background.setProgress(prog);
      Background.drawBackdrop(width, height);
      // 每涨 5% 时，在毛玻璃上叠一次「由下往上」的光波特效
      if (typeof Background.drawWave === 'function') {
        Background.drawWave(width, height);
      }
    } else {
      drawFallbackBg();
    }
  }

  // 注意：这里【不再绘制摄像头画面】。
  // 摄像头仍然用于手势识别（updateHands 需要视频帧），
  // 但画面绝不显示出来——背景只保留曲绘。

  if (paused) {
    drawDisc();
    drawJudgePoints();
    drawTouchZoneGrid(pausedNow());
    drawHandIndicators();
    drawNotes(pausedNow());
    drawMissEffects();
    drawEmptyEffects();
    drawParticles();
    return;
  }

  // 两个时间基准，各司其职：
  //   now      音符位置（严格跟随音乐，不含判定偏移）
  //   judgeNow 判定时刻（含判定偏移，用于比较 hitTime）
  const now = chartTimeMs();
  const judgeNow = judgeTimeMs();

  drawDisc();
  drawJudgePoints();
  // 内屏触摸分区底纹：让玩家提前看到下一颗触摸音符会落在哪一格
  drawTouchZoneGrid(now);
  // 教程讲解阶段：在圆盘上演示一个假音符，让玩家先看懂再动手
  if (isTutorialMode() && typeof Tutorial !== 'undefined' && Tutorial.drawDemo) {
    Tutorial.drawDemo();
  }

  // 开场鼓点期间：音符先不出场，等音乐真正开始再飞。
  // 否则第一颗音符会在鼓点时冻结在半径上，看起来像卡住。
  if (!countInPending) {
    updateNotes(now);
    drawNotes(now);
  }
  drawMissEffects();
  drawEmptyEffects();
  drawParticles();
  // 打击特效画在音符之上，确保命中反馈不会被音符盖住
  if (typeof HitFX !== 'undefined') HitFX.draw();
  // 长按的持续光波 / 外飞光点，同样盖在音符之上
  if (typeof HoldFX !== 'undefined') HoldFX.draw();

  // 手势：更新 → 悬停特效 → 命中检测
  updateHands();
  drawHandIndicators();
  checkHandHits(judgeNow);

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

  // 教程模式：鼓点、倒数、过关判定都由教程模块处理。
  // 它和正式游玩走的是同一套音符/判定流程，所以手感一致。
  if (isTutorialMode()) {
    if (typeof Tutorial !== 'undefined') Tutorial.update();
    return;   // 教程没有歌曲，不做「歌曲结束」检查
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
  // 1) 圆盘内屏
  //    正式游玩：显示曲绘（清晰版，随完成度点亮）
  //    教程模式：不显示曲绘，只留一圈边框，避免干扰读音符
  if (!isTutorialMode() && typeof Background !== 'undefined' && Background.hasArt()) {
    Background.drawDiscArt(centerX, centerY, discRadius);
    // 点亮时的星星 + 小烟花。
    // 画在圆盘【之后】且不裁剪 —— 星星要能炸到圆盘外面才好看。
    if (typeof Background.drawRevealFx === 'function') Background.drawRevealFx();
  }

  push();
  translate(centerX, centerY);

  // 2) 圆盘描边
  noFill();
  stroke(0, 212, 255, 255); // --cyan
  strokeWeight(2);
  circle(0, 0, discRadius * 2);

  // 3) 内圈装饰线
  noFill();
  stroke(0, 212, 255, 70);
  strokeWeight(1.5);
  circle(0, 0, discRadius * 1.4);

  pop();
}

/** 没有 Background 模块时的兜底背景 */
function drawFallbackBg() {
  push();
  noStroke();
  for (let i = 0; i < height; i += 4) {
    const t = i / height;
    const c = lerpColor(color(18, 20, 38), color(8, 8, 16), t);
    fill(c);
    rect(0, i, width, 4);
  }
  pop();
}

/**
 * 教程专用背景：纯深色 + 极淡的同心圆，不画曲绘。
 *
 * 为什么不画曲绘：教程的重点是让玩家看清音符和文字提示，
 * 背景越干净越好。而且教程是「测试用」，不需要绑定具体歌曲。
 */
function drawTutorialBackdrop() {
  push();
  background(10, 12, 22);

  // 极淡的径向渐变，让圆盘区域稍亮一点
  noStroke();
  const cx = width * 0.5;
  const cy = height * 0.55;
  const maxR = Math.max(width, height) * 0.7;
  for (let r = maxR; r > 0; r -= 6) {
    const t = r / maxR;
    const c = lerpColor(color(16, 19, 34), color(8, 9, 16), t);
    fill(c);
    circle(cx, cy, r * 2);
  }

  pop();
}

// 说明：摄像头画面不再绘制。
// 摄像头仍然会被打开（手势识别需要视频帧），但它只作为识别输入，
// 绝不显示在画面上。背景完全由曲绘负责。
// 如果以后想加「画中画小窗」之类的调试视图，可以在这里单独实现。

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
  const r = triggerRadius();   // 判定范围半径
  for (let i = 0; i < 8; i++) {
    const pos = judgePointPosition(i);
    push();
    noFill();

    // ① 判定范围：一圈很淡的白线（比判定点白线透明得多）
    stroke(255, 255, 255, 42);
    strokeWeight(1.5);
    circle(pos.x, pos.y, r * 2);

    // ② 判定点本体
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
 * 把 SimaiChart 解析出来的音符，转成游戏内部的音符数组。
 *
 * 映射关系：
 *   simai tap   → game tap   （红色，捏合）
 *   simai hold  → game hold  （黄色长条，捏住不放）
 *   simai slide → game slide （星星，手腕划过）
 *   simai touch → game touch （内屏，手掌划过）
 *   break       → 按普通音符处理（分值可另算）
 */
function buildChartFromSimai(parsed) {
  const out = [];

  for (const n of parsed.notes) {
    if (n.type === 'tap') {
      out.push({
        type: 'tap',
        angle: n.angle,
        targetAngle: n.angle,
        hitTime: n.hitTime,
        isBreak: !!n.isBreak,
        judged: false,
      });
    } else if (n.type === 'hold') {
      out.push({
        type: 'hold',
        angle: n.angle,
        targetAngle: n.angle,
        hitTime: n.hitTime,
        holdDuration: n.holdDuration,
        holdEndTime: n.holdEndTime,
        isBreak: !!n.isBreak,
        holding: false,
        grayed: false,
        holdGrade: null,
        judged: false,
      });
    } else if (n.type === 'slide') {
      out.push({
        type: 'slide',
        fromAngle: n.fromAngle,
        toAngle: n.toAngle,
        angle: n.toAngle,
        targetAngle: n.toAngle,
        direction: n.direction,
        curve: n.curve || 'line',   // 'line' 直线 / 'arc' 弧线
        isReturn: !!n.isReturn,
        hitTime: n.hitTime,
        // ---- 首判 + 尾判 两段式 ----
        // 原版 maimai 的星星要在起点接住（首判），一路跟到终点（尾判），
        // 两段各算一次判定。这里用 tailTime 表示「滑到终点」的时刻。
        //
        // ★ 终点时间必须来自谱面的 [x:y] 时长（durationBeats），
        //   不能用 noteTravelTime()（那只是音符飞行的渲染时长）。
        //   之前写成 hitTime + noteTravelTime()，等于让星星按「飞多长时间」
        //   去滑，和音乐的小节结构毫无关系 —— 所以怎么都对不上鼓点。
        //
        //   [4:3] = 3/4 拍，[2:1] = 1/2 拍，乘上每拍毫秒数才是真实时长。
        tailTime: n.hitTime + slideSpanMs(n),
        headJudged: false,     // 首判是否已完成（起点接住）
        tailJudged: false,     // 尾判是否已完成（滑到终点）
        sliding: false,        // 是否正在滑动中
        slideGrade: null,      // 首判的等级，尾判沿用
        judged: false,
      });
    } else if (n.type === 'touch') {
      out.push({
        type: 'touch',
        zone: n.zone,
        zoneIndex: n.zoneIndex,
        angle: n.angle,
        targetAngle: n.angle,
        isHold: !!n.isHold,
        hitTime: n.hitTime,
        judged: false,
      });
    } else {
      continue;
    }
  }

  out.sort((a, b) => a.hitTime - b.hitTime);

  // ---- 标记双压 ----
  // simai 里 "1/2" 表示同时按两个键。解析后它们是 hitTime 完全相同的两个音符，
  // 但绘制时需要区别对待（画成黄色 + 中间加连线），所以这里回填 isDouble。
  const DOUBLE_EPS = 8; // 毫秒；同一时值格内的音符时间差不会超过这个
  let i = 0;
  while (i < out.length) {
    let j = i + 1;
    while (j < out.length && out[j].hitTime - out[i].hitTime <= DOUBLE_EPS) j++;
    if (j - i >= 2) {
      for (let k = i; k < j; k++) {
        out[k].isDouble = true;
        out[k].doubleGroup = i; // 同组标记，画连线用
      }
    }
    i = j;
  }

  return out;
}

/**
 * 加载谱面（异步）。失败时退回空谱面，避免整局无法开始。
 */
/**
 * 从缓存同步还原谱面。
 *
 * 为什么需要：教程会把 chartNotes 换成课程音符，退出时清空。
 * 如果之后直接开正式游戏，谱面是空的 —— 一个音符都不出。
 * 用缓存可以同步还原，不会像异步 loadChart 那样让开局空跑几秒。
 *
 * @returns {boolean} 是否还原成功
 */
function restoreChartFromCache() {
  if (!chartCache || !chartCache.notes || !chartCache.notes.length) return false;
  if (chartCache.index !== settings.chartIndex) return false;

  chartInfo = chartCache.info;
  chartNotes = chartCache.notes.map((n) => ({ ...n }));
  console.log('[谱面] 已从缓存还原：' + chartNotes.length + ' 个音符');
  return true;
}

async function loadChart(index) {
  const src = CHART_SOURCES[index] || CHART_SOURCES[0];
  chartLoading = true;
  try {
    const parsed = await SimaiChart.loadFromFile(src.url, src.level);
    chartInfo = parsed;
    chartNotes = buildChartFromSimai(parsed);

    console.log(`[谱面] ${parsed.title} ${src.name} 载入完成：${chartNotes.length} 个音符，` +
      `BPM ${parsed.bpm}，时长 ${(parsed.totalMs / 1000).toFixed(1)} 秒`);

    if (parsed.warnings && parsed.warnings.length) {
      const kinds = {};
      for (const w of parsed.warnings) kinds[w.kind] = (kinds[w.kind] || 0) + 1;
      console.warn('[谱面] 部分记号被跳过：', kinds);
    }

    // 换曲绘（没有图片也没关系，Background 会自动退回占位背景）
    if (typeof Background !== 'undefined') {
      Background.load(src.jacket, src.jacketLocal).then((okImg) => {
        if (!okImg) {
          console.log('[背景] 未找到曲绘 ' + src.jacket + '，使用占位背景。' +
            '把图片放到该路径即可自动启用。');
        }
      });
    }

    // 缓存一份，供 startGame 在教程之后同步还原（避免开局空窗）
    chartCache = { index, notes: chartNotes.map((n) => ({ ...n })), info: parsed };

    chartLoading = false;
    return true;
  } catch (e) {
    console.error('[谱面] 加载失败：', e);
    chartInfo = null;
    chartNotes = [];
    chartLoading = false;
    warnRuntime('谱面加载失败：' + (e && e.message ? e.message : e) +
      '<br>请确认 assets/charts/ 下的 maidata.txt 存在。');
    return false;
  }
}

/** 音符的飞行时间（slide 用另一套） */
function noteTravel(n) {
  // 星星和 tap 用同样的飞行时长 —— 提前量一致，玩家好预判
  return noteTravelTime();
}

/**
 * 每个音符「提前多久上场」。
 *
 * tap / hold 要从画面外飞进来，用 noteTravelTime()（2000ms）；
 * 星星不走那段飞行（它直接停在起点），所以用 starAppearTime()（800ms）。
 *
 * 之前 updateNotes 一律按 noteTravel 生成，星星会提前 2000ms 就进了 notes 数组，
 * 而 drawSlideNote 那边又按 noteProgress（也是 2000ms）算 headP ——
 * 两套时间互相牵制，星星在屏幕上多挂了整整 2 秒，和下一颗叠在一起。
 */
function spawnLead(n) {
  return n.type === 'slide' ? starAppearTime() : noteTravel(n);
}

/** 音符当前进度：0 = 刚出现，1 = 到达判定圈 */
function noteProgress(n, now) {
  return (now - (n.hitTime - noteTravel(n))) / noteTravel(n);
}

/**
 * ============ 内屏触摸分区 ============
 *
 * 对齐 maimai DX 原版的蜂窝结构：两圈、每圈交错排列。
 *
 *   A 区：正中心（1 个）
 *   内圈：B1~B8 占 0°/45°/…/315°；E1~E8 整体偏 22.5° 插在空档里
 *   外圈：C1~C8 占 0°/45°/…/315°；D1~D8 整体偏 22.5° 插在空档里
 *
 * 这样 A/B/C/D/E 各自的 1~8 号都有唯一位置，不会像以前那样
 * 「每个字母只映射到一个角度」，导致所有 B 区音符叠在同一点。
 */
// 内屏半径 / 判定圈半径。
// 内屏几乎占满判定圈内部，取 0.72 和曲绘圆盘（≈0.79）接近。
const TOUCH_RADIUS_RATIO = 0.72;

// 各圈相对「内屏半径」的半径比例
const TOUCH_RING_B = 0.52;    // 内圈六边形蜂巢
const TOUCH_RING_MID = 0.86;  // 外圈：四角 + 四边

// 六边形外接圆半径（相对内屏半径）

/**
 * 取某个触摸格的屏幕坐标。
 *
 * 分区按原版布局：
 *   A1          中心 1 格
 *   B1~B8       内圈 8 格（六边形蜂巢）
 *   D1~D4       四角 4 格
 *   E1~E4       四边 4 格
 *   C1~C8       不在内屏画格子 —— 直接落在外面已有的 8 个按键上
 *
 * 注意：谱面里 D5~D8 / E5~E8 也会出现，但原版内屏只有四角四边共 8 格，
 * 所以 5~8 折回 1~4（D5→D1、D6→D2…）。
 *
 * @param {string} zone   'A'~'E'
 * @param {number} index  1~8
 */
function touchZonePosition(zone, index) {
  const R = judgeRadius * TOUCH_RADIUS_RATIO;
  const z = (zone || 'A').toUpperCase();

  if (z === 'A') {
    return { x: centerX, y: centerY, r: 0, ang: -PI / 2 };
  }

  // ---- C 区：贴内屏外缘的一圈 ----
  //
  // 之前把 C 直接放在 judgePointPosition（判定圈上），
  // 但判定圈半径 288 > 内屏半径 207，音符会跑到圆盘外面去。
  // 原版触摸音符是「内屏里有、外圈按键上没有」，所以 C 收进内屏，
  // 用内屏最外一圈（0.95R），仍在圆盘内。
  if (z === 'C') {
    const i = Math.max(1, Math.min(8, Math.round(index || 1)));
    const ang = (i - 1) * 45 * Math.PI / 180 - PI / 2 + ROTATION_OFFSET;
    const radius = R * 0.95;
    return {
      x: centerX + Math.cos(ang) * radius,
      y: centerY + Math.sin(ang) * radius,
      r: radius,
      ang,
    };
  }

  // B 区：内圈 8 格，1 在正上方，顺时针
  if (z === 'B') {
    const i = Math.max(1, Math.min(8, Math.round(index || 1)));
    const ang = (i - 1) * 45 * Math.PI / 180 - PI / 2 + ROTATION_OFFSET;
    const radius = TOUCH_RING_B * R;
    return {
      x: centerX + Math.cos(ang) * radius,
      y: centerY + Math.sin(ang) * radius,
      r: radius,
      ang,
    };
  }

  // D 区：四角（45/135/225/315°）
  // E 区：四边（0/90/180/270° = 上右下左）
  // 5~8 折回 1~4
  const four = ((Math.round(index || 1) - 1) % 4 + 4) % 4;
  const deg = (z === 'D') ? (45 + four * 90) : (four * 90);
  const ang = deg * Math.PI / 180 - PI / 2 + ROTATION_OFFSET;
  const radius = TOUCH_RING_MID * R;
  return {
    x: centerX + Math.cos(ang) * radius,
    y: centerY + Math.sin(ang) * radius,
    r: radius,
    ang,
  };
}

/** 兼容旧调用 */
function touchPosition(zoneAngle) {
  return polarPosition(zoneAngle, judgeRadius * TOUCH_RADIUS_RATIO);
}

/**
 * 画出内屏的触摸分区（A 中心 + B 内圈 8 + D 四角 + E 四边 = 17 格）。
 *
 * 用和判定范围线一样的淡白描边，让玩家提前看到下一颗触摸音符落在哪一格。
 * 有音符接近时，对应格子会转成青色。
 *
 * C 区不在这里画 —— 它直接用外圈那 8 个按键。
 *
 * @param {number} now 谱面时间；传 null 表示只画底纹
 */
// 六边形外接圆半径（相对内屏半径）
const TOUCH_HEX_RADIUS = 0.19;

/** 画正六边形（第一个顶点指向 ang 方向） */
function hexPath(cx, cy, r, ang) {
  beginShape();
  for (let k = 0; k < 6; k++) {
    const a = ang + k * PI / 3;
    vertex(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  endShape(CLOSE);
}

/**
 * 教程演示阶段的外部格子高亮。
 *
 * 教程讲解时 notes 是空的（演示音符不进真实谱面），
 * 格子底纹不知道有音符要来，就不会变黄。
 * 所以由 Tutorial.drawDemo 通过 window.__touchDemoHot 注入当前高亮格。
 *
 * 格式：{ key: "B3", progress: 0..1 } 或 null
 */
function getDemoTouchHot() {
  return window.__touchDemoHot || null;
}

function drawTouchZoneGrid(now) {
  const R = judgeRadius * TOUCH_RADIUS_RATIO;
  if (R < 20) return;

  // 正在接近的触摸音符 → 记录每格进度，用于高亮
  const hot = {};
  if (now !== null && now !== undefined && Array.isArray(notes)) {
    for (const n of notes) {
      if (n.type !== 'touch' || n.judged) continue;
      const p = noteProgress(n, now);
      if (p < -0.02 || p > 1.4) continue;
      const key = (n.zone || 'A').toUpperCase() + (n.zoneIndex || 1);
      if (hot[key] === undefined || p > hot[key]) hot[key] = p;
    }
  }

  // 教程演示注入的高亮（讲解阶段 notes 是空的，靠这个显示格子）
  const demoHot = getDemoTouchHot();
  if (demoHot && demoHot.key) {
    const pv = demoHot.progress === undefined ? 0.5 : demoHot.progress;
    if (hot[demoHot.key] === undefined || pv > hot[demoHot.key]) hot[demoHot.key] = pv;
  }

  const hexR = R * TOUCH_HEX_RADIUS;

  push();

  // ---- 内屏边界 ----
  noFill();
  stroke(255, 255, 255, 18);
  strokeWeight(1);
  circle(centerX, centerY, R * 2);

  // ---- 每格各自的形状（对齐官方内屏）----
  const drawCell = (key, pos, shape) => {
    const p = hot[key];
    const baseAlpha = 62;
    const hotAlpha = p === undefined ? 0 : 130 + 90 * Math.max(0, 1 - Math.abs(p - 1) * 3);
    const alpha = Math.max(baseAlpha, hotAlpha);

    noFill();
    // 底纹：平时淡白；有触摸音符接近时，这个格子转【黄色】高亮，
    // 和音符本体同色，一眼能看出「音符要落在这一格」。
    if (p === undefined) {
      stroke(255, 255, 255, alpha);
      strokeWeight(1.2);
    } else {
      const gc = color(TOUCH_COLOR);
      gc.setAlpha(alpha);
      stroke(gc);
      // 越接近判定时刻（p→1）格子线越粗，形成「收紧」的视觉提示
      const closeness = Math.max(0, 1 - Math.abs(p - 1) * 2.2);
      strokeWeight(2.4 + 2.2 * closeness);
    }

    const s2 = hexR * 0.94;

    if (shape === 'square') {
      // 方块必须能完整包住音符，否则音符会「露到格子外面」。
      //
      // 音符最大外沿 = 箭头跨度 + 箭长（含描边余量）
      // 方块半边长 = 该值 + 4px 内边距
      // 同时不超过「相邻格间距的一半 × 0.92」，避免和邻格粘在一起。
      // 音符最大外沿（含 2px 描边余量）
      const noteR = TOUCH_ARROW_SPREAD_MAX + TOUCH_ARROW_LEN_MAX + 2;
      // 方块半边长：包住音符 + 2px 内边距，但不超过格间距的一半（留 4px 缝）
      const gapHalf = 71 / 2 - 2;
      const half = Math.min(noteR + 2, gapHalf);

      push();
      translate(pos.x, pos.y);
      rotate(pos.ang + PI / 4);
      rect(-half, -half, half * 2, half * 2, 6);
      pop();
    } else if (shape === 'diamond') {
      push();
      translate(pos.x, pos.y);
      rotate(pos.ang);
      beginShape();
      vertex(0, -s2); vertex(s2, 0); vertex(0, s2); vertex(-s2, 0);
      endShape(CLOSE);
      pop();
    } else if (shape === 'circle') {
      circle(pos.x, pos.y, s2 * 1.6);
    } else {
      hexPath(pos.x, pos.y, s2, pos.ang);
    }
  };

  // ---- 总共 17 格：A1 + B1~B8 + D1~D4 + E1~E4 ----
  //
  // C 区【不画】—— 按你的要求，外圈直接用已有的 8 个按键。
  // 谱面里的 C1~C8 仍然存在，只是不占内屏格子（见 touchZonePosition）。
  // D/E 也只有 4 个真实位置，5~8 折回 1~4，所以这里只画 1~4，
  // 否则同一点会被画两遍，看起来像「有格子重叠」。

  drawCell('A1', touchZonePosition('A', 1), 'circle');

  for (let i = 1; i <= 8; i++) {
    drawCell('B' + i, touchZonePosition('B', i), 'hex');
  }

  for (let i = 1; i <= 4; i++) {
    drawCell('D' + i, touchZonePosition('D', i), 'square');
  }

  for (let i = 1; i <= 4; i++) {
    drawCell('E' + i, touchZonePosition('E', i), 'square');
  }

  pop();
}

/**
 * 音符当前在屏幕上的位置。
 *   tap/hold ：沿半径从圆心向外飞向判定点
 *   slide    ：沿判定圈弧线从 fromAngle 滑向 toAngle
 *   touch    ：内屏，位置固定，只在到点时闪现
 *
 * 关于「越过判定圈之后」：
 *   以前把进度 constrain 到 1，音符到达判定圈后就停在原地，
 *   一直等到 hitTime + GOOD 窗口（默认 400ms）才被判 MISS。
 *   视觉上就是「音符卡在判定线上不动」，很别扭。
 *   现在改成：到达判定圈后继续向外飞出并淡出，
 *   让玩家清楚看到「这个音符已经错过了」。
 */
const OVERSHOOT_MAX = 1.6;   // 最多飞到 1.6 倍判定半径

function notePosition(n, now) {
  const rawP = noteProgress(n, now);

  if (n.type === 'slide') {
    const from = n.fromAngle ?? n.angle;
    const to = n.toAngle ?? n.angle;
    const p = constrain(rawP, 0, 1);

    // 起点 / 终点（都在判定圈上）
    const a = polarPosition(from, judgeRadius);
    const b = polarPosition(to, judgeRadius);

    // ---- 两种走法 ----
    //   line：直线连接两点（simai 的 "-"，原版深海少女 6 级全是这种）
    //   arc ：沿判定圈弧线（折返 pq 那种）
    if ((n.curve || 'line') === 'line') {
      // 直线插值：两点之间直着走
      return {
        x: a.x + (b.x - a.x) * p,
        y: a.y + (b.y - a.y) * p,
        ang: Math.atan2(b.y - a.y, b.x - a.x),
      };
    }

    // 弧线：沿圆周走
    const idx = from + (to - from) * p;
    return polarPosition(idx, judgeRadius);
  }

  if (n.type === 'touch') {
    return touchZonePosition(n.zone, n.zoneIndex);
  }

  // tap / hold：允许越过判定圈继续外飞，但限幅避免飞太远
  const p = constrain(rawP, 0, OVERSHOOT_MAX);
  return polarPosition(n.angle, p * judgeRadius);
}

/**
 * 音符当前的不透明度倍率（1 = 不透明，0 = 全透明）。
 * 越过判定圈后逐渐淡出，配合「继续外飞」形成「已错过」的视觉反馈。
 */
function noteFadeAlpha(n, now) {
  if (n.type === 'slide' || n.type === 'touch') return 1;
  const p = noteProgress(n, now);
  if (p <= 1) return 1;
  // 从判定圈（p=1）到最远（p=OVERSHOOT_MAX）之间线性淡出到 0.15
  const t = constrain((p - 1) / (OVERSHOOT_MAX - 1), 0, 1);
  return 1 - t * 0.85;
}

function polarPosition(angleIndex, radius) {
  const ang = angleIndex * TWO_PI / 8 - PI / 2 + ROTATION_OFFSET;
  return { x: centerX + cos(ang) * radius, y: centerY + sin(ang) * radius, ang };
}

/**
 * 推进谱面：按谱面时间生成音符，按判定时间处理超时 miss。
 *
 * 两个时间各管一摊：
 *   now      决定音符什么时候飞出来（视觉，严格跟音乐）
 *   judgeNow 决定什么时候算错过去（判定，含判定偏移）
 * 否则把判定偏移调大时，音符还没飞到就被判 MISS 了。
 */
function updateNotes(now) {
  // 生成：飞行时间之外的音符先不上场
  while (spawnCursor < chartNotes.length &&
         chartNotes[spawnCursor].hitTime - spawnLead(chartNotes[spawnCursor]) <= now) {
    notes.push(chartNotes[spawnCursor]);
    spawnCursor++;
  }

  const judgeNow = judgeTimeMs();

  // 倒序便于 splice
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];

    if (n.type === 'hold') {
      if (n.holding) continue;                    // 正被按住，等 completeHold
      if (judgeNow > n.holdEndTime) {              // 尾部过完还没按 → miss
        applyMiss(n);
        continue;
      }
      if (!n.grayed && judgeNow > n.hitTime + HIT_WINDOW) {
        n.grayed = true;                          // 头部过窗没接住 → 变灰
      }
      continue;
    }

    // slide：单次判定。
    // 指尖指到就行，过了整个滑动时间（星星滑到终点后还能再拖一会儿）还没指到 → miss。
    if (n.type === 'slide') {
      const expireTime = (n.tailTime || n.hitTime) + SLIDE_GRACE_MS;
      if (!n.judged && judgeNow > expireTime) {
        applyMiss(n);
      }
      continue;
    }

    // 用统一的 HIT_WINDOW，和 findJudgeTarget 保持一致。
    // 否则会出现「玩家提前捏合刚打中，但音符过 GOOD 窗口就被判 miss」。
    if (!n.judged && judgeNow > n.hitTime + HIT_WINDOW) {
      applyMiss(n);
    }
  }
}

/**
 * 绘制音符。
 */
function drawNotes(now) {
  // 双压要先画「配对连线」，避免被后画的音符盖住
  drawDoubleLinks(now);

  for (const n of notes) {
    if (n.type === 'slide') { drawSlideNote(n, now); continue; }
    if (n.type === 'hold') { drawHoldNote(n, now); continue; }
    if (n.type === 'touch') { drawTouchNote(n, now); continue; }

    // tap：从圆心沿指定方向向外移动
    //   普通 = 红；双压 = 黄（提醒要同时按两下）；break = 金色加粗
    //   越过判定圈后继续外飞并淡出，表示「已经错过」
    const pos = notePosition(n, now);
    const fade = noteFadeAlpha(n, now);

    let col = TAP_COLOR;
    if (n.isDouble) col = HOLD_COLOR;
    else if (n.isBreak) col = HOLD_COLOR;

    push();
    noFill();
    const strokeCol = color(col);
    strokeCol.setAlpha(255 * fade);
    stroke(strokeCol);
    strokeWeight(n.isDouble ? 7 : 6);
    circle(pos.x, pos.y, n.isDouble ? 38 : 34);

    // 双压：外圈再套一层，视觉上更醒目
    if (n.isDouble) {
      const c2 = color(HOLD_COLOR);
      c2.setAlpha(120 * fade);
      stroke(c2);
      strokeWeight(2);
      circle(pos.x, pos.y, 50);
    }
    pop();
  }
}

/**
 * 双压配对连线：把同一时刻的两个音符用一条半透明黄线连起来。
 *
 * 这是最直接的「这是双压、要一起按」的视觉提示。
 * 只在两个音符都还在场上时画。
 */
function drawDoubleLinks(now) {
  const groups = {};
  for (const n of notes) {
    if (!n.isDouble || n.judged) continue;
    const g = n.doubleGroup;
    if (g === undefined) continue;
    (groups[g] = groups[g] || []).push(n);
  }

  push();
  strokeWeight(3);
  noFill();
  for (const g in groups) {
    const arr = groups[g];
    if (arr.length < 2) continue;

    const c = color(HOLD_COLOR);
    c.setAlpha(110);
    stroke(c);

    // 把组内音符两两相连（通常就是 2 个）
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = notePosition(arr[i], now);
        const b = notePosition(arr[j], now);
        line(a.x, a.y, b.x, b.y);
      }
    }
  }
  pop();
}
/**
 * 触摸音符（内屏）—— 仿 maimai DX 原版样式。
 *
 * 三重时间提示，都锚在同一个时刻（p = 1 = hitTime）：
 *   · 中心圆   ：固定大小，是「该点这里」的位置标记
 *   · 四个箭头 ：从外向内收，收到【尖端正好碰到中心圆】时 = p 1.0
 *   · 光波     ：从格子边缘往里收的一圈光环，收到【和外圈重合】时 = p 1.0
 *
 * 为什么要有光波：
 *   只靠箭头收缩的话，「碰到圆」和「判定时刻」差 11% 的飞行时间
 *   （箭尖距离从 21 收到 12，圆半径 13，p=0.889 就碰到了），
 *   玩家看到箭头贴上圆时其实还没到判定点，很难掐准。
 *   光波从格子外圈一路收到判定圈，跨度大、贴边的那一刻非常明确。
 *
 * 尺寸参考原版截图（1187x970）：中心圆直径约 22px，
 * 箭头组整体约 90px 宽。换算到本作判定圈 288px，基本 1:1。
 */
const TOUCH_CORE_R = 13;      // 中心圆半径
// 箭头跨度（离圆心的距离）。取值要保证「箭头 + 箭长」不超过格子外接半径，
// 否则 V 形箭头会戳到格子外面，看起来不像「在格子中间」。
//   格子外接半径 ≈ 207 * 0.19 * 0.94 ≈ 37px
//   跨度 21~13 + 箭长 9~6 = 最外 30~19px，正好在格子内
const TOUCH_ARROW_SPREAD_MAX = 21;
// 【关键】MIN 必须等于 TOUCH_CORE_R：这样 p=1 时箭尖正好碰在圆上。
// 之前是 12，比圆半径 13 还小，p=0.889 就「碰」到了 —— 视觉比判定早了 11%。
const TOUCH_ARROW_SPREAD_MIN = TOUCH_CORE_R;
const TOUCH_ARROW_LEN_MAX = 9;
const TOUCH_ARROW_LEN_MIN = 6;
const TOUCH_CORE_MAX = 46;    // 兼容旧判定逻辑（箭头初始跨度）
const TOUCH_CORE_MIN = 20;

// ---- 光波：从格子中心向外扩张，扩到【和格子外框完全重合】时 = 判定点 ----
// 这两个值是「相对格子大小的倍率」：
//   START 0.42 → 刚出现时是中心附近一个小轮廓（略大于中心圆，看得见）
//   END   1.00 → 正好和格子边线重合（这一帧就是 p = 1.0 = hitTime）
const TOUCH_WAVE_START = 0.42;
const TOUCH_WAVE_END = 1.0;

/**
 * 触摸格子的形状（和 drawTouchZoneGrid 里画的保持一致）。
 * 光波要按同样的形状扩张，才能在 p=1 时和格子边线严丝合缝地重合。
 */
function touchCellShape(zone) {
  const z = (zone || 'A').toUpperCase();
  if (z === 'A') return 'circle';
  if (z === 'B') return 'hex';
  return 'square';           // D / E 是方块
}

/** 在已平移到格子中心的坐标系里，按指定形状画一圈轮廓 */
function touchShapeOutline(shape, r, ang) {
  if (shape === 'square') {
    push();
    rotate(ang + PI / 4);
    rect(-r, -r, r * 2, r * 2, 6);
    pop();
  } else if (shape === 'circle') {
    circle(0, 0, r * 1.6);
  } else {
    hexPath(0, 0, r, ang);
  }
}

/**
 * 格子外框的「基准半径」，取值和 drawTouchZoneGrid 的 drawCell 完全同源：
 *   六边形 → 外接半径 s2
 *   圆形   → s2（轮廓画成直径 s2*1.6）
 *   方块   → 半边长度
 * 光波用同一个数扩张，p=1 时才能和格子边线精确重合。
 */
function touchCellOuterR(shape, hexR) {
  const s2 = hexR * 0.94;
  if (shape === 'square') {
    const noteR = TOUCH_ARROW_SPREAD_MAX + TOUCH_ARROW_LEN_MAX + 2;
    const gapHalf = TOUCH_CELL_GAP_PX / 2 - 2;
    return Math.min(noteR + 2, gapHalf);
  }
  return s2;
}

/** 相邻格间距（卡方块大小用） */
const TOUCH_CELL_GAP_PX = 71;

/** 画尖顶六边形（顶点在上下，宽 > 高） */

/**
 * 画一颗触摸音符的「图形部分」（光波 + 中心圆 + 四箭头 + 命中扩散）。
 *
 * 坐标系原点必须已经在格子中心（调用方自己 translate 好），
 * ang 是格子的朝向（六边形要用它对齐边线）。
 *
 * 为什么抽出来：
 *   教程演示里原来抄了一份几乎一样的绘制代码，改判定表现时两处要同步，
 *   很容易漏一边（光波就是这么漏掉的）。现在只有这一份实现，
 *   `drawTouchNote`（正式游玩）和 `drawDemo`（教程）都调它。
 *
 * @param {string} zone  'A'~'E'，决定格子形状（六边形 / 方块 / 圆）
 * @param {number} ang   格子朝向
 * @param {number} pc    进度 0~1（1 = 判定时刻）
 * @param {boolean} atHit 是否正处于命中瞬间（闪白）
 * @param {number} fade  整体透明度倍率
 * @param {number} pulse 0~1 的脉动量
 */
function drawTouchGlyph(zone, ang, pc, atHit, fade, pulse) {
  const shape = touchCellShape(zone);
  const hexR = TOUCH_HEX_RADIUS * judgeRadius * TOUCH_RADIUS_RATIO;
  const cellR = touchCellOuterR(shape, hexR);

  // ---------- ① 光波：由内向外扩张，撑满格子 = 判定点 ----------
  //
  // 光波用【和格子一样的形状】扩张：
  //   p=0 → 中心附近一个小轮廓
  //   p=1 → 正好撑满格子，和格子的边线严丝合缝地重合
  // 形状完全一致，重合时不会出现「圆套方」那种对不上的感觉。
  const waveR = cellR * lerp(TOUCH_WAVE_START, TOUCH_WAVE_END, pc);
  const glow = pc;

  noFill();
  // 柔光层
  const soft = atHit ? color(255, 255, 255) : color(255, 213, 74);
  soft.setAlpha((40 + 115 * glow) * fade);
  stroke(soft);
  strokeWeight(atHit ? 9 : 4 + 4 * glow);
  touchShapeOutline(shape, waveR, ang);

  // 细实线层：位置更精确，玩家瞄这条
  const crisp = atHit ? color(255, 255, 255) : color(255, 230, 130);
  crisp.setAlpha((140 + 115 * glow) * fade);
  stroke(crisp);
  strokeWeight(atHit ? 3 : 1.4 + 1.1 * glow);
  touchShapeOutline(shape, waveR, ang);

  // ---------- ② 中心圆 ----------
  const col = atHit ? color(255, 255, 255) : color(TOUCH_COLOR);
  col.setAlpha((atHit ? 255 : 225) * fade);
  noFill();
  stroke(col);
  strokeWeight(atHit ? 6 : 4.2);
  circle(0, 0, TOUCH_CORE_R * 2);

  if (atHit) {
    noStroke();
    fill(color(255, 255, 255, 120 + 80 * pulse));
    circle(0, 0, TOUCH_CORE_R * 1.3);
  }

  // ---------- ③ 四个箭头，尖端朝圆心 ----------
  // 尖端距离随进度收缩，p=1 时正好等于中心圆半径 → 尖端刚好碰在圆上
  const spread = lerp(TOUCH_ARROW_SPREAD_MAX, TOUCH_ARROW_SPREAD_MIN, pc);
  const arrowLen = lerp(TOUCH_ARROW_LEN_MAX, TOUCH_ARROW_LEN_MIN, pc);

  noFill();
  stroke(col);
  strokeWeight(atHit ? 5.4 : 3.8);
  for (let k = 0; k < 4; k++) {
    const a = k * PI / 2 - PI / 2;          // -90°, 0°, 90°, 180°
    const ux = Math.cos(a), uy = Math.sin(a);
    const nx = -uy, ny = ux;                 // 垂直方向

    const tipD = spread;
    const baseD = spread + arrowLen;
    const halfW = arrowLen * 0.42;

    line(ux * baseD, uy * baseD, ux * (tipD + halfW * 0.9), uy * (tipD + halfW * 0.9));

    beginShape();
    vertex(ux * tipD, uy * tipD);
    vertex(ux * (baseD - arrowLen * 0.35) + nx * halfW,
           uy * (baseD - arrowLen * 0.35) + ny * halfW);
    vertex(ux * (baseD - arrowLen * 0.35) - nx * halfW,
           uy * (baseD - arrowLen * 0.35) - ny * halfW);
    endShape(CLOSE);
  }

  // ---------- ④ 命中扩散 ----------
  if (atHit) {
    noFill();
    stroke(color(255, 255, 255, (130 + 110 * pulse) * fade));
    strokeWeight(3.4);
    circle(0, 0, (TOUCH_CORE_R + 26 + 14 * pulse) * 2);

    stroke(color(255, 213, 74, (70 + 60 * pulse) * fade));
    strokeWeight(2);
    circle(0, 0, (TOUCH_CORE_R + 40 + 18 * pulse) * 2);
  }
}

function drawTouchNote(n, now) {
  const pos = touchZonePosition(n.zone, n.zoneIndex);
  const p = noteProgress(n, now);

  if (p < 0) return;

  let fade = 1;
  if (p > 1) {
    fade = constrain(1 - (p - 1) / 0.35, 0, 1);
    if (fade <= 0) return;
  }

  const atHit = abs(p - 1) < 0.06;
  const pulse = 0.5 + 0.5 * sin(millis() / 90);
  const pc = constrain(p, 0, 1);

  push();
  translate(pos.x, pos.y);
  drawTouchGlyph(n.zone, pos.ang, pc, atHit, fade, pulse);
  pop();
}

/**
 * hold 音符：两端中空圆环 + 中间 75% 半透明连接条。
 * 胶囊像素长度由「时值 × 流速 × 判定圈半径」推出，不再写死像素。
 */
function drawHoldNote(n, now) {
  const travel = noteTravel(n);
  // 长条长度 = 持续时间对应的像素长度
  //
  // 但很多谱面的长按只有半拍（BPM 137 时约 219ms），
  // 换算成像素只有 30px 左右，比音符本身还小，几乎看不见。
  // 所以加一个最小视觉长度，保证「看起来像长按」。
  // 注意：这只影响【画多大】，不影响判定时长（holdEndTime 不变）。
  const rawLenPx = (n.holdDuration || 0) / travel * judgeRadius;
  const MIN_HOLD_PX = 52;
  const lengthPx = Math.max(rawLenPx, MIN_HOLD_PX);

  const p = noteProgress(n, now);

  // ---- 头部位置 ----
  // 按住时：头部【继续向外飞】，整条带子像流水一样往外走，
  //         尾部最后才越过判定线（now = holdEndTime 时 headR = (1+dur/travel)R，
  //         tailR 恰好 = judgeRadius）。这是 maimai 街机 HOLD 的标准表现。
  // 没按住：只允许冲出判定圈一点就停，并淡出，避免飞得满屏都是。
  let headR;
  let alphaMul = 1;
  if (n.holding) {
    headR = p * judgeRadius;
  } else {
    headR = min(p, 1.15) * judgeRadius;
    if (p > 1) alphaMul = constrain(1 - (p - 1) / 0.5, 0.15, 1);
  }

  const tailR = headR - lengthPx;
  const drawTailR = max(0, tailR);

  const head = polarPosition(n.angle, headR);
  const tail = polarPosition(n.angle, drawTailR);

  push();

  const baseColor = n.grayed ? HOLD_GRAY : HOLD_COLOR;
  const barCol = color(baseColor);
  barCol.setAlpha(191 * alphaMul);
  const ringCol = color(baseColor);
  ringCol.setAlpha(255 * alphaMul);

  // 长条本体。尾部超出圆盘时自然缩短（drawTailR 已截断到 0）
  strokeCap(ROUND);
  stroke(barCol);
  strokeWeight(24);
  line(tail.x, tail.y, head.x, head.y);

  noFill();
  stroke(ringCol);
  strokeWeight(6);
  circle(head.x, head.y, 34);
  if (drawTailR > 0) circle(tail.x, tail.y, 34);

  // ---- 按住中：持续光波 + 烟花火花线 ----
  //
  // ★ 特效锚定在【判定点】，不是长按头部。
  //
  // 之前用 head.x / head.y —— 那是长条头部的实时位置，
  // 按住的整段时间里它一直在往外圈滑，于是特效也跟着音符一起飞，
  // 看起来是「特效粘在音符上」。但玩家的手一直停在判定圈上，
  // 所以光波和火花应该固定在判定点，那才是「命中点」。
  //
  // 判定点 = 这个长按对应的外圈按键位置，判定期间固定不动。
  if (n.holding) {
    const judgePos = polarPosition(n.angle, judgeRadius);
    if (typeof HoldFX !== 'undefined') {
      HoldFX.emit(judgePos.x, judgePos.y, HOLD_COLOR_RGB);
    }

    // 判定点常驻的一圈高亮（不扩散，只是稳稳地亮着）
    const pulse = 0.5 + 0.5 * sin(millis() / 90);
    noFill();
    const steady = color(HOLD_COLOR);
    steady.setAlpha(70 + 70 * pulse);
    stroke(steady);
    strokeWeight(3.5);
    circle(judgePos.x, judgePos.y, 40 + 10 * pulse);
  }

  // ---- 视觉：按住时条身加一道内高光，看起来在「通电」 ----
  if (n.holding) {
    const glowCol = color(HOLD_COLOR);
    glowCol.setAlpha(120);
    stroke(glowCol);
    strokeWeight(7);
    line(tail.x, tail.y, head.x, head.y);
  }

  pop();
}

/**
 * 在「起点 → 终点」这一段取位置（slideP 0~1）。
 * 直线星星走弦，弧线星星沿判定圈。
 */
function notePositionAt(n, startPos, slideP) {
  const from = n.fromAngle ?? n.angle;
  const to = n.toAngle ?? n.angle;
  const p = constrain(slideP, 0, 1);
  const curve = n.curve || 'line';

  const endPos = polarPosition(to, judgeRadius);

  if (curve === 'line') {
    return {
      x: startPos.x + (endPos.x - startPos.x) * p,
      y: startPos.y + (endPos.y - startPos.y) * p,
      ang: Math.atan2(endPos.y - startPos.y, endPos.x - startPos.x),
    };
  }

  // 弧线：沿圆周
  const idx = from + (to - from) * p;
  return polarPosition(idx, judgeRadius);
}

const IDLE_STAR_SPIN = 0.012;   // 星星静止等待时的基础自转（弧度/帧）

/**
 * 星星旋转速度：跟随它的移动速度。
 *
 * 每个音符记住上一帧位置，算出位移，再换算成角速度。
 * 移动快（滑行）→ 转得快；停在起点等提示圈收缩时也有一个基础转速，
 * 不会变成一张死图。
 */
function updateStarSpin(n, posNow, now) {
  const dt = Math.max(1, now - (n._lastSpinT === undefined ? now - 16 : n._lastSpinT));
  n._lastSpinT = now;

  if (n._lastSpinPos) {
    const moved = Math.hypot(posNow.x - n._lastSpinPos.x, posNow.y - n._lastSpinPos.y);
    // 位移 → 角速度：每移动 1px 转 0.006 弧度，再按帧时长归一化到 16ms。
    // 停在起点等提示圈收缩时也给一个基础转速，否则星星看起来是张静态图。
    const target = Math.max(IDLE_STAR_SPIN, (moved / dt) * 16 * 0.006);
    // 平滑一下，避免抖动
    n._rotSpeed = (n._rotSpeed === undefined ? target : n._rotSpeed * 0.7 + target * 0.3);
  } else {
    n._rotSpeed = 0.02;
  }
  n._lastSpinPos = { x: posNow.x, y: posNow.y };

  if (n._rot === undefined) n._rot = (n.hitTime % 1000) / 1000 * TWO_PI;
  n._rot += n._rotSpeed;
  return n._rot;
}

/**
 * slide 音符绘制 —— 首判 / 尾判 两段都有明确的视觉标记。
 *
 * 画面元素：
 *   · 箭头轨道（整条路径）
 *   · 起点提示圈：和星星同时出现，一路收缩；收到和星星外沿重合时
 *     正好是 hitTime（该接住的时机），从那一刻起星星才出发
 *   · 终点圆环：尾判点，星星快到时高亮闪烁，提示「要到这里」
 *   · 星星本体：停在起点等提示圈收完，然后沿谱面轨迹滑向终点
 *   · 滑动中的拖尾：让「正在跟手」看得很清楚
 */
function drawSlideNote(n, now) {
  const from = n.fromAngle ?? n.angle;
  const to = n.toAngle ?? n.angle;
  const curve = n.curve || 'line';

  // ---- 箭头轨道（直线或弧线，跟随谱面运算符）----
  drawSlideArrows(from, to, { alpha: 1, weight: 6, count: 5, armLen: 16, curve });

  const startPos = polarPosition(from, judgeRadius);
  const endPos = polarPosition(to, judgeRadius);

  push();
  // ---- 两个进度 ----
  //   headP ：星星出现 → 压到判定点。提示圈在这段时间里从大收到和星星一样大。
  //   slideP：星星从起点滑到终点。从 hitTime（圈和星星外沿重合的那一刻）才开始走，
  //           走到 tailTime 正好抵达终点 —— 整段仍然严格跟着谱面/音乐的时间轴。
  // headP 用 starAppearTime() 而不是 noteProgress()：
  // noteProgress 按 2000ms 的飞行时间算，星星会在 headP 走完之前一直「挂」在场上，
  // 和它自己 800ms 的出现提前量对不上，结果就是屏幕上同时有两颗星星。
  const headP = constrain((now - (n.hitTime - starAppearTime())) / starAppearTime(), 0, 1);
  const slideSpan = Math.max(1, (n.tailTime || n.hitTime) - n.hitTime);
  const slideP = constrain((now - n.hitTime) / slideSpan, 0, 1);

  // ---------- 起点：黄色提示圈收缩 ----------
  //
  // 圈和星星同时出现。圈一路收缩，收到「和星星外沿一样大」时正好是 hitTime，
  // 也就是该接的时机；从这一帧起星星才开始滑。
  if (!n.headJudged && headP < 1) {
    const ringDia = lerp(SLIDE_RING_START_DIA, SLIDE_STAR_DIA, headP);

    // 越接近判定越亮、越粗
    noFill();
    stroke(color(255, 213, 74, 140 + 115 * headP));
    strokeWeight(2.5 + 2.5 * headP);
    circle(startPos.x, startPos.y, ringDia);

    // 快重合时再加一圈白闪，强调「就是现在」
    if (headP > 0.82) {
      const urg = constrain((headP - 0.82) / 0.18, 0, 1);
      stroke(color(255, 255, 255, 190 * urg));
      strokeWeight(2);
      circle(startPos.x, startPos.y, ringDia + 10 + 8 * urg);
    }
  } else {
    // 已经重合过（接住了，或者那一刻已经过去）：只留一圈和星星同大的痕，
    // 起点不再抢眼 —— 注意力应该跟着星星走。
    noFill();
    stroke(color(255, 213, 74, 55));
    strokeWeight(1.5);
    circle(startPos.x, startPos.y, SLIDE_STAR_DIA);
  }

  // ---------- 终点圆环（尾判点）----------
  if (!n.tailJudged) {
    // 被接住后终点要更醒目：这是玩家要拖过去的目标
    const nearEnd = slideP > 0.7 || n.grabbed;
    if (nearEnd) {
      // 快到了：金色闪烁
      const pulse = 0.5 + 0.5 * sin(millis() / 90);
      noFill();
      stroke(color(255, 213, 74, 170 + 85 * pulse));
      strokeWeight(3.5);
      circle(endPos.x, endPos.y, 44 + 12 * pulse);
    } else {
      // 还早：淡淡标出来
      noFill();
      stroke(color(255, 213, 74, 90));
      strokeWeight(2);
      circle(endPos.x, endPos.y, 44);
    }
  }

  // ---------- 星星本体 ----------
  // 星星【永远】画在谱面轨迹上，不跟手指走。
  //
  // 之前接住后会画到 grabX/grabY（手指位置），等于屏幕上多了一个
  // 跟着手动的星星，和谱面那个重影 —— 玩家看到两个星星很困惑。
  // 现在星星只做谱面展示，「跟着手」由粉色识别点表示。
  //
  // 圈还没收到重合（slideP = 0）时，星星就静静停在起点，
  // 于是「出现 → 等待 → 出发」都发生在同一颗星星上，不会和提示圈各动各的。
  const starPos = slideP <= 0 ? startPos : notePositionAt(n, startPos, slideP);

  // ---- 旋转速度跟随移动速度 ----
  // updateStarSpin 会算「这一帧移动了多远」再换算成角速度：
  // 等待时慢慢转，滑行时转得快。
  const rot = updateStarSpin(n, starPos, now);

  // ---------- 接住状态：只在星星本体上加一圈高亮 ----------
  if (n.grabbed) {
    const pulse = 0.5 + 0.5 * sin(millis() / 80);
    noFill();
    stroke(color(0, 212, 255, 150 + 70 * pulse));
    strokeWeight(3);
    circle(starPos.x, starPos.y, 58 + 8 * pulse);
  }

  // ---------- 拖尾：沿【实际轨迹】画，直线星星也正确 ----------
  if (!n.judged && slideP > 0.02) {
    const trailSegs = 6;
    for (let k = 1; k <= trailSegs; k++) {
      const tp = constrain(slideP - k * 0.045, 0, 1);
      const tpos = notePositionAt(n, startPos, tp);
      const a = 110 * (1 - k / (trailSegs + 1));
      noStroke();
      fill(color(255, 213, 74, a));
      circle(tpos.x, tpos.y, 20 - k * 2.2);
    }
  }

  drawStar(starPos.x, starPos.y, SLIDE_STAR_R, 11, { rot });

  pop();
}

/**
 * 画一个 maimai 风格的星星。
 *
 * 和原版的差异都补上了：
 *   · 五角星本体（圆角）
 *   · 中间镂空（不是实心，能看到判定圈）
 *   · 内圈高光，让它有立体感
 *   · 可选的旋转角度，滑动时会慢慢转
 *
 * @param {number} cx 中心 x
 * @param {number} cy 中心 y
 * @param {number} outerR 外接圆半径
 * @param {number} innerR 内接圆半径
 * @param {object} opts { rot: 旋转弧度, alpha: 透明度倍率, color: 覆盖颜色 }
 */
function drawStar(cx, cy, outerR, innerR, opts) {
  const o = opts || {};
  const rot = o.rot || 0;
  const alpha = o.alpha === undefined ? 1 : o.alpha;
  const colStr = o.color || STAR_COLOR;

  push();
  translate(cx, cy);
  rotate(rot);

  const base = color(colStr);
  base.setAlpha(255 * alpha);

  // ---- 外发光：让星星在深色背景上更亮 ----
  const glow = color(colStr);
  glow.setAlpha(70 * alpha);
  noStroke();
  fill(glow);
  beginShape();
  for (let i = 0; i < 10; i++) {
    const r = (i % 2 === 0 ? outerR : innerR) * 1.35;
    const a = i * PI / 5 - PI / 2;
    vertex(cos(a) * r, sin(a) * r);
  }
  endShape(CLOSE);

  // ---- 星形本体：描边 + 半透明填充 ----
  const fillCol = color(colStr);
  fillCol.setAlpha(90 * alpha);
  fill(fillCol);
  stroke(base);
  strokeWeight(6);
  strokeJoin(ROUND);
  strokeCap(ROUND);

  beginShape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = i * PI / 5 - PI / 2;
    vertex(cos(a) * r, sin(a) * r);
  }
  endShape(CLOSE);

  // ---- 中心小亮点（高光）----
  const hi = color(255, 255, 255);
  hi.setAlpha(200 * alpha);
  noStroke();
  fill(hi);
  circle(0, 0, outerR * 0.34);

  pop();
}

/**
 * 画 slide 的箭头轨道（判定圈上一串指向滑动方向的箭头）。
 *
 * 正式游玩和教程演示共用这一个函数，保证两处表现一致。
 *
 * @param {number} from 起始角度索引（0~7）
 * @param {number} to   结束角度索引
 * @param {object} opts { alpha, weight, count, armLen }
 */
function drawSlideArrows(from, to, opts) {
  const o = opts || {};
  const alpha = o.alpha === undefined ? 1 : o.alpha;
  const weight = o.weight === undefined ? 6 : o.weight;
  const count = o.count === undefined ? 5 : o.count;
  const armLen = o.armLen === undefined ? 16 : o.armLen;
  const curve = o.curve === undefined ? 'arc' : o.curve;   // 'line' | 'arc'

  const dir = Math.sign(to - from) || 1;

  // 起点 / 终点坐标（都在判定圈上）
  const a = polarPosition(from, judgeRadius);
  const b = polarPosition(to, judgeRadius);

  // 取路径上 t∈[0,1] 处的坐标
  const ptAt = (t) => {
    if (curve === 'line') {
      // 直线：两点之间直接插值
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
               ang: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    // 弧线：沿圆周走
    const i = from + (to - from) * t;
    const rad = i * TWO_PI / 8 - PI / 2 + ROTATION_OFFSET;
    return {
      x: centerX + Math.cos(rad) * judgeRadius,
      y: centerY + Math.sin(rad) * judgeRadius,
      ang: rad + (dir > 0 ? HALF_PI : -HALF_PI),   // 切线方向
    };
  };

  push();
  noFill();
  strokeCap(ROUND);
  strokeJoin(ROUND);

  // ---- 轨道底线：一串淡色线段，指示整条滑动路径 ----
  const segs = 32;
  for (let k = 0; k < segs; k++) {
    const t0 = k / segs;
    const t1 = (k + 1) / segs;
    const p0 = ptAt(t0);
    const p1 = ptAt(t1);

    const aa = (0.18 + 0.42 * t0) * alpha;
    const c = color(HOLD_COLOR);
    c.setAlpha(255 * aa);
    stroke(c);
    strokeWeight(weight * 0.45);
    line(p0.x, p0.y, p1.x, p1.y);
  }

  // ---- 箭头本体 ----
  //
  // 之前用 beginShape/vertex 画三角，但 push() 之后紧接着 noFill()，
  // p5 的 beginShape 会沿用当前 fill 状态 → 三角是空心的，只剩 1.6px 描边，
  // 屏幕上几乎看不见（实测金色像素只有 24 个）。
  // 现在改成 triangle() 直接画，每次显式 fill()，确保是实心。
  for (let k = 0; k < count; k++) {
    const t0 = (k + 0.5) / count;
    const q = ptAt(t0);
    const tangent = q.ang;
    const tx = Math.cos(tangent);
    const ty = Math.sin(tangent);
    const nx = -ty;
    const ny = tx;

    // 三角尺寸
    const L2 = armLen * 1.5;    // 箭长
    const W2 = armLen * 1.05;   // 半宽

    const tipX = q.x + tx * L2 * 0.5;
    const tipY = q.y + ty * L2 * 0.5;
    const baseX = q.x - tx * L2 * 0.5;
    const baseY = q.y - ty * L2 * 0.5;

    const aa = (0.80 + 0.20 * t0) * alpha;

    // 白描边打底（让箭头在亮背景上也清楚）
    stroke(255, 255, 255, 220 * aa);
    strokeWeight(3.2);
    fill(255, 255, 255, 220 * aa);
    triangle(tipX, tipY,
             baseX + nx * W2, baseY + ny * W2,
             baseX - nx * W2, baseY - ny * W2);

    // 金色实体（略小一圈，叠在白底上形成描边效果）
    noStroke();
    const fc = color(HOLD_COLOR);
    fc.setAlpha(255 * aa);
    fill(fc);
    triangle(tipX, tipY,
             baseX + nx * W2 * 0.72, baseY + ny * W2 * 0.72,
             baseX - nx * W2 * 0.72, baseY - ny * W2 * 0.72);
  }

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
//
// 音量结构（很重要）：
//   masterGain  ── 总音量
//        └─ sfxGain ── 音效总线（判定音、长按音都走这里）
//
// 以前音效小的原因不只是数值低，还因为它和音乐「抢」同一路输出，
// 而音乐是全音量。现在音效有独立增益，并且判定时会自动把音乐压低一点
// （ducking / 闪避），保证判定音听得见。

let audioCtx = null;
let masterGain = null;   // 总音量
let sfxGain = null;      // 音效总线

/** 懒创建 AudioContext：必须在用户手势之后调用，否则会被浏览器挂起 */
function ensureSounds() {
  if (audioCtx) {
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    // 暴露给首页复用（见 menu-fx.js 的 ensureAudio）
    window.__gameAudioCtx = audioCtx;
    return;
  }
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) { console.warn('[音效] 浏览器不支持 WebAudio，静音运行'); return; }
    audioCtx = new Ctx();

    // 建音量总线：master -> destination，sfx -> master
    masterGain = audioCtx.createGain();
    masterGain.gain.value = 1.0;
    masterGain.connect(audioCtx.destination);

    sfxGain = audioCtx.createGain();
    sfxGain.gain.value = settings.sfxVolume;
    sfxGain.connect(masterGain);

    // ★ 把 context 挂到 window 上，让首页（menu-fx.js）能复用同一个。
    //
    // 为什么重要：Chrome 对同一页面的 AudioContext 数量有限制，
    // 而且【后创建的那个常常被静默挂起】——
    // 表现就是「游戏内声音正常，首页完全没声音」。
    // 首页复用这一个，就不会再创建第二个。
    window.__gameAudioCtx = audioCtx;

    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    console.log('[音效] AudioContext 就绪，状态', audioCtx.state,
                '音效音量', settings.sfxVolume.toFixed(2));
  } catch (e) {
    console.warn('[音效] 创建 AudioContext 失败，静音运行', e);
    audioCtx = null;
  }
}

/** 把当前设置里的音量应用到各路增益 */
function applyVolumes() {
  if (sfxGain && audioCtx) {
    sfxGain.gain.setTargetAtTime(settings.sfxVolume, audioCtx.currentTime, 0.01);
  }
  if (song) {
    try { song.volume = settings.musicVolume; } catch (e) { /* 忽略 */ }
  }
}

// ---------------------------------------------------------------------------
// 开场鼓点（count-in）
// ---------------------------------------------------------------------------
// 开局前打 4 拍，节奏和歌曲 BPM 一致，第 4 拍同时开始播放音乐。
// 这样玩家能提前进入节拍，不会「歌一响就手忙脚乱」。
//
// 实现方式：用 setTimeout 排 4 个鼓点，间隔 = 60/BPM 秒。
// 第 4 拍（最后一拍）响的同时调 startSongPlayback() 开始播歌。
let countInTimers = [];

/** 清掉还没触发的开场鼓点（重开一局/中途退出时用） */
function cancelCountIn() {
  for (const t of countInTimers) clearTimeout(t);
  countInTimers = [];
}

/**
 * 播开场鼓点。
 * @param {number} bpm     歌曲 BPM
 * @param {function} onLast 第 4 拍触发时调用（用来开始播歌）
 */
function playCountIn(bpm, onLast) {
  cancelCountIn();

  const beatMs = 60000 / Math.max(30, bpm || BPM_FALLBACK);

  for (let i = 0; i < 4; i++) {
    const isLast = (i === 3);
    const delay = i * beatMs;

    const timer = setTimeout(() => {
      // 第 4 拍重音，前 3 拍用较轻的音
      playCountInBeat(isLast, i);
      if (isLast && typeof onLast === 'function') onLast();
    }, delay);

    countInTimers.push(timer);
  }
}

/**
 * 单拍鼓点音。
 *
 * 之前太轻（440Hz 三角波 + 220Hz 正弦，音量 0.26/0.14），
 * 没有「点击感」，和音乐里的底鼓混在一起就听不出来了。
 * 现在改成节拍器式的处理：
 *   前三拍 —— 短促的高频「嗒」（1200Hz，8ms 起音，急衰减）+ 低频底鼓垫一下
 *   第四拍 —— 明显更亮更高（1600Hz）+ 更重的底鼓，明确的「开始」
 *
 * 关键：所有音都很短（<0.1s），靠瞬态让耳朵抓住，而不是靠音量。
 */
function playCountInBeat(isLast, index) {
  if (typeof blip !== 'function') return;

  if (isLast) {
    // 第 4 拍：高音「咚」+ 沉重底鼓
    blip(1600, 0.16, 0.50, 'sine', { slideTo: 1800 });
    blip(880, 0.10, 0.30, 'square');
    blip(100, 0.22, 0.55, 'sine', { slideTo: 55 });
  } else {
    // 前 3 拍：清晰的「嗒」，瞬态强、尾巴短
    blip(1200, 0.06, 0.42, 'square', { attack: 0.001 });
    blip(120, 0.10, 0.38, 'sine', { slideTo: 70 });
  }
}

/**
 * 判定瞬间压低音乐，让音效更清楚（持续 120ms 后恢复）。
 * 这是音游常见的「闪避」处理，比单纯提高音效音量更自然。
 */
let duckTimer = 0;
function duckMusic() {
  if (!song) return;
  const target = settings.musicVolume;
  const ducked = target * 0.55;
  try {
    song.volume = ducked;
  } catch (e) { return; }
  if (duckTimer) clearTimeout(duckTimer);
  duckTimer = setTimeout(() => {
    try { song.volume = target; } catch (e) { /* 忽略 */ }
    duckTimer = 0;
  }, 120);
}

/**
 * 播放一个带包络的音。
 * @param {number} freq 起始频率 Hz
 * @param {number} dur  时长 秒
 * @param {number} vol  音量 0~1（相对 sfxGain 的局部音量）
 * @param {string} type 波形 sine / triangle / square / sawtooth
 * @param {object} opts 可选：{ slideTo, attack, sfx }
 */
function blip(freq, dur, vol, type, opts) {
  if (!audioCtx) return;
  try {
    const o = opts || {};
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t);

    // 可选滑音：判定音往上挑一下，听着更「爽」
    if (o.slideTo) {
      osc.frequency.exponentialRampToValueAtTime(o.slideTo, t + Math.min(dur, 0.08));
    }

    const attack = o.attack !== undefined ? o.attack : 0.001;

    // 起音 + 指数衰减
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(vol, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    // 走音效总线，受「音效音量」控制
    const bus = (o.sfx === false) ? masterGain : sfxGain;
    if (bus) {
      osc.connect(gain).connect(bus);
    } else {
      osc.connect(gain).connect(audioCtx.destination);
    }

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

/** 长按期间的持续「嗒」声 */
function playHoldTick() {
  blip(TICK_BASE_FREQ + random(-TICK_VARIATION, TICK_VARIATION), 0.05, 0.10, 'triangle');
}

/**
 * 判定音效。
 *
 * 音量整体比之前提高一倍多（原来 0.14~0.18 太轻，被音乐盖住听不见）。
 * 同时叠一层短促的「咔」声（噪声感），让判定有点击感，而不只是一个音调。
 */
function playJudgeSound(type) {
  duckMusic();  // 判定瞬间压低音乐，保证听得见

  switch (type) {
    case 'perfect':
      // 只保留主音（上滑双音）。
      //
      // 之前还叠了 2093Hz 和 3136Hz 两个 3~6ms 的极短高频，
      // 听起来就是「判定后有个短促的哒」——尤其 3136Hz 几乎是个咔哒声。
      // 玩家反馈这个音很干扰，去掉，只留干净的主音。
      blip(1046, 0.12, 0.42, 'sine', { slideTo: 1568 });
      break;
    case 'great':
      blip(880, 0.11, 0.36, 'sine', { slideTo: 1046 });
      break;
    case 'good':
      blip(587, 0.11, 0.32, 'sine');
      break;
    case 'miss':
      // 下滑音，听起来像「掉了」
      blip(320, 0.24, 0.38, 'sawtooth', { slideTo: 110 });
      break;
    default:
      blip(660, 0.10, 0.32, 'sine');
  }
}

/** 连击里程碑音效（每 50 连响一下） */
function playComboSound(comboCount) {
  if (comboCount % 50 !== 0) return;
  blip(1318, 0.09, 0.28, 'sine');
  setTimeout(() => blip(1760, 0.11, 0.28, 'sine'), 60);
}

/** 长按开始 / 结束的提示音 */
function playHoldStartSound() {
  blip(880, 0.06, 0.24, 'triangle', { slideTo: 1100 });
}

function playHoldDoneSound() {
  blip(1100, 0.09, 0.30, 'sine', { slideTo: 1400 });
}

/** 测试用：手工生成一个指定类型的音符（随机方向），按 t/h/s/x 触发 */
function spawnOne(type) {
  const now = chartTimeMs();
  const hitTime = now + noteTravelTime();

  if (type === 'slide') {
    const from = floor(random(8));
    const to = (from + 1) % 8;
    notes.push({
      type: 'slide',
      fromAngle: from,
      toAngle: to,
      angle: to,
      targetAngle: to,
      direction: 1,
      hitTime,
      judged: false,
    });
    return;
  }

  if (type === 'touch') {
    const zone = random(['A', 'B', 'C', 'D', 'E']);
    notes.push({
      type: 'touch',
      zone,
      zoneIndex: floor(random(1, 9)),
      angle: floor(random(8)),
      targetAngle: 0,
      isHold: false,
      hitTime,
      judged: false,
    });
    return;
  }

  const angle = floor(random(8));
  const n = { type, angle, targetAngle: angle, hitTime, judged: false };
  if (type === 'hold') {
    n.holdDuration = beatMs(); // 默认一拍的时长
    n.holdEndTime = hitTime + n.holdDuration;
    n.holding = false;
    n.grayed = false;
    n.holdGrade = null;
  }
  notes.push(n);
}

function keyPressed() {
  // 校准测试中：空格打拍
  if (calibrating) {
    if (key === ' ' || keyCode === 32) { tapCalibration(0); return false; }
    return;   // 校准中：吃掉所有按键，不要触发游戏内逻辑
  }

  if (!gameStarted) return;

  if (key >= '1' && key <= '8') {
    const angleIndex = int(key) - 1;
    hitJudge(angleIndex);
  }

  if (key === 't' || key === 'T') spawnOne('tap');
  if (key === 'h' || key === 'H') spawnOne('hold');
  if (key === 's' || key === 'S') spawnOne('slide');
  if (key === 'x' || key === 'X') spawnOne('touch');
  if (key === 'd' || key === 'D') showDebug = !showDebug;
}
/**
 * 手部实时标识。
 *
 * 目的：让玩家随时知道自己被识别到哪里、当前是什么手势状态。
 * 这个标识【游戏中】和【延迟校准中】都要画 —— 校准器里玩家需要确认
 * 捏合动作有没有被正确识别，没有标识就完全是在盲打。
 *
 * 画面元素（由内到外）：
 *   ① 腕点：实心青圆（识别到手的确认）
 *   ② 光环：脉动圈，捏合时变金色并放大
 *   ③ 指尖小点：拇指/食指/中指，让玩家知道指尖被识别到哪
 *   ④ 状态文字：手指名称 + 捏合状态 + 捏合比
 */
function drawHandIndicators(opts) {
  const o = opts || {};
  if (!hands.length) return;

  push();
  textAlign(CENTER, CENTER);

  for (const hand of hands) {
    const w = hand.points[0];
    if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.y)) continue;

    const pinching = isHandPinchingDirect(hand);
    const ratio = pinchRatio(hand);

    // 手指状态（提前算，供腕点配色用）
    const pointingNow = (() => {
      if (hand.gesture === 'Pointing_Up') return true;
      const p8 = hand.points[8], p12 = hand.points[12], p4 = hand.points[4], p0 = hand.points[0];
      if (!p8 || !p12 || !p4 || !p0) return false;
      const d8 = dist(p8.x, p8.y, p0.x, p0.y);
      const d12 = dist(p12.x, p12.y, p0.x, p0.y);
      const d4 = dist(p4.x, p4.y, p0.x, p0.y);
      return d8 > d12 * 1.15 && d8 > d4 * 1.15;
    })();

    // 腕点配色：捏合金 / 手指粉 / 其它青
    const wristColor = pinching
      ? color(255, 213, 74, 190)
      : (pointingNow ? color(255, 130, 200, 200) : color(0, 212, 255, 150));

    // ---------- ① 腕点光环 ----------
    const pulse = 0.5 + 0.5 * sin(millis() / 220);
    const ringR = pinching ? 34 + 6 * pulse : 26 + 4 * pulse;
    noFill();
    stroke(pinching ? color(255, 213, 74, 190)
           : (pointingNow ? color(255, 130, 200, 170) : color(0, 212, 255, 130)));
    strokeWeight(pinching ? 3 : 2);
    circle(w.x, w.y, ringR);

    // ---------- ② 腕点实心 ----------
    noStroke();
    fill(255, 255, 255, 60);
    circle(w.x, w.y, 44);
    fill(wristColor);
    circle(w.x, w.y, 26);

    // 十字准心：让「判定点到底在哪」一目了然
    stroke(pinching ? color(255, 255, 255, 220) : color(255, 255, 255, 170));
    strokeWeight(1.5);
    line(w.x - 14, w.y, w.x + 14, w.y);
    line(w.x, w.y - 14, w.x, w.y + 14);

    // 判定范围：一圈虚线感的淡环，表示「在这个范围内就算对准」
    noFill();
    stroke(pinching ? color(255, 213, 74, 70) : color(0, 212, 255, 55));
    strokeWeight(1);
    circle(w.x, w.y, triggerRadius() * 2);
    // ---------- ③ 指尖：只在拖动星星时显示 ----------
    //
    // ================= 手指状态（常态显示）=================
    //
    // 关键改动：状态不再依赖星星出现，而是每帧实时反映这只手当前在做什么。
    //   · 张开   —— 平常状态
    //   · 捏合   —— 正在捏（用于 tap / hold）
    //   · 捏得浅 —— 捏了但比例不够（提示玩家再捏紧一点）
    //   · 滑动   —— 正在拖星星
    //   · 可接星 —— 星星起点就在腕点范围内，伸过去就能接
    //
    // 这样玩家任何时候都能看到「系统到底认没认出我的手」，不用等星星出现。

    // ---- 星星相关状态 ----
    const slideHover = (() => {
      if (typeof notes === 'undefined' || !Array.isArray(notes)) return null;
      const wpt = hand.points[0];
      if (!wpt || !Number.isFinite(wpt.x) || !Number.isFinite(wpt.y)) return null;

      const grabR = judgeRadius * SLIDE_FINGER_RATIO * 1.8;

      for (const n of notes) {
        if (n.type !== 'slide' || n.judged) continue;

        // ① 已接住
        if (n.grabbed && n.grabX !== undefined) {
          if (dist(wpt.x, wpt.y, n.grabX, n.grabY) < 130) {
            return { state: 'grabbed', note: n };
          }
          continue;
        }

        // ② 未接住：腕点在起点附近
        const from = n.fromAngle ?? n.angle;
        const startPos = polarPosition(from, judgeRadius);
        if (dist(wpt.x, wpt.y, startPos.x, startPos.y) < grabR) {
          return { state: 'ready', note: n };
        }
      }
      return null;
    })();

    // ---------- ④ 状态文字 ----------
    const labelY = w.y + 44;

    // 拿到这只手的实时捏合比（用平滑值，和判定一致；没有平滑值就用原始值）
    const smoothRatio = pinchSmooth[hand.id];
    const curRatio = (smoothRatio === undefined) ? ratio : smoothRatio;

    // 判定用状态（和 checkHandHits 完全一致）。
    //
    // 校准时游戏循环没跑，checkHandHits 不会填 fistState ——
    // 这时回退到「现算」的 isHandPinchingDirect，否则校准器里
    // 明明捏住了却一直显示「张开」，玩家没法确认识别是否生效。
    const isFistNow = (fistState[hand.id] === undefined)
      ? pinching
      : !!fistState[hand.id];

    let stateText;
    let stateColor;

    // ---- 是否在「用手指」----
    // 判据二选一：
    //   ① 模型分类为 Pointing_Up（食指朝上）
    //   ② 食指明显比其他两指更靠前（伸出去的样子）
    // 这种情况用粉色标出来，让玩家确认「星星期里认的是我的手指」。
    const isPointing = (() => {
      if (hand.gesture === 'Pointing_Up') return true;
      const p8 = hand.points[8], p12 = hand.points[12], p4 = hand.points[4], p0 = hand.points[0];
      if (!p8 || !p12 || !p4 || !p0) return false;
      const d8 = dist(p8.x, p8.y, p0.x, p0.y);
      const d12 = dist(p12.x, p12.y, p0.x, p0.y);
      const d4 = dist(p4.x, p4.y, p0.x, p0.y);
      // 食指比中指和拇指都长 15% 以上 → 判定为「伸出食指」
      return d8 > d12 * 1.15 && d8 > d4 * 1.15;
    })();

    // ---- 只保留三种状态：张开 / 捏合 / 手指 ----
    //
    // 不再区分「捏得浅」「快捏到」「可接星」「滑动中」这些细分档 ——
    // 玩家反馈太复杂，看不出重点。三种状态一目了然：
    //   手指（粉）→ 伸出食指，可以接星星
    //   捏合（金）→ 达到判定标准
    //   张开（青）→ 其它
    if (isPointing) {
      stateText = '手指';
      stateColor = color(255, 130, 200);
    } else if (isFistNow) {
      stateText = '捏合';
      stateColor = color(255, 213, 74);
    } else {
      stateText = '张开';
      stateColor = color(0, 212, 255);
    }

    // 星星相关提示（不占状态位，作为附加信息）
    const slideHint = (slideHover && slideHover.state === 'grabbed') ? ' 拖星'
                    : (slideHover && slideHover.state === 'ready') ? ' 可接'
                    : '';
    // 文字：状态 + 比例 + （可选）星星提示
    const baseText = (curRatio === null || curRatio === undefined)
      ? stateText
      : stateText + ' ' + curRatio.toFixed(2);
    const label = baseText + slideHint;
    const tw = Math.max(88, label.length * 11 + 24);
    noStroke();
    fill(10, 12, 22, 180);
    rectMode(CENTER);
    rect(w.x, labelY, tw, 26, 13);
    rectMode(CORNER);

    fill(stateColor);
    textSize(14);
    textStyle(BOLD);
    text(label, w.x, labelY);
    textStyle(NORMAL);
  }

  pop();
}

/**
 * 直接判断手是否捏合（不依赖 pinchSmooth 缓存）。
 *
 * 为什么需要这个：
 *   isPinching() 读的是 pinchSmooth 缓存，那份缓存在 checkHandHits 里维护。
 *   但延迟校准阶段游戏循环没跑，缓存是空的，isPinching 永远 false。
 *   所以校准器和标识都要用这个「现算」版本。
 */
function isHandPinchingDirect(hand) {
  const r = pinchRatio(hand);
  return r !== null && r !== undefined && r < PINCH_RATIO;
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
 * 取「手的判定锚点」。
 *
 * 【捏合类音符 → 腕点(0)】
 *   tap / hold / touch 都用腕点判定。
 *   原因：屏幕上画给玩家看的那个大圆圈就是腕点，
 *   玩家瞄着它捏，判定就必须也在它身上，否则会判到隔壁格。
 *   （曾经改成指尖，结果命中率极差，已回退。）
 *
 * 【星星 → 指尖】
 *   星星走的是「手指指过去」的路线，不需要这个函数，
 *   直接用 hand.points[4/8/12]，见 checkSlideSwipes。
 *
 * 所以这里统一返回腕点；指尖数据由 stars 那条链路自己取。
 */
function judgeAnchor(hand) {
  const w = hand.points[0];
  if (w && Number.isFinite(w.x) && Number.isFinite(w.y)) return w;
  return null;
}

/**
 * 计算捏合比：拇指尖(4)↔食指尖(8) 距离 ÷ 手腕(0)↔中指指尖(12) 距离。
 * 手不可用（太小/不可见）时返回 null。
 */
/**
 * 清空所有手势运行时状态。
 *
 * 开局 / 重开都要清：否则上一局残留的 fistState = true 会让
 * 「捏合」一直被当成「已经在捏」，isFist && !wasFist 永远不成立，
 * 表现为重开之后怎么捏都打不中。
 */
function resetGestureState() {
  pinchSmooth = {};
  fistState = {};
  fistFrames = {};
  holdTracker = {};
  handOpenBaseline = {};
  handTrack = {};
  graspReserved = new Set();
}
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

  // 每帧重置「已判音符」，保证双压时两只手各拿一个
  graspReserved = new Set();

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

    // ---- 这只手的「张开基线」----
    // 用来判断「现在相对自己有没有真的捏下去」。
    //
    // 做法：记录见过的最大 ratio，但初始值给一个「典型的张开值」0.72，
    // 否则第一次见这只手时 baseline == 当前值，收拢比恒为 1.0，
    // 双压宽容永远不生效（实测过）。
    const HANDS_OPEN_TYPICAL = 0.72;
    const base = handOpenBaseline[hand.id];
    handOpenBaseline[hand.id] = (base === undefined)
      ? Math.max(HANDS_OPEN_TYPICAL, smoothed)
      : Math.max(base * 0.998, smoothed);

    // 常规捏合：绝对阈值
    const isFist = smoothed < PINCH_RATIO;

    // 双压宽容：既要压在双压判定点上，又要「相对张开基线收拢了 25% 以上」。
    // 这样「手只是放在圈上、没捏」不会判成点击。
    const nearDouble = isNearDoubleNote(hand);
    const baseline = handOpenBaseline[hand.id];
    const closedEnough = baseline > 0.15 && (smoothed / baseline) < 0.75;
    const looseFist = nearDouble && smoothed < PINCH_RATIO_DOUBLE && closedEnough;

    const fistNow = isFist || looseFist;

    // 防抖
    let f = fistFrames[hand.id];
    if (!f || f.fist !== fistNow) {
      f = { fist: fistNow, count: 1 };
    } else {
      f.count = Math.min(f.count + 1, FIST_DEBOUNCE);
    }
    fistFrames[hand.id] = f;

    if (f.count >= FIST_DEBOUNCE) {
      const wasFist = !!fistState[hand.id];
      if (fistNow && !wasFist) {
        graspStart(hand, now);
      }
      fistState[hand.id] = fistNow;
    }

    // 长按中：接近完全张开才算松开
    if (holdTracker[hand.id] && smoothed > RELEASE_RATIO) {
      breakHold(hand.id);
    }
  }

  // slide 挥动判定（优先于捏合，且不需要捏合）
  checkSlideSwipes(now);
  // 触摸判定：手掌划过内屏点（也不需要捏合）
  checkTouchHits(now);
  // 长按可以被任何手接替（换手/手短暂丢失时不至于直接断）
  reassignHolds();

  // 清理已离开画面的手
  for (const id in fistState) {
    if (!activeIds.has(id)) { delete fistState[id]; delete fistFrames[id]; delete pinchSmooth[id]; delete handOpenBaseline[id]; }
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
 * slide 判定：手腕在判定圈附近、且角速度方向与滑动方向一致、且速度够快时，判定为划过。
 * 这是「跟着箭头挥手臂」的核心——不要求捏合。
 *//**
 * 星星（slide）判定 —— 手指指到就触发。
 *
 * 为什么改成这样：
 *   之前用「手腕位置 + 挥动角速度 + 首判/尾判时间窗」判断，
 *   条件太多、互相干扰，实际玩起来经常该判不判、不该判乱判。
 *
 * 现在的规则很简单：
 *   1. 取手的【指尖】位置（食指 / 中指 / 拇指，哪个离星星近用哪个）
 *   2. 星星在屏幕上飞，指尖指到它的判定半径内就算命中
 *   3. 时间窗放宽到整个星星的存在期间（不用卡 points）
 *   4. 一次滑动只算一次判定
 *
 * 这样做的好处：
 *   · 和玩家的直觉一致 —— 「我指到了它就该亮」
 *   · 不依赖挥动速度，慢慢指过去也行
 *   · 不会因为手势识别抖动导致角速度算错
 *
 * 严格度靠「判定等级」体现：指得越准（越靠星星中心）等级越高。
 */
/**
 * 星星（slide）判定 —— 接住 → 跟随 → 到终点。
 *
 * 参考原版 maimai 的表现：
 *   ① 星星沿箭头轨道自己滑
 *   ② 手指【指到】它就「接住」（不是立刻消失！）
 *   ③ 接住后，星星跟着手指走
 *   ④ 手指带它滑到终点 → 完成判定
 *   ⑤ 中途手指离开 → 星星回到自主滑行（还有机会再接）
 *
 * 之前的 bug：指到就 immediate 判定 + 移除音符，
 * 玩家感觉「一碰就没了」，完全没有「滑」的过程。
 *
 * 现在只有「滑到终点」才真正结算，中间可以反复接住/松手。
 */
/**
 * 星星判定 —— 手指按住起点、跟着拖到终点。
 *
 * 关键修正（之前的 bug）：
 *   旧代码把「指尖到起点的距离」算出来当 minD，
 *   却在「松手判定」里拿它和 hitR*2 比。
 *   结果手指一离开起点 minD 就变大 → 立刻被判定为松手 →
 *   星星再也接不上，t=0.25 就丢了（日志实测）。
 *
 *   现在分两个距离：
 *     distToStart  指尖到起点   → 只用于「接住」
 *     distToStar   指尖到星星   → 只用于「松手」
 *   而且星星会跟着指尖走，distToStar 始终≈0，不会被误判。
 *
 * 判定流程：
 *   1. 指尖进起点范围 → 接住（记首判等级）
 *   2. 接住后星星跟指尖
 *   3. 指尖拖到终点范围 → 完成（记尾判等级）
 *   4. 指尖离星星过远 → 松手（可以再抓回来）
 */
/**
 * 星星判定 —— 用【腕点】识别，和 tap/hold 保持一致。
 *
 * 为什么不看指尖：
 *   屏幕上画给玩家看的最大那个圆圈就是腕点，
 *   玩家自然瞄着它伸过去。如果判定看指尖（在腕点前方几十像素），
 *   实际落点会偏一大截，经常判到隔壁判定点。
 *
 * 判定流程：
 *   1. 腕点进起点范围 → 接住（记首判等级）
 *   2. 接住后星星跟腕点
 *   3. 腕点拖到终点范围 → 完成（记尾判等级）
 */
function checkSlideSwipes(judgeNow) {
  const posNow = chartTimeMs();

  for (const hand of hands) {
    // 腕点
    const w = hand.points[0];
    if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.y)) continue;

    for (const n of notes) {
      if (n.type !== 'slide' || n.judged) continue;

      const from = n.fromAngle ?? n.angle;
      const to = n.toAngle ?? n.angle;
      const startPos = polarPosition(from, judgeRadius);
      const endPos = polarPosition(to, judgeRadius);

      const hitR = judgeRadius * SLIDE_FINGER_RATIO;
      const endHitR = judgeRadius * SLIDE_END_RATIO;

      // ---- 判定用点：腕点 + 任意指尖 ----
      //
      // 为什么不能只认指尖：
      //   屏幕上那个粉色/最大的识别圈是【腕点】，
      //   玩家自然瞄着它去够终点。但指尖离腕点有 120~160px，
      //   腕点压到终点时，指尖还在判定半径外 —— 于是尾判永远判不到。
      //
      //   实测：腕点在终点、指尖距离 > 100px 时，尾判失败。
      //   所以腕点必须参与判定，和指尖「任一够近」即可。
      const probes = [w];
      for (const idx of [4, 8, 12]) {
        const tp = hand.points[idx];
        if (tp && Number.isFinite(tp.x) && Number.isFinite(tp.y)) probes.push(tp);
      }
      const nearestTo = (px, py) => {
        let best = probes[0], bd = Infinity;
        for (const pr of probes) {
          const dd = dist(pr.x, pr.y, px, py);
          if (dd < bd) { bd = dd; best = pr; }
        }
        return { pt: best, d: bd };
      };

      const sInfo = nearestTo(startPos.x, startPos.y);
      const eInfo = nearestTo(endPos.x, endPos.y);
      const dStart = sInfo.d;
      const dEnd = eInfo.d;

      // ---- ① 未接住：判断能不能接住 ----
      if (!n.grabbed) {
        const appearT = n.hitTime - starAppearTime();
        const endT = (n.tailTime || n.hitTime) + SLIDE_GRACE_MS;
        if (posNow < appearT || posNow > endT) continue;

        // 腕点在起点附近，或已经在终点附近，都算接住
        const canGrab = dStart < hitR * 1.8 || dEnd < endHitR;
        if (!canGrab) continue;

        // 首判等级（只在第一次接住时记）
        if (!n.headJudged) {
          const diff = abs(judgeNow - n.hitTime);
          let grade;
          if (diff <= JUDGE_WINDOWS.perfect) grade = 'perfect';
          else if (diff <= JUDGE_WINDOWS.great) grade = 'great';
          else grade = 'good';
          n.headJudged = true;
          n.slideGrade = grade;
          playHoldStartSound();
          // 特效要画在【星星起点判定点】上，不是玩家手指上。
          // 之前用的是 sInfo.pt（离星星最近的那个指尖/腕点），
          // 手一偏特效就跑到旁边去了，看起来"打中了但光效不在这里"。
          if (typeof HitFX !== 'undefined') {
            HitFX.spawn(startPos.x, startPos.y, grade);
          }
        }

        n.grabbed = true;
        n.grabHandId = hand.id;
        n.grabX = sInfo.pt.x;
        n.grabY = sInfo.pt.y;
        continue;
      }

      // ---- ② 已接住：星星跟最近的判定点（指尖或腕点）----
      const followInfo = nearestTo(startPos.x, startPos.y);
      n.grabX = followInfo.pt.x;
      n.grabY = followInfo.pt.y;

      // ---- ③ 到终点 ----
      if (dEnd < endHitR) {
        const diff = abs(judgeNow - n.tailTime);
        let g2;
        if (diff <= JUDGE_WINDOWS.perfect) g2 = 'perfect';
        else if (diff <= JUDGE_WINDOWS.great) g2 = 'great';
        else g2 = 'good';

        n.grabbed = false;
        n.tailJudged = true;
        n.judged = true;

        applyJudge(n, g2, posNow, { atAngle: to, atRadius: judgeRadius });
        break;
      }
    }
  }

  // 手消失了 → 断开抓取
  const alive = new Set(hands.map((h) => h.id));
  for (const n of notes) {
    if (n.type !== 'slide' || !n.grabbed || n.judged) continue;
    if (n.grabHandId !== undefined && !alive.has(n.grabHandId)) {
      n.grabbed = false;
      n.grabHandId = undefined;
    }
  }
}

/**
 * 星星「提前多久出现」—— 这是星星重叠的根源，必须按需计算。
 *
 * 之前直接复用 noteTravelTime()（2000ms），那是 tap/hold 从画面外
 * 飞到判定圈的时长。但星星【不需要飞】—— 它一开始就停在起点上，
 * 在 hitTime 之前 slideP 恒为 0，画面上就是一颗静静不动的星星。
 *
 * 结果：每颗星星白占屏幕 2 秒，而谱面里相邻星星只隔 1752ms，
 * 必然重叠 —— 屏幕上同时挂着两颗星星，分不清该滑哪颗。
 *
 * 现在换成「够用就好」：
 *   出现 → 提示圈收缩到和星星重合（正好是 hitTime）
 * 只需要一个能让玩家看清「这里要来一颗」的提前量。
 * 800ms 大约 1.8 拍（137BPM），眼睛能捕捉到，又远小于星星间隔。
 *
 * 再乘上流速系数：调快流速时整体节奏变快，提前量同步缩短才协调。
 */
function starAppearTime() {
  return SLIDE_APPEAR_MS * travelBaseBySpeed(settings.speed);
}

/**
 * 触摸判定（内屏）：手掌划过触摸点即判定，不要求捏合。
 *
 * 为什么这么做：
 *   一首 lv6.5 的谱面有 24 个触摸音符，如果每个都要捏合，
 *   手在内外圈之间来回跑根本来不及，而且会和外面的 tap 抢捏合事件。
 *   所以触摸只看「手有没有盖住那个内屏点」——手掌划过就行。
 *
 * 判定条件（比外面宽松，防误触靠下面的去重保证）：
 *   1. 手在触摸点附近（半径比较小，因为触摸点是内屏）
 *   2. 在时间窗内
 *   3. 同一个触摸音符只判一次
 */

function checkTouchHits(judgeNow) {
  if (!hands.length) return;

  for (const n of notes) {
    if (n.type !== 'touch' || n.judged) continue;

    const diff = abs(judgeNow - n.hitTime);
    if (diff > JUDGE_WINDOWS.good) continue;

    const pos = touchZonePosition(n.zone, n.zoneIndex);
    // 命中半径：和「箭头收缩程度」挂钩。
    // 箭头还散开时（p 小）说明离判定时刻远，范围小；
    // 箭头收到贴着中心圆时（p→1），范围最大。
    const pNow = noteProgress(n, chartTimeMs());
    const arrowSpread = lerp(40, 22, constrain(pNow, 0, 1));
    const shrinkRatio = constrain((40 - arrowSpread) / (40 - 22), 0, 1);
    // 内屏格间距有限，命中半径不能超过格子的一半，否则会串到隔壁格
    const cellSpacing = TOUCH_RING_MID * judgeRadius * TOUCH_RADIUS_RATIO * 0.52;
    const maxHitR = Math.min(TOUCH_CORE_R * 3.4, cellSpacing);
    const hitRadius = Math.min(maxHitR, TOUCH_CORE_R * (1.6 + 1.6 * shrinkRatio));

    // 任意一只手盖住触摸点就算（用腕点）
    // 也允许吸附：手在内屏外时，按「离得最近的触摸格」来算
    let hitHand = null;
    for (const hand of hands) {
      const w = hand.points[0];
      if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.y)) continue;
      if (dist(w.x, w.y, pos.x, pos.y) <= hitRadius) { hitHand = hand; break; }
      // 吸附：手在格子附近（但没盖住）也算
      if (dist(w.x, w.y, pos.x, pos.y) <= hitRadius * SNAP_RADIUS) { hitHand = hand; break; }
    }

    if (!hitHand) continue;

    let grade;
    if (diff <= JUDGE_WINDOWS.perfect) grade = 'perfect';
    else if (diff <= JUDGE_WINDOWS.great) grade = 'great';
    else grade = 'good';

    n.touching = true;
    applyJudge(n, grade, chartTimeMs());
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

    // 找另一只停在判定点的捏合手（用腕点，和 tap/hold 判定一致）
    const pos = judgePointPosition(note.targetAngle);
    const alt = hands.find((h) => {
      if (h.id === id || !isPinching(h)) return false;
      const hw = h.points[0];
      return hw && dist(hw.x, hw.y, pos.x, pos.y) < triggerRadius();
    });

    if (alt) {
      delete holdTracker[id];
      holdTracker[alt.id] = note;
    }
  }
}

/**
 * 刚捏合：找手附近「当前时刻可视化位置最近」的音符。
 *
 * 参数 now 是【判定时间】（含判定偏移）。
 * 但找音符位置、画特效用的是【谱面时间】，两者差一个 judgeOffset，
 * 所以这里用 judgeToChart() 换算，避免特效画在错误位置。
 */
function graspStart(hand, judgeNow) {
  // tap / hold 用腕点判定（玩家瞄的就是那个大圆圈）
  const w = hand.points[0];
  if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.y)) return;

  // 手势吸附：手飘到判定点外面时，视作在最近判定点上
  const snapped = snapToNearestJudgePoint(w);
  const judgePos = snapped.pos;

  // 本帧已经被其它手判掉的音符，这只手不要重复判
  const target = findJudgeTarget(judgePos, judgeNow, graspReserved);

  if (!target) {
    // 没有可判定的音符：找最近判定点画个空判波纹
    let idx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < 8; i++) {
      const pos = judgePointPosition(i);
      const d = dist(w.x, w.y, pos.x, pos.y);
      if (d < bestDist) { bestDist = d; idx = i; }
    }
    if (idx !== -1 && bestDist < triggerRadius() * SNAP_RADIUS) {
      // 空判特效也画在判定点上（和吸附一致）
      const pos = judgePointPosition(idx);
      spawnEmptyEffect(pos.x, pos.y);
    }
    return;
  }

  // 记下「这个音符被这一帧的某只手拿走了」
  if (graspReserved) graspReserved.add(target.note);

  if (target.note.type === 'hold') {
    startHold(target.note, target.grade, hand.id);
  } else {
    applyJudge(target.note, target.grade, chartTimeMs());
  }
}

// 本帧已被判定的音符集合（每帧开头清空）
let graspReserved = null;

/**
 * 找离手最近、且处于判定窗口内、且未被判定的 tap / hold 音符。
 *
 * 只处理 tap 和 hold：slide 交给挥动识别、touch 交给手掌覆盖识别，
 * 三者互不抢占，避免「想点红色音符结果把星星判掉」。
 * 返回 { note, grade } 或 null。
 */
/**
 * 判断这只手是不是正压在某个「双压」音符的判定点上。
 *
 * 双压要两只手同时捏，但第二只手经常捏不到位（0.55~0.60），
 * 按常规 0.4 阈值会判不出来。所以压在双压音符上时放宽阈值。
 */
function isNearDoubleNote(hand) {
  const w = hand.points[0];
  if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.y)) return false;
  if (!Array.isArray(notes)) return false;

  const now = judgeTimeMs();
  for (const n of notes) {
    if (n.judged || n.holding) continue;
    if (!n.isDouble) continue;
    if (n.type !== 'tap' && n.type !== 'hold') continue;
    if (abs(now - n.hitTime) > HIT_WINDOW) continue;
    const jp = judgePointPosition(n.targetAngle);
    if (dist(w.x, w.y, jp.x, jp.y) < triggerRadius()) return true;
  }
  return false;
}

/**
 * 手势吸附：把手的位置换算成「有效的判定位置」。
 *
 * 背景：玩家手势难免飞到判定点外面（手抬太高、判定点太靠边），
 * 这时严格按距离算就判不到，体验很差。
 *
 * 规则：
 *   1. 手在某个判定点的触发范围内 → 原样返回，不吸附
 *   2. 手在内屏范围（圆盘内）→ 找最近的判定点，如果在「吸附半径」内就返回该判定点
 *   3. 手在圆盘外 → 同样找最近的判定点吸附
 *
 * 这样屏幕上看到的「判定反馈」永远落在判定点上，
 * 玩家也不会因为手飘出去就丢音符。
 *
 * @param {{x:number,y:number}} pos 原始手势位置
 * @returns {{pos:{x:number,y:number}, snapped:boolean, angleIndex:number}}
 */
const SNAP_RADIUS = 1.85;   // 吸附半径 = 触发半径 × 这个倍数

function snapToNearestJudgePoint(pos) {
  const tr = triggerRadius();

  // 先看是不是已经足够近，不用吸附
  let bestIdx = -1;
  let bestD = Infinity;
  for (let i = 0; i < 8; i++) {
    const jp = judgePointPosition(i);
    const d = dist(pos.x, pos.y, jp.x, jp.y);
    if (d < bestD) { bestD = d; bestIdx = i; }
  }

  if (bestIdx === -1) return { pos, snapped: false, angleIndex: -1 };

  // 触发范围内 → 不吸附
  if (bestD < tr) return { pos, snapped: false, angleIndex: bestIdx };

  // 超出触发范围但在吸附半径内 → 吸附到判定点
  if (bestD < tr * SNAP_RADIUS) {
    const jp = judgePointPosition(bestIdx);
    return { pos: { x: jp.x, y: jp.y }, snapped: true, angleIndex: bestIdx };
  }

  // 太远，不吸附
  return { pos, snapped: false, angleIndex: -1 };
}

function findJudgeTarget(handPos, now, exclude) {
  let best = null;
  let bestDist = Infinity;
  const skip = exclude || null;

  for (const n of notes) {
    if (n.judged || n.holding) continue;
    // 已被同一次双压的另一只手预定 → 跳过，避免两只手抢同一个音符
    if (skip && skip.has(n)) continue;
    if (n.type !== 'tap' && n.type !== 'hold') continue;

    const jp = judgePointPosition(n.targetAngle);
    const d = dist(handPos.x, handPos.y, jp.x, jp.y);
    if (d >= triggerRadius()) continue;

    if (abs(now - n.hitTime) > HIT_WINDOW) continue;

    if (d < bestDist) {
      bestDist = d;
      best = n;
    }
  }

  if (!best) return null;

  const diff = abs(now - best.hitTime);
  let grade;
  if (diff <= JUDGE_WINDOWS.perfect) grade = 'perfect';
  else if (diff <= JUDGE_WINDOWS.great) grade = 'great';
  else grade = 'good';

  return { note: best, grade };
}

/** 键盘输入用：按角度找目标直接判定 */
function hitJudge(angleIndex) {
  const judgeNow = judgeTimeMs();
  const pos = judgePointPosition(angleIndex);
  const t = findJudgeTarget(pos, judgeNow);
  if (!t) return;
  applyJudge(t.note, t.grade, chartTimeMs());
}

/**
 * 应用判定结果：计数、计分、连击、音效、特效、移除。
 */
/**
 * 结算一次判定。
 *
 * @param {object} note 音符
 * @param {string} type perfect / great / good / miss
 * @param {number} now  用于算特效位置的谱面时间
 * @param {object} opts 可选：
 *    keepNote  true = 不移除音符（slide 首判后音符还要继续滑）
 *    atAngle   特效画在哪个角度（slide 尾判时要画在终点）
 *    atRadius  特效画在哪个半径（默认判定圈）
 *    finalized true = 这是整颗音符的最后一次判定
 */
function applyJudge(note, type, now, opts) {
  const o = opts || {};

  judgeCounts[type]++;
  updateJudgeHud();
  playJudgeSound(type);

  // 教程模式：通知教程模块统计本课进度
  if (isTutorialMode() && typeof Tutorial !== 'undefined') {
    Tutorial.onNoteJudged(type);
  }

  score += SCORE_TABLE[type];
  combo++;
  maxCombo = max(maxCombo, combo);
  updateScore();
  updateCombo();
  playComboSound(combo);

  // ---- 特效位置：一律画在【判定点】上 ----
  //
  // 不用 notePosition。原因：
  //   tap / hold 飞到判定圈后还会继续外飞并淡出，
  //   如果特效跟着音符位置画，命中瞬间它就出现在圈外，
  //   看起来「打中了但特效在很远的地方」。
  //
  // 判定点 = 这个音符对应的外圈按键位置，固定不动。
  let pos;
  if (o.atX !== undefined && o.atY !== undefined) {
    pos = { x: o.atX, y: o.atY };
  } else if (note.type === 'touch') {
    // 触摸音符在外圈没有角度概念（targetAngle 恒为 0），
    // 按角度算会全部堆在顶点 —— 这就是之前「特效跑到右上角」的原因。
    pos = touchZonePosition(note.zone, note.zoneIndex);
  } else if (o.atAngle !== undefined) {
    pos = polarPosition(o.atAngle, o.atRadius === undefined ? judgeRadius : o.atRadius);
  } else {
    const ang = note.targetAngle !== undefined ? note.targetAngle : note.angle;
    pos = polarPosition(ang === undefined ? 0 : ang, judgeRadius);
  }

  if (typeof HitFX !== 'undefined') {
    HitFX.spawn(pos.x, pos.y, type);
  } else {
    spawnHitEffect(pos.x, pos.y, JUDGE_COLORS[type]);
  }

  // ---- 是否移除音符 ----
  // slide 首判后音符还要继续滑到终点，所以不能移除
  if (o.keepNote) return;

  note.judged = true;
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

  // 教程模式：MISS 也计入「已判定」，否则这一课永远结束不了
  if (isTutorialMode() && typeof Tutorial !== 'undefined') {
    Tutorial.onNoteJudged('miss');
  }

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
  playHoldStartSound();
}

/**
 * 长按完成：持续捏合到 holdEndTime，按初始等级结算。
 */
function completeHold(handId) {
  const note = holdTracker[handId];
  if (!note) return;
  delete holdTracker[handId];
  playHoldDoneSound();
  // 特效画在【判定点】上，不跟着音符走。
  // 音符飞到判定圈后会继续外飞，如果还按 notePosition 画，
  // 命中特效就会飘到圈外面去。
  applyJudge(note, note.holdGrade || 'good', chartTimeMs(), {
    atAngle: note.targetAngle,
    atRadius: judgeRadius,
  });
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
  // 判定变了，完成度也跟着变
  updateAchieveHud();
}

/** 更新右上角完成度显示 */
function updateAchieveHud() {
  const num = document.getElementById('achieve-num');
  const fill = document.getElementById('achieve-fill');
  const a = achievement();

  if (num) num.textContent = (a * 100).toFixed(2);
  if (fill) {
    // 进度条按 0~101% 映射，100% 时基本铺满
    fill.style.width = Math.min(100, (a / ACHIEVE_MAX) * 100).toFixed(1) + '%';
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
  const ach = achievement() * 100;

  // 记录最高分（按谱面存，选曲页会显示）
  recordBest(chartCache ? chartCache.index : settings.chartIndex, score, ach);

  const body = document.getElementById('result-body');
  if (body) {
    // 达成率评级（参考 maimai 的习惯，S 以上给个颜色暗示）
    let rank = 'D';
    if (ach >= 100) rank = 'SSS';
    else if (ach >= 97) rank = 'SS';
    else if (ach >= 95) rank = 'S';
    else if (ach >= 90) rank = 'A';
    else if (ach >= 80) rank = 'B';
    else if (ach >= 70) rank = 'C';

    body.innerHTML = `
      <p class="result-achieve">${ach.toFixed(4)}<span class="result-unit">%</span>
        <span class="result-rank">${rank}</span></p>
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

/**
 * 开始互动教程。
 *
 * 和 startGame() 的区别：
 *   · 不播放音乐（教程只有鼓点）
 *   · 谱面由教程模块提供，时间源用系统时钟
 *   · 不检查歌曲结束
 * 其余（音符系统、判定、手势）完全复用，保证教程练的手感和实战一致。
 */
/**
 * 切换教程模式的界面元素。
 *   教程：隐藏完成度框（和暂停按钮会重叠，而且教程不算达成率）
 *   正式：恢复显示
 */
function setTutorialChrome(on) {
  const box = document.getElementById('achieve-box');
  if (box) box.style.display = on ? 'none' : '';
  const pauseBtn = document.getElementById('btn-pause');
  if (pauseBtn) pauseBtn.style.display = on ? 'none' : '';
}

/**
 * 进入互动教程。
 * @param {number} fromIndex 从第几课开始（0 起）。课程目录点某一课时传进来。
 */
function startTutorial(fromIndex) {
  if (typeof Tutorial === 'undefined') {
    console.warn('[教程] 模块未加载');
    return;
  }

  // 自己负责切屏，这样无论从按钮还是代码调用都能正确进入
  hide('menu');
  hide('tutorial');
  hide('result');
  show('game');

  setTutorialChrome(true);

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
  if (typeof HitFX !== 'undefined') HitFX.clear();
  if (typeof HoldFX !== 'undefined') HoldFX.clear();
  if (typeof Background !== 'undefined' && Background.clearRevealFx) Background.clearRevealFx();
  notes = [];

  updateScore();
  updateJudgeHud();
  updateCombo();

  // 摄像头 + 手势（教程同样需要手势）
  if (!video && !cameraPending) warmupCamera();
  if (!recognizer && !recognizerLoading) loadGestureRecognizer();

  resetGestureState();

  ensureSounds();

  // 停掉可能正在播的音乐
  stopSong();
  songStarted = false;

  // 交给教程模块（它会设置 chartNotes / tutorialStartWall / HUD）
  Tutorial.start(fromIndex);

  console.log('[教程] 互动教程已启动');
}

function startGame() {
  // 正式游玩：恢复完成度框和暂停按钮（教程里隐藏过）
  setTutorialChrome(false);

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
  if (typeof HitFX !== 'undefined') HitFX.clear();
  if (typeof HoldFX !== 'undefined') HoldFX.clear();
  if (typeof Background !== 'undefined' && Background.clearRevealFx) Background.clearRevealFx();

  updateScore();
  updateJudgeHud();   // 内部会连带刷新完成度显示
  updateCombo();

  // 完成度归零：背景重新变回全黑白
  if (typeof Background !== 'undefined') {
    Background.setProgress(0);
    Background.invalidate();
  }
  updateAchieveHud();

  // 谱面：
  //   正常情况下，页面启动时已经异步载入好了（见 bootstrapChart），
  //   这里直接用，保证时间轴稳定。
  //   但如果刚玩过教程，教程会把 chartNotes 换成课程音符、退出时清空，
  //   这时必须把正式谱面还原回来，否则开局一个音符都不会出。
  if (chartNeedsReload || !chartNotes.length) {
    chartNeedsReload = false;
    // 先尝试从缓存同步还原（最快，不打断开局）
    const restored = restoreChartFromCache();
    if (!restored) {
      // 缓存没有（比如换过谱面），就异步补载，开局先空跑
      console.warn('[谱面] 需要重新载入，正在补载…');
      loadChart(settings.chartIndex).then((ok) => {
        if (ok) {
          spawnCursor = 0;
          notes = [];
          console.log('[谱面] 补载完成：' + chartNotes.length + ' 个音符');
        }
      });
    }
  }

  spawnCursor = 0;
  notes = [];

  // 摄像头与手势模型：【不在开局时初始化】。
  // 浏览器弹权限框是会阻塞主线程的，正好卡在音乐开始那一刻，
  // 会导致开局几拍全部错位。改到页面加载时就预热（见 warmupCamera）。
  // 这里只做兜底：万一预热还没完成，也不阻塞开局。
  if (!video && !cameraPending) warmupCamera();
  if (!recognizer && !recognizerLoading) loadGestureRecognizer();

  // 手势状态重置
  //
  // 关键：重开时必须把【所有】手势状态清干净，否则会「无法判定」：
  //   若上次结算时某只手仍 fistState=true（捏合中），
  //   重开后 checkHandHits 里 wasFist 仍为 true，
  //   「isFist && !wasFist」永不成立 → graspStart 永不触发 → 判不了。
  resetGestureState();

  // 音效在这里懒加载：用户点击属于合法手势，AudioContext 才能正常创建
  ensureSounds();

  // 播放歌曲。
  //
  // 关于起始位置：
  //   谱面第 0 拍对应歌曲第 chartOffsetMs 毫秒（通常 40 秒左右，是前奏长度）。
  //   如果从 0 开始播，开局要干等 40 秒才见到音符，体验很差。
  //   所以直接从「谱面开始前 LEAD_IN_MS」处切入，让第一个音符在 3 秒后出现。
  //
  // 关于 seek 的时机：
  //   必须在 play() 之后再设 currentTime，否则部分浏览器会把它重置为 0。
  //   所以先 play()，再 seek，再开始计时。
  const startAtMs = Math.max(0, chartOffsetMs - LEAD_IN_MS);

  // ---- 真正开始播放（第 4 个鼓点响时调用）----
  const beginPlayback = () => {
    // 注意：计时基准必须在「这一刻」才建立，
    // 否则鼓点那 4 拍会被算进歌曲时间里，音符全部提前。
    audioStartWall = millis() - startAtMs;
    clockMode = 'audio';
    seekTargetMs = startAtMs;
    seekDoneAt = 0;

    if (songReady()) {
      try { song.volume = settings.musicVolume; } catch (e) { /* 忽略 */ }

      const p = song.play();
      const doSeek = () => {
        try { song.currentTime = startAtMs / 1000; } catch (e) { /* 忽略 */ }
        seekDoneAt = millis();
      };
      if (p && typeof p.then === 'function') {
        p.then(doSeek, (e) => {
          console.warn('[音乐] 播放被拒绝，改用系统时钟', e);
          clockMode = 'wall';
          audioStartWall = millis() - startAtMs;
        });
      } else {
        doSeek();
      }
      songStarted = true;
    } else {
      clockMode = 'wall';
      songStarted = true;
      console.warn('[音乐] 歌曲未加载，使用系统时钟兜底');
    }
  };

  // ---- 开场 4 拍鼓点 ----
  // 鼓点期间音乐还没开始，所以时间轴暂时冻结在 0：
  // 用一个「等待中」标志让 rawTimeMs() 返回 0，避免音符提前跑。
  countInPending = true;
  audioStartWall = millis();     // 临时值，真正开始时会被 beginPlayback 覆盖

  playCountIn(chartBpm(), () => {
    countInPending = false;
    beginPlayback();
  });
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
  // 鼓点还没打完就暂停 → 取消，避免音乐在暂停状态下突然开始
  if (countInPending) {
    cancelCountIn();
    countInPending = false;
  }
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

  // 恢复策略：
  //   先尝试把音乐 seek 回暂停位置。但 seek 在部分环境（含无头浏览器）不生效，
  //   所以紧接着用「实际探测」的方式确认：如果 200ms 后音乐位置明显落后于
  //   pausedRawTime，就切到系统时钟兜底，保证时间轴不回退。
  if (song && songStarted && clockMode === 'audio') {
    const target = pausedRawTime;
    try {
      song.currentTime = target / 1000;
      const p = song.play();

      // 记录兜底基准：即使音频不跟随，系统时钟也能维持正确时间
      audioStartWall = millis() - target;

      const verify = () => {
        if (!gameStarted || paused) return;
        const actual = songCurrentTime() * 1000;
        // 落后超过 800ms 说明 seek 没生效
        if (actual < target - 800) {
          console.warn('[音乐] seek 未生效（实际 ' + Math.round(actual) +
            'ms，期望 ' + Math.round(target) + 'ms），改用系统时钟');
          clockMode = 'wall';
          audioStartWall = millis() - target;
        }
      };
      setTimeout(verify, 250);

      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          clockMode = 'wall';
          audioStartWall = millis() - target;
        });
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

function bindSettingsUI() {
  const speedSlider = document.getElementById('speed-slider');
  const speedValue = document.getElementById('speed-value');
  const judgeSlider = document.getElementById('judge-offset-slider');
  const judgeValue = document.getElementById('judge-offset-value');

  // ---- 流速 ----
  if (speedSlider) {
    speedSlider.value = settings.speed;
    if (speedValue) speedValue.textContent = settings.speed.toFixed(1);
    speedSlider.addEventListener('input', () => {
      // 流速只影响「飞入时长」，hitTime 是绝对谱面时间，所以中途改也安全
      settings.speed = Number(speedSlider.value);
      if (speedValue) speedValue.textContent = settings.speed.toFixed(1);
      saveSettings();
    });
  }

  // ---- 判定偏移 ----
  if (judgeSlider) {
    judgeSlider.value = settings.judgeOffset;
    if (judgeValue) judgeValue.textContent = settings.judgeOffset + ' ms';
    judgeSlider.addEventListener('input', () => {
      settings.judgeOffset = Number(judgeSlider.value);
      if (judgeValue) judgeValue.textContent = settings.judgeOffset + ' ms';
      saveSettings();
    });
  }

  // ---- 背景亮度 ----
  const dimSlider = document.getElementById('bg-dim-slider');
  const dimValue = document.getElementById('bg-dim-value');
  if (dimSlider) {
    dimSlider.value = Math.round(settings.bgDim * 100);
    if (dimValue) dimValue.textContent = Math.round(settings.bgDim * 100) + '%';
    dimSlider.addEventListener('input', () => {
      settings.bgDim = Number(dimSlider.value) / 100;
      if (dimValue) dimValue.textContent = dimSlider.value + '%';
      if (typeof Background !== 'undefined') Background.setDim(settings.bgDim);
      saveSettings();
    });
  }

  // ---- 音乐音量 ----
  const musicSlider = document.getElementById('music-volume-slider');
  const musicValue = document.getElementById('music-volume-value');
  if (musicSlider) {
    musicSlider.value = Math.round(settings.musicVolume * 100);
    if (musicValue) musicValue.textContent = Math.round(settings.musicVolume * 100) + '%';
    musicSlider.addEventListener('input', () => {
      settings.musicVolume = Number(musicSlider.value) / 100;
      if (musicValue) musicValue.textContent = musicSlider.value + '%';
      applyVolumes();
      saveSettings();
    });
  }

  // ---- 音效音量 ----
  const sfxSlider = document.getElementById('sfx-volume-slider');
  const sfxValue = document.getElementById('sfx-volume-value');
  if (sfxSlider) {
    sfxSlider.value = Math.round(settings.sfxVolume * 100);
    if (sfxValue) sfxValue.textContent = Math.round(settings.sfxVolume * 100) + '%';
    sfxSlider.addEventListener('input', () => {
      settings.sfxVolume = Number(sfxSlider.value) / 100;
      if (sfxValue) sfxValue.textContent = sfxSlider.value + '%';
      ensureSounds();     // 可能还没创建，先确保存在
      applyVolumes();
      // 首页那个五线谱的氛围音也用同一个旋钮，
      // 拧滑块时立刻生效（不用等下一帧轮询）。
      if (typeof MenuFX !== 'undefined' && MenuFX.applyVolume) MenuFX.applyVolume();
      saveSettings();
    });
    // 松手时试听一下，方便调音量
    sfxSlider.addEventListener('change', () => {
      ensureSounds();
      playJudgeSound('perfect');
    });
  }

  // ---- 试听判定音 ----
  const testBtn = document.getElementById('btn-test-sound');
  const testStatus = document.getElementById('sound-test-status');
  if (testBtn) {
    testBtn.addEventListener('click', () => {
      ensureSounds();
      if (!audioCtx) {
        if (testStatus) testStatus.textContent = '音频无法初始化';
        return;
      }
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      // 依次播放四种判定音，方便对比音量
      playJudgeSound('perfect');
      setTimeout(() => playJudgeSound('great'), 350);
      setTimeout(() => playJudgeSound('good'), 700);
      setTimeout(() => playJudgeSound('miss'), 1050);
      if (testStatus) {
        testStatus.textContent = '已播放：PERFECT → GREAT → GOOD → MISS';
        setTimeout(() => { if (testStatus) testStatus.textContent = ''; }, 2500);
      }
    });
  }

  const calibBtn = document.getElementById('btn-calibrate');
  if (calibBtn) calibBtn.addEventListener('click', () => startCalibration('manual'));


  // 谱面选择已移到「开始游戏」的选曲页（见 openSongSelect）

  // ---- 谱面偏移滑杆 ----
  const offSlider = document.getElementById('chart-offset-slider');
  const offValue = document.getElementById('chart-offset-value');
  if (offSlider) {
    offSlider.value = chartOffsetMs;
    if (offValue) offValue.textContent = chartOffsetMs;
    offSlider.addEventListener('input', () => {
      chartOffsetMs = Number(offSlider.value);
      if (offValue) offValue.textContent = chartOffsetMs;
      saveSettings();
    });
  }

  // ---- 自动对齐按钮 ----
  const alignBtn = document.getElementById('btn-auto-align');
  if (alignBtn) alignBtn.addEventListener('click', runAutoAlign);
}

// ---------------------------------------------------------------------------
// 选曲页
// ---------------------------------------------------------------------------
// 布局：左边曲目列表，右边曲绘 / 曲名 / 歌手 / 最高分 / 难度。
// 「难度」= 同一首歌的多张谱面（比如深海少女的 lv6.5 和 lv9.5）。
// 谱面选择从「设置」挪到这里：先选曲、再开始，符合音游习惯。

let selectedSongIndex = 0;    // 当前选中的曲目（SONGS 下标）
let selectedChartIndex = 0;   // 当前选中的谱面（CHART_SOURCES 下标）
let jacketToken = 0;          // 曲绘异步加载，用它防止切歌时串台
const jacketCache = {};       // 曲绘基名 -> 真实文件路径（null = 这首歌没有图）

/** 打开选曲页 */
function openSongSelect() {
  // 从设置里的 chartIndex 反推：是哪首歌、哪张谱面
  selectedChartIndex = settings.chartIndex;
  selectedSongIndex = 0;
  let found = false;
  for (let i = 0; i < SONGS.length; i++) {
    if (SONGS[i].charts.indexOf(selectedChartIndex) >= 0) {
      selectedSongIndex = i;
      found = true;
      break;
    }
  }
  if (!found) selectedChartIndex = SONGS[0].charts[0];

  hide('menu');
  show('songselect');
  renderSongList();
}

/** 试一张图能不能加载（成功返回路径，失败返回 null） */
function probeJacketFile(src) {
  return new Promise((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el.naturalWidth > 0 ? src : null);
    el.onerror = () => resolve(null);
    el.src = src;
  });
}

/** 是不是完整的 http(s) 地址 */
function isRemoteJacket(u) {
  return /^https?:\/\//i.test(String(u || ''));
}

/**
 * 把曲绘配置展开成候选地址列表（和 background.js 的 jacketCandidates 同规则）：
 *   远程 URL → 只用它自己（CDN 上文件名是确定的，试扩展名只会白白多几个 404）
 *   本地基名 → 依次试 .png / .jpg / .jpeg / .webp
 * 远程地址失败时退回本地兜底。
 */
function jacketCandidates(spec, fallback) {
  const localOnes = (stem0) => {
    const stem = String(stem0).replace(/\.(png|jpe?g|webp|gif|bmp)$/i, '');
    return ['.png', '.jpg', '.jpeg', '.webp'].map((e) => stem + e);
  };

  const out = [];
  if (!spec) {
    if (fallback) out.push.apply(out, localOnes(fallback));
    return out;
  }
  if (isRemoteJacket(spec)) {
    out.push(spec);
    if (fallback && !isRemoteJacket(fallback)) out.push.apply(out, localOnes(fallback));
  } else {
    out.push.apply(out, localOnes(spec));
  }
  return out;
}

/**
 * 找出曲绘能用的那个地址。
 * 候选列表按优先级来，第一个能加载成功的就用它。
 */
async function resolveJacketSrc(base, fallback) {
  const key = String(base || '') + '|' + String(fallback || '');
  if (Object.prototype.hasOwnProperty.call(jacketCache, key)) return jacketCache[key];

  const candidates = jacketCandidates(base, fallback);
  let found = null;
  for (let i = 0; i < candidates.length; i++) {
    found = await probeJacketFile(candidates[i]);
    if (found) break;
  }
  jacketCache[key] = found;
  return found;
}

/** 把曲绘贴到右侧（没有图就显示占位符） */
async function setSongJacket(base, fallbackSpec) {
  const token = ++jacketToken;
  const src = await resolveJacketSrc(base, fallbackSpec);
  if (token !== jacketToken) return;   // 加载期间又切歌了

  const img = document.getElementById('song-jacket');
  const fallback = document.getElementById('song-jacket-fallback');
  if (!img || !fallback) return;

  if (src) {
    img.src = src;
    img.hidden = false;
    fallback.hidden = true;
  } else {
    img.removeAttribute('src');
    img.hidden = true;
    fallback.hidden = false;
  }
}

/** 渲染左侧曲目列表 */
function renderSongList() {
  const list = document.getElementById('song-list');
  if (!list) return;

  list.innerHTML = SONGS.map((s, i) => {
    const active = i === selectedSongIndex ? ' active' : '';
    const lv = s.charts.map((ci) => CHART_SOURCES[ci].lv).join(' / ');
    const no = (i + 1) < 10 ? '0' + (i + 1) : String(i + 1);
    return '<button class="song-item' + active + '" data-index="' + i + '">' +
      '<span class="song-item-idx">' + no + '</span>' +
      '<span class="song-item-text">' +
        '<span class="song-item-title">' + s.title + '</span>' +
        '<span class="song-item-sub">' + s.artist + '</span>' +
      '</span>' +
      '<span class="song-item-lv">Lv. ' + lv + '</span>' +
    '</button>';
  }).join('');

  list.querySelectorAll('.song-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.index);
      if (i === selectedSongIndex) return;
      selectedSongIndex = i;
      selectedChartIndex = SONGS[i].charts[0];   // 换歌默认选第一个难度
      renderSongList();
    });
  });

  updateSongDetail();
}

/** 更新右侧：曲绘 / 曲名 / 歌手 / 难度 / 最高分 */
function updateSongDetail() {
  const song = SONGS[selectedSongIndex] || SONGS[0];

  const titleEl = document.getElementById('song-title');
  const artistEl = document.getElementById('song-artist');
  if (titleEl) titleEl.textContent = song.title;
  if (artistEl) artistEl.textContent = song.artist;

  setSongJacket(song.jacket, song.jacketLocal);

  // 难度按钮：一首歌有几张谱面就几个
  const diffBox = document.getElementById('song-diffs');
  if (diffBox) {
    diffBox.innerHTML = song.charts.map((ci) => {
      const c = CHART_SOURCES[ci];
      const active = ci === selectedChartIndex ? ' active' : '';
      return '<button class="song-diff' + active + '" data-chart="' + ci +
        '" data-diff="' + c.diff + '">' +
        '<span class="song-diff-name">' + c.diffLabel + '</span>' +
        '<span class="song-diff-lv">' + c.lv + '</span>' +
      '</button>';
    }).join('');

    diffBox.querySelectorAll('.song-diff').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ci = Number(btn.dataset.chart);
        if (ci === selectedChartIndex) return;
        selectedChartIndex = ci;
        updateSongDetail();
      });
    });
  }

  updateBestScore();
}

/** 刷新最高分显示 */
function updateBestScore() {
  const el = document.getElementById('song-best-value');
  if (!el) return;
  const best = bestOf(selectedChartIndex);
  if (best) {
    el.textContent = String(best.score);
    el.classList.remove('none');
  } else {
    el.textContent = '—';
    el.classList.add('none');
  }
}

/** 确认选曲并开始游戏 */
async function confirmSongSelect() {
  hide('songselect');

  // 换谱面需要重新载入
  if (selectedChartIndex !== settings.chartIndex) {
    settings.chartIndex = selectedChartIndex;
    saveSettings();
    showToast('正在载入曲目…');
    await loadChart(settings.chartIndex);
    hideToast();
  }

  requestStart(false);
}
/** 兼容旧调用：保留原函数名，改为渲染选曲列表 */
function syncChartSelect() {
  renderSongList();
}

/** 同步谱面偏移 UI */
function syncChartOffsetUI() {
  const slider = document.getElementById('chart-offset-slider');
  const value = document.getElementById('chart-offset-value');
  if (slider) slider.value = chartOffsetMs;
  if (value) value.textContent = Math.round(chartOffsetMs);

  // 谱面最长 2 分 16 秒，歌曲最多 3 分半，偏移上限按歌曲时长给
  if (slider) {
    const maxOff = Math.max(0, songDurationMs() - (chartInfo ? chartInfo.totalMs : 0));
    slider.max = Math.round(maxOff);
  }
}

/** 自动对齐：分析音频 + 匹配谱面，算出 chartOffsetMs */
async function runAutoAlign() {
  const status = document.getElementById('align-status');
  const setStatus = (t) => { if (status) status.textContent = t; };

  if (!chartInfo || !chartInfo.notes.length) {
    setStatus('谱面还没载入，无法对齐');
    return;
  }
  if (!songReady()) {
    setStatus('音乐还没载入，无法对齐');
    return;
  }

  const btn = document.getElementById('btn-auto-align');
  if (btn) btn.disabled = true;
  setStatus('正在分析音频…（首次需要几秒）');

  try {
    const result = await AudioAlign.autoAlign(
      'assets/songs/song.mp3',
      chartInfo,
      (msg) => setStatus(msg)
    );

    chartOffsetMs = result.offsetMs;
    saveSettings();
    syncChartOffsetUI();

    setStatus(
      `对齐完成：谱面从歌曲第 ${(result.offsetMs / 1000).toFixed(2)} 秒开始，` +
      `${result.matched}/${result.total} 个音符踩在鼓点上（${(result.matchRate * 100).toFixed(1)}%）。\n` +
      `如果感觉还是偏，用下面的滑杆微调。`
    );
  } catch (e) {
    console.error('[对齐] 失败：', e);
    setStatus('对齐失败：' + (e && e.message ? e.message : e));
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// 延迟校准（参考《世界计划》的两种方式）
// ---------------------------------------------------------------------------
// 方式一【手动打拍】：播一段节拍音轨，玩家跟着打，统计平均偏差。
//                     空格 / 点击 / 捏合手势 都算一次打拍。
// 方式二【自动检测】：用 WebAudio 报告的延迟估算，不需要玩家动手。
//
// 关键修复（之前「空格只会再来一次」的原因）：
//   旧实现依赖「拍号递增」，一次按键后拍号推进，第二次按空格被算到下一拍。
//   现在改成：每次按键独立计算「离最近节拍的时间差」，连按也能正常采样。

let calibrating = false;
let calibMode = 'manual';        // 'manual' 手动 | 'auto' 自动
let calibTaps = [];
let calibStartWall = 0;
let calibLastBeat = -1;
let calibLastTapWall = 0;

// 节拍音轨参数
const CALIB_BPM = 120;
const CALIB_INTERVAL = 60000 / CALIB_BPM;   // 500ms
// 总拍数：必须是 4 的倍数，保证「嗒嗒嗒咚」的完整循环。
// 16 拍 = 4 个重音，每个重音前 3 个轻拍，结构统一。
// 16 拍 = 4 组「嗒嗒嗒咚」。
// 每组 4 拍（3 轻拍 + 1 重拍），共 4 个重音需要打拍。
const CALIB_BEATS = 16;
const CALIB_PREPARE_MS = 2000;              // 2 秒预备
const CALIB_COUNTDOWN_MS = 3000;            // 3-2-1 倒计时 3 秒

// 重音在哪些拍上出现。
//
// 统一结构：每 4 拍一个循环，第 4 拍是重音。
//   beat 0,1,2 → 嗒嗒嗒
//   beat 3     → 咚   ← 重音
//   beat 4,5,6 → 嗒嗒嗒
//   beat 7     → 咚   ← 重音
//   ...
// 也就是「重音永远在一个循环的最后一拍」，
// 每个重音前面都是整齐的 3 个轻拍，不会有「第一个多一个」的错乱。
function isCalibAccentBeat(beatIndex) {
  return beatIndex % 4 === 3;
}

/**
 * 开始校准。
 * @param {string} mode 'manual' 手动打拍 / 'auto' 自动检测
 */
function startCalibration(mode) {
  ensureSounds();

  // 关键：canvas 挂在 #game 里面，如果 #game 是 hidden，
  // canvas 的尺寸就是 0x0，画什么都是不可见的。
  // 所以校准必须先把游戏画布显示出来。
  show('game');
  // 设置面板保持显示，但要变成半透明浮层，否则会完全挡住校准画面
  document.body.classList.add('calibrating-mode');
  markCalibrationCards(true);

  // 校准也要用手势，必须确保摄像头和识别器都已经就绪。
  // 之前只有 startGame/startTutorial 会加载识别器，
  // 直接从设置页进校准的话 recognizer 是 null，updateHands 直接 return，
  // 手指永远识别不到 —— 这就是「有框但识别不了手势」的原因。
  if (!video && !cameraPending) warmupCamera();
  if (!recognizer && !recognizerLoading) loadGestureRecognizer();

  calibrating = true;
  calibMode = mode || 'manual';
  calibLastBeat = -1;
  calibTaps = [];
  // 倒计时结束后才是第 0 拍
  calibStartWall = millis() + CALIB_COUNTDOWN_MS;
  calibLastTapWall = 0;
  calibLastPinchState = false;
  calibCountdownShown = -1;

  const feedback = document.getElementById('calibrate-feedback');
  const result = document.getElementById('calibrate-result');

  if (feedback) feedback.textContent = '准备…';
  if (result) {
    result.textContent = '跟着鼓点按 空格 / 点击方框 / 捏合手势（三种都可以）';
  }
}

// 倒计时显示状态
let calibCountdownShown = -1;

/** 显示/隐藏倒计时数字（复用游戏里的 #tut-countdown，样式一致） */
function setCalibCountdown(text) {
  let box = document.getElementById('calib-countdown');
  if (!box) {
    // 动态创建，避免改 HTML
    box = document.createElement('div');
    box.id = 'calib-countdown';
    box.className = 'calib-countdown';
    (document.getElementById('game') || document.body).appendChild(box);
  }
  box.textContent = text;
  box.style.display = text ? 'block' : 'none';
  // 每次显示都重放一次缩放动画
  if (text) {
    box.classList.remove('pop');
    void box.offsetWidth;
    box.classList.add('pop');
  }
}

/** 每帧推进校准节拍 */
/**
 * 校准场景的手部可视化。
 *
 * 校准器里没有判定圈，需要自己画一个「识别区域」，
 * 让玩家知道手应该放在画面什么位置、以及是否被正确识别。
 */
/**
 * 校准场景可视化。
 *
 * 核心：右侧是设置面板，左侧是「取景框 + 下落音符」。
 * 下落音符落到判定线的瞬间就是该打拍的时刻 —— 有视觉参照比纯听声音准得多。
 */
/**
 * 校准场景可视化。
 *
 * 关键设计（和正式游戏保持一致）：
 *   · 只在【重音拍】出音符 —— 就是那个清脆的「咚」，每 4 拍一次
 *   · 音符样式完全复用正式 tap：从外圈飞向判定点的红色圆环
 *   · 圆环正好压在判定圈上的瞬间，就是该打拍的时刻
 *
 * 为什么只重音拍出音符：
 *   每拍都出音符太密（500ms 一个），玩家分不清该跟哪个。
 *   4 拍一次（2 秒一个）节奏清晰，也足够采样。
 */
/**
 * 校准场景可视化。
 *
 * 音符是【下落式】，但形状用和局内 tap 一样的【圆环】——
 * 因为校准要练的就是「圆环压到判定线的那一瞬」。
 *
 * 布局：
 *   左侧取景框里，一条轨道 + 底部一条判定线
 *   圆环从上方落下，正好压在判定线上的瞬间 = 该打拍
 *   每 4 拍（2 秒）一个，就是那个清脆的「咚」
 */
/**
 * 校准场景可视化。
 *
 * 音符是【下落式】，造型用和局内 tap 一样的【圆环】：
 * 圆环从上方落下，压在判定线上的瞬间就是该打拍的时刻。
 *
 * 每一拍都有音符（500ms 一个），重音拍（每 4 拍）的圆环更大更亮。
 */
/**
 * 校准场景可视化。
 *
 * 节奏设计：
 *   声音 —— 每拍都有（咚-嗒-嗒-嗒），用来数拍子
 *   音符 —— 只在重音出现（清脆的「咚」），这是要对齐的目标
 *
 * 音符造型：下落式 + 局内 tap 同款圆环
 */
function drawCalibrationHands() {
  push();

  // ---------- 取景框（左侧）----------
  const w = width * 0.46;
  const h = height * 0.68;
  const cx = width * 0.28;
  const cy = height * 0.5;
  const x0 = cx - w / 2, x1 = cx + w / 2;
  const y0 = cy - h / 2, y1 = cy + h / 2;

  noStroke();
  fill(color(0, 212, 255, 14));
  rectMode(CENTER);
  rect(cx, cy, w, h, 18);
  rectMode(CORNER);

  noFill();
  stroke(color(0, 212, 255, 110));
  strokeWeight(3);
  rectMode(CENTER);
  rect(cx, cy, w, h, 18);
  rectMode(CORNER);

  // 四角装饰
  stroke(color(0, 212, 255, 220));
  strokeWeight(4);
  const armLen = 30;
  line(x0, y0 + armLen, x0, y0); line(x0, y0, x0 + armLen, y0);
  line(x1 - armLen, y0, x1, y0); line(x1, y0, x1, y0 + armLen);
  line(x0, y1 - armLen, x0, y1); line(x0, y1, x0 + armLen, y1);
  line(x1 - armLen, y1, x1, y1); line(x1, y1, x1, y1 - armLen);

  // 顶部提示
  noStroke();
  fill(color(0, 212, 255, 210));
  textAlign(CENTER, CENTER);
  textSize(14);
  text('把 手 放 在 框 内', cx, y0 - 22);

  // 右下角显示当前流速，调流速时能立刻对照
  textAlign(RIGHT, CENTER);
  textSize(11);
  fill(color(0, 212, 255, 130));
  text('流速 ' + settings.speed.toFixed(1), x1 - 10, y1 - 12);
  textAlign(CENTER, CENTER);

  // ---------- 判定线 ----------
  const judgeY = y1 - h * 0.20;
  const laneX = cx;
  const trackHalf = 76;

  stroke(color(0, 212, 255, 45));
  strokeWeight(1.5);
  line(laneX - trackHalf, y0 + 26, laneX - trackHalf, judgeY);
  line(laneX + trackHalf, y0 + 26, laneX + trackHalf, judgeY);

  stroke(color(255, 213, 74, 210));
  strokeWeight(3);
  line(laneX - trackHalf - 14, judgeY, laneX + trackHalf + 14, judgeY);

  strokeWeight(4);
  line(laneX - trackHalf - 14, judgeY - 8, laneX - trackHalf - 14, judgeY + 8);
  line(laneX + trackHalf + 14, judgeY - 8, laneX + trackHalf + 14, judgeY + 8);

// ---------- 下落圆环 ----------
  //
  // 只有对齐重音的主音符，没有其它装饰性小圆点。
  // 两个重音之间可能有短暂空档，这是正常的 ——
  // 空着反而让「什么时候该打」更清楚。
  if (calibrating && calibMode === 'manual' && millis() >= calibStartWall) {
    const elapsed = millis() - calibStartWall;
    const accentInterval = CALIB_INTERVAL * 4;
    const LEAD = noteTravelTime();
    const totalMs = CALIB_BEATS * CALIB_INTERVAL;

    const topY = y0 + 30;
    const laneLen = judgeY - topY;

    // ---- 主音符：严格对齐重音，落点就是判定线 ----
    const cycleNow = Math.floor(elapsed / accentInterval);
    const lookBack = Math.ceil(LEAD / accentInterval) + 1;

    for (let k = 0; k <= lookBack; k++) {
      const ai = cycleNow + k;
      if (ai < 0) continue;

      const accentTime = (ai * 4 + 3) * CALIB_INTERVAL;
      if (accentTime >= totalMs) continue;

      const dt = elapsed - accentTime;
      const prog = (dt + LEAD) / LEAD;
      if (prog < -0.05 || prog > 1.2) continue;

      const drawProg = Math.min(prog, 1);
      const noteY = topY + laneLen * drawProg;

      let alpha = 255;
      if (prog > 1) alpha = constrain(255 * (1 - (prog - 1) / 0.2), 0, 255);
      if (alpha <= 0) continue;

      const atLine = abs(prog - 1) < 0.07;

      push();
      noFill();
      const ringCol = atLine ? color(255, 255, 255, alpha) : color(TAP_COLOR);
      if (!atLine) ringCol.setAlpha(alpha);
      stroke(ringCol);
      strokeWeight(atLine ? 7 : 6);
      circle(laneX, noteY, atLine ? 42 : 34);

      if (atLine) {
        const pulse = 0.5 + 0.5 * sin(millis() / 70);
        stroke(color(255, 255, 255, 110 + 90 * pulse));
        strokeWeight(2);
        circle(laneX, noteY, 42 + 16 + 10 * pulse);
      }
      pop();
    }

    // ---- ③ 判定线脉冲 ----
    const beatPhase = (elapsed % CALIB_INTERVAL) / CALIB_INTERVAL;
    if (beatPhase < 0.14) {
      const amt = 1 - beatPhase / 0.14;
      const accentNow = isCalibAccentBeat(Math.floor(elapsed / CALIB_INTERVAL));
      noFill();
      stroke(color(255, 213, 74, (accentNow ? 170 : 60) * amt));
      strokeWeight(accentNow ? 4 : 2);
      circle(laneX, judgeY, (accentNow ? 68 : 52) + 20 * amt);
    }
  }

  // ---------- 手部标识 ----------
  if (typeof drawHandIndicators === 'function') {
    drawHandIndicators();
  }

  // ---------- 捏合整框反馈 ----------
  let anyPinch = false;
  for (const hand of hands) {
    if (isHandPinchingDirect(hand)) { anyPinch = true; break; }
  }
  if (anyPinch) {
    const pulse2 = 0.5 + 0.5 * sin(millis() / 90);
    noFill();
    stroke(color(255, 213, 74, 90 + 80 * pulse2));
    strokeWeight(4);
    rectMode(CENTER);
    rect(cx, cy, w + 8, h + 8, 20);
    rectMode(CORNER);
  }

  // ---------- 未识别到手 ----------
  if (!hands.length) {
    noStroke();
    fill(color(255, 213, 74, 170));
    textAlign(CENTER, CENTER);
    textSize(14);
    text('未检测到手　请把手抬到框内', cx, y1 - 18);
  }

  pop();
}

/** 每帧推进校准节拍 */
/** 每帧推进校准节拍 */
/** 每帧推进校准节拍 */
function updateCalibration() {
  if (!calibrating || calibMode !== 'manual') return;

  // 手势打拍（捏合）
  checkCalibGesture();

  const now = millis();
  const feedback = document.getElementById('calibrate-feedback');
  const result = document.getElementById('calibrate-result');

  // ---------- 3-2-1 倒计时 ----------
  const countdownLeft = calibStartWall - now;
  if (countdownLeft > 0) {
    const num = Math.ceil(countdownLeft / 1000);
    if (num !== calibCountdownShown && num >= 1 && num <= 3) {
      calibCountdownShown = num;
      setCalibCountdown(String(num));
      // 倒数音：和游戏中一致的提示音
      if (typeof blip === 'function') blip(880, 0.08, 0.30, 'sine');
    }
    if (feedback) feedback.textContent = '准备…';
    return;
  }

  // 倒计时刚结束的那一瞬间清掉数字
  if (calibCountdownShown !== 0) {
    calibCountdownShown = 0;
    setCalibCountdown('');
  }

  const elapsed = now - calibStartWall;
  const totalMs = CALIB_BEATS * CALIB_INTERVAL;

  // 最后一个重音在第 (CALIB_BEATS - 1) 拍。
  // 过了这个重音的判定窗口就结束，不再让玩家干等。
  const lastAccentTime = (CALIB_BEATS - 1) * CALIB_INTERVAL;
  if (elapsed > lastAccentTime + CALIB_INTERVAL) {
    finishCalibration();
    return;
  }

  if (elapsed >= totalMs) {
    finishCalibration();
    return;
  }

  // ---------- 每拍推进 ----------
  const beatNow = Math.floor(elapsed / CALIB_INTERVAL);

  if (beatNow !== calibLastBeat) {
    calibLastBeat = beatNow;

    // 第 0~3 拍是轻拍，第 4 拍才有第一个重音
    playCalibBeat(isCalibAccentBeat(beatNow));

    // 进度点：只标重音
  }

  // 提示文字
  if (feedback && now - calibLastTapWall > 300) {
    const firstAccentBeat = 4;
    const beatsToAccent = firstAccentBeat - beatNow;
    if (result) {
      if (beatsToAccent > 0) {
        result.textContent = '听好节奏… 第 ' + beatsToAccent + ' 拍后是第一个重音';
      } else {
        result.textContent = '圆环压到判定线时打拍　已采样 ' + calibTaps.length + ' 次';
      }
    }
  }
}

/** 校准节拍音：清晰有力，方便抓拍 */
/**
 * 校准节拍音。
 *
 * 【只保留重音】—— 就是那个清脆的「咚」。
 * 中间的弱拍全部静音：
 *   · 之前每拍都响，玩家分不清该跟哪个，反而更乱
 *   · 现在 2 秒一下，节奏清晰，跟起来毫不费劲
 */
/**
 * 校准节拍音。
 *
 * 每拍都有声音：
 *   重音（每 4 拍）—— 清脆的「咚」，先高后低，是主拍
 *   弱拍（其余 3 拍）—— 较轻的「嗒」，用来数拍子
 */
function playCalibBeat(isAccent) {
  if (typeof blip !== 'function') return;

  if (isAccent) {
    // 重音：清晰有力的「咚」
    blip(1600, 0.10, 0.48, 'sine', { slideTo: 900 });
    blip(120, 0.12, 0.40, 'sine', { slideTo: 65 });
  } else {
    // 弱拍：较轻的「嗒」，有节奏感但不抢
    blip(1100, 0.05, 0.20, 'square');
  }
}

/**
 * 校准中的手势打拍检测。
 *
 * 用「捏合」：拇指和食指靠近再分开算一次。
 * 相比挥手，捏合动作幅度小、识别延迟更稳定。
 *
 * 手势识别本身有 100~200ms 延迟，打拍时间要往前补偿。
 * MediaPipe 实测大约 120ms。
 */
// 手势识别延迟补偿。
//
// 之前硬编码 120ms，导致「补偿过头」：明明手是按时捏的，
// 减掉 120ms 后算出来打早了，校准结果偏小，实战反而觉得判定来得太急。
//
// 真实延迟取决于设备帧率和模型推理时间，通常 40~80ms。
// 这里改成 60ms（保守值），并且做成可在设置里调的常量。
const GESTURE_LATENCY = 60;
let calibLastPinchState = false;

function checkCalibGesture() {
  if (!calibrating || calibMode !== 'manual') return;
  if (!hands.length) return;

  // 注意：这里不能用 isPinching()，它依赖 pinchSmooth 缓存，
  // 而缓存是 checkHandHits 才维护的 —— 校准阶段游戏循环没跑，
  // 缓存是空的，isPinching 永远返回 false。
  // 所以直接用 pinchRatio 现算。
  let pinching = false;
  for (const hand of hands) {
    const r = pinchRatio(hand);
    if (r !== null && r !== undefined && r < PINCH_RATIO) { pinching = true; break; }
  }

  // 只在「从张开变成捏合」那一刻触发，避免持续捏合重复计数
  if (pinching && !calibLastPinchState) {
    tapCalibration(GESTURE_LATENCY);
  }
  calibLastPinchState = pinching;
}

/**
 * 记录一次打拍。
 * 核心：不依赖「拍号递增」，而是算「离最近的节拍有多远」。
 * 这样连按、抢拍、漏拍都能正确采样。
 * @param {number} latencyComp 补偿值（手势识别有固定延迟）
 */
/**
 * 记录一次打拍。
 *
 * 重要：只认【重音拍】。
 * 校准音轨里每 4 拍才有一次清脆的重音，音符也只在那时出现。
 * 如果玩家在非重音拍乱按，直接忽略 —— 否则会把偏差算到错误的拍上。
 *
 * @param {number} latencyComp 补偿值（手势有固定延迟）
 */
/**
 * 记录一次打拍。
 *
 * 每拍都可以打 —— 玩家跟着任意一拍打都有效，
 * 系统取最近的那一拍算偏差。
 *
 * @param {number} latencyComp 补偿值（手势有固定延迟）
 */
/**
 * 记录一次打拍。
 *
 * 只认【重音拍】—— 因为音符只在重音出现。
 * 弱拍有声音（用来数拍子），但没有音符，所以打上去也不算。
 *
 * @param {number} latencyComp 补偿值（手势有固定延迟）
 */
function tapCalibration(latencyComp) {
  if (!calibrating || calibMode !== 'manual') return;

  const now = millis();
  if (now < calibStartWall) return;

  const elapsed = now - calibStartWall - (latencyComp || 0);
  if (elapsed < 0) return;

  // 最近的拍
  const beatIdx = Math.round(elapsed / CALIB_INTERVAL);
  if (beatIdx < 0 || beatIdx >= CALIB_BEATS) return;

  // 只接受重音拍上的打拍（第 4、8、12、16 拍）
  if (!isCalibAccentBeat(beatIdx)) return;

  const beatTime = beatIdx * CALIB_INTERVAL;
  const delta = elapsed - beatTime;   // >0 打晚，<0 打早

  // 偏离超过半拍 → 跟丢了，忽略
  if (abs(delta) > CALIB_INTERVAL / 2) return;

  calibTaps.push(delta);
  calibLastTapWall = now;

  const feedback = document.getElementById('calibrate-feedback');
  if (feedback) {
    const absDev = Math.abs(delta);
    if (absDev < 25) feedback.textContent = '很准';
    else if (delta > 0) feedback.textContent = '偏晚 ' + Math.round(delta) + 'ms';
    else feedback.textContent = '偏早 ' + Math.round(-delta) + 'ms';
  }

  if (calibTaps.length >= 6) finishCalibration();
}

/** 手动校准结算 */
function finishCalibration() {
  calibrating = false;
  setCalibCountdown('');
  endCalibrationUI();

  const result = document.getElementById('calibrate-result');
  const feedback = document.getElementById('calibrate-feedback');
  if (feedback) feedback.textContent = '';

  let taps = calibTaps.slice();
  if (taps.length >= 5) {
    taps.sort((a, b) => a - b);
    taps = taps.slice(1, -1);
  }

  if (taps.length < 3) {
    if (result) {
      result.textContent = '有效打拍只有 ' + taps.length + ' 次，至少需要 3 次。请再测一次。';
    }
    return;
  }

  const avg = taps.reduce((a, b) => a + b, 0) / taps.length;
  // avg > 0 表示打晚了 → 判定要延后 → judgeOffset 取负
  const offset = Math.round(constrain(-avg, -300, 300));

  console.log('[校准] 采样 ' + taps.length + ' 次，平均偏差 ' + avg.toFixed(1) +
    'ms（手势已补偿 ' + GESTURE_LATENCY + 'ms），建议偏移 ' + offset + 'ms');

  applyCalibrationResult(offset, avg, taps.length);
}

/**
 * 标记哪些设置卡片属于「校准相关」。
 *
 * 校准期间只显示「手感」和「延迟校准」两组，其余（谱面/画面/音量）隐藏，
 * 让玩家专注在打拍上，也避免打开校准后面板变成一坨。
 */
function markCalibrationCards(on) {
  const grid = document.querySelector('.settings-grid');
  if (!grid) return;

  const groups = grid.querySelectorAll('.settings-group');
  groups.forEach((g, i) => {
    const title = g.querySelector('.group-title');
    const text = title ? title.textContent : '';
    // 手感（含判定偏移，校准结果会写进去）和延迟校准本身保留
    const keep = text.includes('手感') || text.includes('延迟校准');
    g.classList.toggle('calib-hidden', on && !keep);
    g.classList.toggle('calib-keep', on && keep);
  });
}

/** 校准结束：恢复正常界面（隐藏画布、设置面板恢复不透明） */
function endCalibrationUI() {
  document.body.classList.remove('calibrating-mode');
  markCalibrationCards(false);
  // 如果当前不在游戏中，就把画布收起来
  if (!gameStarted) hide('game');
}

/** 把校准结果写入设置和界面 */
function applyCalibrationResult(offset, deviation, sampleCount) {
  settings.judgeOffset = offset;
  saveSettings();

  const slider = document.getElementById('judge-offset-slider');
  if (slider) slider.value = offset;
  const value = document.getElementById('judge-offset-value');
  if (value) value.textContent = offset + ' ms';

  const result = document.getElementById('calibrate-result');
  if (result) {
    const dir = offset < 0 ? '判定延后' : offset > 0 ? '判定提前' : '无需调整';
    result.innerHTML =
      '采样 ' + sampleCount + ' 次，平均偏差 <b>' + deviation.toFixed(0) + ' ms</b><br>' +
      '判定偏移已设为 <b>' + offset + ' ms</b>（' + dir + '）';
  }
  console.log('[校准] 完成：偏移 ' + offset + 'ms，平均偏差 ' + deviation.toFixed(1) + 'ms，采样 ' + sampleCount + ' 次');
}

