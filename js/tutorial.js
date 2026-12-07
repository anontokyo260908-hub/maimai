/**
 * 互动教程
 * ---------------------------------------------------------------------------
 * 参考 maimai 街机的新手教学：不配音乐，只用鼓点打拍子，
 * 一个动作一个动作地教，每种让你试几遍，做对了才进下一课。
 *
 * 课程顺序：
 *   1. TAP    单点   —— 捏合
 *   2. HOLD   长按   —— 捏住不放
 *   3. DOUBLE 双压   —— 两只手同时捏合
 *   4. SLIDE  滑动   —— 手腕划过
 *   5. TOUCH  触摸   —— 手掌盖住内屏
 *
 * 实现方式：
 *   复用游戏本体的音符系统（chartNotes / updateNotes / checkHandHits），
 *   只是把「时间来源」从歌曲换成系统时钟，把「谱面」换成课程脚本。
 *   这样教程里练的手感 = 正式游玩的手感，不会出现「教程能做、实战不行」。
 */

const Tutorial = (function () {
  'use strict';

  const BPM = 120;
  const BEAT_MS = 60000 / BPM;      // 一拍 500ms
  const COUNTDOWN_BEATS = 4;        // 开课前 4 拍倒数
  const FIRST_NOTE_BEAT = 10;       // 第一个音符在第 10 拍（倒数 4 拍 + 6 拍看说明）

  // -------------------------------------------------------------------------
  // 课程定义
  // -------------------------------------------------------------------------
  // pattern 里每个音符的 beat 是「相对开课时刻的拍数」。
  // angle 是判定点编号 0~7（0 = 正上方，顺时针）。
  const LESSONS = [
    {
      id: 'tap',
      title: '第一课 · 单点 TAP',
      desc: '红色的圆圈会从圆心飞向判定点。<br>' +
            '当它<b>正好落在判定圈上</b>时，用拇指和食指<b>捏合</b>一下。',
      tip: '捏合 = 拇指尖碰到食指尖',
      passNeed: 4,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0, type: 'tap', angle: 0 },
        { beat: FIRST_NOTE_BEAT + 2, type: 'tap', angle: 2 },
        { beat: FIRST_NOTE_BEAT + 4, type: 'tap', angle: 4 },
        { beat: FIRST_NOTE_BEAT + 6, type: 'tap', angle: 6 },
      ],
    },
    {
      id: 'hold',
      title: '第二课 · 长按 HOLD',
      desc: '黄色的长条有两个头。<br>' +
            '头部到判定圈时捏合，<b>保持捏住不放</b>，直到尾巴也走完。',
      tip: '中途松手会变灰，可以再捏一次补上',
      passNeed: 3,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0, type: 'hold', angle: 0, beats: 1 },
        { beat: FIRST_NOTE_BEAT + 4, type: 'hold', angle: 3, beats: 1 },
        { beat: FIRST_NOTE_BEAT + 8, type: 'hold', angle: 5, beats: 1.5 },
      ],
    },
    {
      id: 'double',
      title: '第三课 · 双压 DOUBLE',
      desc: '两个判定点会<b>同时</b>出现黄色圆圈。<br>' +
            '两只手<b>同时捏合</b>，一只手按一个。',
      tip: '双压画成黄色并带一条连线，就是提醒你要同时按',
      passNeed: 4,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0, type: 'tap', angle: 1, double: 3 },
        { beat: FIRST_NOTE_BEAT + 4, type: 'tap', angle: 5, double: 7 },
        { beat: FIRST_NOTE_BEAT + 8, type: 'tap', angle: 0, double: 4 },
        { beat: FIRST_NOTE_BEAT + 12, type: 'tap', angle: 2, double: 6 },
      ],
    },
    {
      id: 'slide',
      title: '第四课 · 滑动 SLIDE',
      desc: '星星会沿着判定圈滑向箭头方向。<br>' +
            '<b>顺着箭头挥动手臂</b>划过它，不需要捏合。',
      tip: '动作要干脆，慢慢蹭过去容易判不到',
      passNeed: 3,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0, type: 'slide', from: 0, to: 2 },
        { beat: FIRST_NOTE_BEAT + 4, type: 'slide', from: 5, to: 3 },
        { beat: FIRST_NOTE_BEAT + 8, type: 'slide', from: 6, to: 1 },
      ],
    },
    {
      id: 'touch',
      title: '第五课 · 触摸 TOUCH',
      desc: '内屏（圆盘内侧）会出现青色方块。<br>' +
            '用<b>手掌盖住</b>它就行，也不需要捏合。',
      tip: '青色 = 内屏触摸，和外面的红色圆圈区分开',
      passNeed: 3,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0, type: 'touch', zone: 'B', zi: 3, angle: 1 },
        { beat: FIRST_NOTE_BEAT + 4, type: 'touch', zone: 'C', zi: 1, angle: 4 },
        { beat: FIRST_NOTE_BEAT + 8, type: 'touch', zone: 'B', zi: 7, angle: 6 },
      ],
    },
  ];

  // -------------------------------------------------------------------------
  // 状态
  // -------------------------------------------------------------------------
  let active = false;         // 是否处于教程模式
  let lessonIndex = 0;
  let lessonStartWall = 0;    // 本课开始时刻（millis）——仅供模块内部计时参考
  let notesBuiltAt = 0;

  let hitsThisLesson = 0;     // 本课命中数
  let judgedThisLesson = 0;   // 本课已判定数
  let lessonNotes = [];       // 本课的音符（引用，用于统计）

  let lastBeat = -1;          // 上一次播放鼓点的拍号
  let finished = false;       // 全部课程结束
  let resultShown = false;    // 本课结果卡片是否已显示（防止重复弹）

  // -------------------------------------------------------------------------
  // 音符构建
  // -------------------------------------------------------------------------
  /**
   * 把课程 pattern 转成游戏内部的音符数组。
   * 注意：hitTime 是相对本课开始的毫秒数，和正式谱面的语义一致。
   */
  function buildLessonNotes(lesson) {
    const out = [];

    for (const item of lesson.pattern) {
      const hitTime = item.beat * BEAT_MS;

      if (item.type === 'tap') {
        out.push({
          type: 'tap', angle: item.angle, targetAngle: item.angle,
          hitTime, judged: false,
          isDouble: item.double !== undefined,
          doubleGroup: item.double !== undefined ? hitTime : undefined,
        });
        // 双压的第二个音符
        if (item.double !== undefined) {
          out.push({
            type: 'tap', angle: item.double, targetAngle: item.double,
            hitTime, judged: false,
            isDouble: true,
            doubleGroup: hitTime,
          });
        }
      } else if (item.type === 'hold') {
        const dur = (item.beats || 1) * BEAT_MS;
        out.push({
          type: 'hold', angle: item.angle, targetAngle: item.angle,
          hitTime, holdDuration: dur, holdEndTime: hitTime + dur,
          holding: false, grayed: false, holdGrade: null, judged: false,
        });
      } else if (item.type === 'slide') {
        out.push({
          type: 'slide',
          fromAngle: item.from, toAngle: item.to,
          angle: item.to, targetAngle: item.to,
          direction: Math.sign(item.to - item.from) || 1,
          hitTime, judged: false,
        });
      } else if (item.type === 'touch') {
        out.push({
          type: 'touch', zone: item.zone, zoneIndex: item.zi,
          angle: item.angle, targetAngle: item.angle,
          isHold: false, hitTime, judged: false,
        });
      }
    }

    out.sort((a, b) => a.hitTime - b.hitTime);
    return out;
  }

  // -------------------------------------------------------------------------
  // 流程控制
  // -------------------------------------------------------------------------
  /** 开始教程（从第一课） */
  function start() {
    active = true;
    finished = false;
    lessonIndex = 0;
    bindHudButtons();
    startLesson(0);
  }

  /** 载入指定课程 */
  function startLesson(idx) {
    lessonIndex = Math.max(0, Math.min(idx, LESSONS.length - 1));
    const lesson = LESSONS[lessonIndex];

    lessonNotes = buildLessonNotes(lesson);
    hitsThisLesson = 0;
    judgedThisLesson = 0;
    lastBeat = -1;

    // 关键：把本课起点写进 game.js 的全局变量。
    // 之后 rawTimeMs() 在教程模式下会返回 millis() - tutorialStartWall，
    // 于是音符的 hitTime（相对本课开始的毫秒）就能正常推进。
    tutorialStartWall = millis();

    // 交给游戏本体去生成/绘制/判定（和正式谱面同一套流程）
    chartNotes = lessonNotes.map((n) => ({ ...n }));
    spawnCursor = 0;
    notes = [];

    // 每课单独统计
    judgeCounts = { perfect: 0, great: 0, good: 0, miss: 0 };
    score = 0;
    combo = 0;
    maxCombo = 0;

    hideResultCard();
    updateTutorialHud();
    console.log('[教程] 开始第 ' + (lessonIndex + 1) + ' 课：' + lesson.title);
  }

  /** 重试当前课 */
  function retry() {
    startLesson(lessonIndex);
  }

  /** 下一课；没有下一课则结束 */
  function next() {
    if (lessonIndex + 1 >= LESSONS.length) {
      complete();
      return;
    }
    startLesson(lessonIndex + 1);
  }

  /** 教程全部完成 */
  function complete() {
    finished = true;
    active = false;
    chartNotes = [];
    notes = [];
    showTutorialEnd();
    console.log('[教程] 全部完成');
  }

  /** 退出教程 */
  function exit() {
    active = false;
    finished = false;
    chartNotes = [];
    notes = [];
    paused = false;
    hideTutorialHud();
  }

  // -------------------------------------------------------------------------
  // 判定回调（由 game.js 在 applyJudge / applyMiss 里调用）
  // -------------------------------------------------------------------------
  function onNoteJudged(kind) {
    if (!active) return;
    judgedThisLesson++;
    if (kind !== 'miss') hitsThisLesson++;
    updateTutorialHud();
  }

  // -------------------------------------------------------------------------
  // 每帧更新
  // -------------------------------------------------------------------------
  /**
   * 处理鼓点、倒数、以及「本课是否结束」的判定。
   * 由 game.js 的 drawFrame 每帧调用。
   *
   * 注意：时间必须用 chartTimeMs()（= millis() - tutorialStartWall），
   * 和音符的 hitTime 同一基准，否则会差出整整一课。
   */
  function update() {
    if (!active) return;
    if (resultShown) return;   // 结果卡片显示期间不再推进

    const lesson = LESSONS[lessonIndex];
    const elapsed = chartTimeMs();          // 与音符同一时间基准
    const beatNow = Math.floor(elapsed / BEAT_MS);

    // ---- 鼓点 ----
    if (beatNow !== lastBeat && beatNow >= 0) {
      lastBeat = beatNow;
      const isAccent = beatNow % 4 === 0;
      playDrumBeat(isAccent);

      // 倒数：从开课一直显示到第一个音符快到之前，
      // 这样玩家有足够时间看清数字，而不是一闪而过。
      const firstNoteBeat = lesson.pattern.length ? lesson.pattern[0].beat : FIRST_NOTE_BEAT;
      if (beatNow < COUNTDOWN_BEATS) {
        // 前 4 拍：显示 4 3 2 1
        setCountdown(String(COUNTDOWN_BEATS - beatNow));
      } else if (beatNow < firstNoteBeat - 2) {
        // 倒数结束后到第一个音符前：显示「准备」
        setCountdown('准备');
      } else {
        setCountdown('');
      }
    }

    // ---- 本课是否结束 ----
    const lastHit = lessonNotes.length
      ? lessonNotes[lessonNotes.length - 1].hitTime
      : 0;
    const allJudged = judgedThisLesson >= lessonNotes.length;
    const passedTime = elapsed > lastHit + JUDGE_WINDOWS.good + 500;

    if (allJudged && passedTime) {
      showLessonResult(hitsThisLesson >= lesson.passNeed);
    }
  }

  /** 鼓点音：短促的「咚」 */
  function playDrumBeat(accent) {
    if (typeof blip !== 'function') return;
    if (accent) {
      blip(160, 0.10, 0.35, 'sine', { slideTo: 90 });
    } else {
      blip(320, 0.05, 0.18, 'square');
    }
  }

  // -------------------------------------------------------------------------
  // HUD
  // -------------------------------------------------------------------------
  function el(id) { return document.getElementById(id); }

  function updateTutorialHud() {
    const lesson = LESSONS[lessonIndex];
    if (!lesson) return;

    const box = el('tutorial-hud');
    if (box) box.hidden = false;

    const title = el('tut-title');
    if (title) title.textContent = lesson.title;

    const desc = el('tut-desc');
    if (desc) desc.innerHTML = lesson.desc;

    const tip = el('tut-tip');
    if (tip) tip.textContent = lesson.tip || '';

    const prog = el('tut-progress');
    if (prog) {
      prog.textContent = `本课进度：${hitsThisLesson} / ${lesson.passNeed}`;
    }

    const dots = el('tut-dots');
    if (dots) {
      dots.innerHTML = LESSONS.map((_, i) => {
        const cls = i < lessonIndex ? 'done' : (i === lessonIndex ? 'now' : '');
        return `<span class="tut-dot ${cls}"></span>`;
      }).join('');
    }
  }

  /**
   * 给 HUD 上的「跳过 / 退出」按钮绑定事件。
   * 只绑一次（在 start() 里调用），避免每次切课重复绑定。
   */
  let hudButtonsBound = false;
  function bindHudButtons() {
    if (hudButtonsBound) return;
    hudButtonsBound = true;

    const skipBtn = el('tut-hud-skip');
    if (skipBtn) {
      skipBtn.addEventListener('click', () => {
        if (!active) return;
        paused = false;
        next();
      });
    }

    const exitBtn = el('tut-hud-exit');
    if (exitBtn) {
      exitBtn.addEventListener('click', () => {
        if (!active) return;
        exit();
        hide('game');
        show('menu');
      });
    }
  }

  function setCountdown(text) {
    const c = el('tut-countdown');
    if (!c) return;
    c.textContent = text;
    c.hidden = !text;
  }

  /** 隐藏结果卡片 */
  function hideResultCard() {
    resultShown = false;
    const card = el('tut-result');
    if (card) card.hidden = true;
  }

  /** 显示本课结果卡片 */
  function showLessonResult(pass) {
    if (resultShown) return;      // 防止每帧重复弹
    resultShown = true;

    const lesson = LESSONS[lessonIndex];
    const card = el('tut-result');
    if (!card) return;

    const isLast = lessonIndex + 1 >= LESSONS.length;
    const nextLabel = isLast ? '完成教程' : '下一课 →';

    card.innerHTML = pass
      ? `<h3 class="tut-ok">✓ 通过</h3>
         <p>${lesson.title} 完成！</p>
         <button id="tut-next" class="tut-btn-primary">${nextLabel}</button>`
      : `<h3 class="tut-fail">再试一次</h3>
         <p>你完成了 ${hitsThisLesson} / ${lesson.passNeed}。<br>
            别急，动作慢一点、干脆一点会更容易判到。</p>
         <div class="tut-btn-row">
           <button id="tut-retry" class="tut-btn-primary">重试本课</button>
           <button id="tut-skip" class="tut-btn-ghost">跳过本课 →</button>
         </div>`;

    card.hidden = false;

    // 暂停游戏循环，避免音符继续跑
    paused = true;
    setCountdown('');

    bindCardButton('tut-next', () => {
      paused = false;
      next();
    });
    bindCardButton('tut-retry', () => {
      paused = false;
      retry();
    });
    bindCardButton('tut-skip', () => {
      paused = false;
      next();          // 跳过 = 直接进下一课
    });
  }

  /** 结果卡片上的按钮绑定（每次重建卡片都要重新绑） */
  function bindCardButton(id, fn) {
    const btn = el(id);
    if (btn) btn.addEventListener('click', fn, { once: true });
  }

  /** 全部完成后的结算卡片 */
  function showTutorialEnd() {
    const card = el('tut-result');
    if (!card) return;
    card.innerHTML = `
      <h3 class="tut-ok">教程完成</h3>
      <p>你已经掌握了单点、长按、双压、滑动、触摸五种操作。<br>
         现在去正式曲目试试吧！</p>
      <button id="tut-finish">返回主菜单</button>`;
    card.hidden = false;

    const btn = el('tut-finish');
    if (btn) {
      btn.addEventListener('click', () => {
        card.hidden = true;
        exit();
        hide('game');
        show('menu');
      }, { once: true });
    }
  }

  function hideTutorialHud() {
    const box = el('tutorial-hud');
    if (box) box.hidden = true;
    const card = el('tut-result');
    if (card) card.hidden = true;
    setCountdown('');
  }

  // -------------------------------------------------------------------------
  // 对外接口
  // -------------------------------------------------------------------------
  return {
    start, exit, retry, next,
    update, onNoteJudged,
    isActive: () => active,
    isFinished: () => finished,
    currentLesson: () => LESSONS[lessonIndex],
    lessonCount: LESSONS.length,
    hideHud: hideTutorialHud,
  };
})();
