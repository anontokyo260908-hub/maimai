/**
 * 互动教程
 * ---------------------------------------------------------------------------
 * 参考 SEGA 官方玩法说明（maimai DX International ver. — Basic Gameplay）：
 *   · 圆圈从画面中心向外飞，越过判定线时按下
 *   · 同一时刻出现两个圆圈时会变成【黄色】，要同时按 ← 双压的黄色由来
 *   · HOLD 按住到结束
 *   · SLIDE 接住星星后沿箭头方向拖动
 *   · TOUCH 在目标完全闭合时触碰
 *   · BREAK 发光、分数更高
 *   · 达成率 80% 以上才算过关
 * 文档：https://maimai.sega.com/play/howto/
 *
 * 本教程的设计：
 *   没有音乐，只有鼓点。每课分两个阶段：
 *     ① 讲解 —— 文字逐条淡入轮播（配合动效），让你看清这一课要做什么
 *     ② 练习 —— 3 2 1 倒数后出音符，打够数量才进下一课
 *
 * 实现原则：复用游戏本体的音符/判定/手势系统，
 * 只替换「时间来源」和「谱面内容」，保证教程手感 = 实战手感。
 */

const Tutorial = (function () {
  'use strict';

  // -------------------------------------------------------------------------
  // 节奏与时间常量
  // -------------------------------------------------------------------------
  const BPM = 120;
  const BEAT_MS = 60000 / BPM;      // 一拍 500ms
  const TIP_MS = 3200;              // 每条讲解文字停留时长（加长，读得完）
  const OPENING_MS = 2000;          // 进入教程后先静默这么久，再开始讲解
  const COUNTDOWN_MS = 3000;        // 倒数 3 秒（3 → 2 → 1）
  const GREETING_TIPS = 2;          // 每课开头有几条「寒暄语不该配鼓点」

  // 重拍规则：每 4 拍一个重音，音符只在重拍出现。
  //   0嗒 1嗒 2嗒 [3咚] | 4嗒 5嗒 6嗒 [7咚] | ...
  // 这样和延迟校准、正式游玩的节奏感一致。
  function isAccentBeat(beat) {
    return beat % 4 === 3;
  }

  // 第一个音符放在第一个重拍的【前一个重拍对齐位置】，
  // 也就是给玩家 4 拍熟悉节奏后，从第 3 拍的重音开始。
  const FIRST_NOTE_BEAT = 3;        // 第 3 拍是第一个重音

  // 教程音符统一放在圆盘【最下面两个键】，因为：
  //   · 手在画面下方，抬起来打得顺，识别也更稳
  //   · 上方需要抬手到脸部高度，摄像头容易只拍到半个手掌
  // 角度索引：0=正上，2=右，3=右下，4=正下，5=左下，6=左
  const BTN_RIGHT = 3;              // 右下
  const BTN_LEFT = 5;               // 左下

  // -------------------------------------------------------------------------
  // 课程定义
  // -------------------------------------------------------------------------
  // tips     讲解阶段逐条显示的文字
  // passNeed 本课至少打中几个才算通过
  // pattern  练习音符，beat 是「相对练习开始」的拍数
  const LESSONS = [
    {
      id: 'tap',
      title: '第一课 · 单点 TAP',
      icon: '●',
      tint: '#ff3b6b',
      desc: '音符压到判定点时捏合',
      short: '单点',
      tips: [
        '欢迎来到 <b>maimai 手势音乐游戏</b>！',
        '跟着接下来的教程，进入 maimai 的世界吧',
        '音符会从屏幕<b>中心</b>，朝<b>判定点</b>飞过来',
        '当它正好压在判定点上的那一刻，手掌<b>捏合</b>',
        '捏合 = <b>拇指尖</b>碰到<b>食指尖</b>，像捏住一粒米',
      ],
      passNeed: 4,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0,  type: 'tap', angle: BTN_RIGHT },
        { beat: FIRST_NOTE_BEAT + 4,  type: 'tap', angle: BTN_LEFT },
        { beat: FIRST_NOTE_BEAT + 8,  type: 'tap', angle: BTN_RIGHT },
        { beat: FIRST_NOTE_BEAT + 12, type: 'tap', angle: BTN_LEFT },
      ],
    },
    {
      id: 'hold',
      title: '第二课 · 长按 HOLD',
      icon: '▬',
      tint: '#ffd54a',
      desc: '捏住不放，一直跟到尾巴',
      short: '长按',
      tips: [
        '<b>黄色长条</b>是长按音符',
        '头部压到判定点时<b>捏合</b>，<b>不要松手</b>',
        '一直捏到尾巴也走过去，才算完成',
      ],
      passNeed: 4,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0,  type: 'hold', angle: BTN_RIGHT, beats: 1 },
        { beat: FIRST_NOTE_BEAT + 4,  type: 'hold', angle: BTN_LEFT, beats: 1 },
        { beat: FIRST_NOTE_BEAT + 8,  type: 'hold', angle: BTN_RIGHT, beats: 1.5 },
        { beat: FIRST_NOTE_BEAT + 12, type: 'hold', angle: BTN_LEFT, beats: 1 },
      ],
    },
    {
      id: 'double',
      title: '第三课 · 双压 DOUBLE',
      icon: '●●',
      tint: '#ffd54a',
      desc: '两只手同时捏合两个判定点',
      short: '双压',
      tips: [
        '两个判定点会在<b>同一时刻</b>出音符',
        '这时圆圈会变成<b>黄色</b>，中间还有一条连线',
        '两只手在判定点上<b>同时捏合</b>，即为成功',
      ],
      passNeed: 4,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0,  type: 'tap', angle: BTN_RIGHT, double: BTN_LEFT },
        { beat: FIRST_NOTE_BEAT + 4,  type: 'tap', angle: BTN_LEFT, double: BTN_RIGHT },
        { beat: FIRST_NOTE_BEAT + 8,  type: 'tap', angle: BTN_RIGHT, double: BTN_LEFT },
        { beat: FIRST_NOTE_BEAT + 12, type: 'tap', angle: BTN_LEFT, double: BTN_RIGHT },
      ],
    },
    {
      id: 'slide',
      title: '第四课 · 滑动 SLIDE',
      icon: '★',
      tint: '#ffd54a',
      desc: '用手指顺着箭头划过星星',
      short: '滑动',
      tips: [
        '星星有首尾，会滑向箭头方向',
        '<b>用手指</b>顺着箭头划过它就行',
      ],
      passNeed: 4,
      pattern: [
        { beat: FIRST_NOTE_BEAT + 0,  type: 'slide', from: BTN_RIGHT, to: BTN_LEFT },
        { beat: FIRST_NOTE_BEAT + 4,  type: 'slide', from: BTN_LEFT, to: BTN_RIGHT },
        { beat: FIRST_NOTE_BEAT + 8,  type: 'slide', from: BTN_RIGHT, to: BTN_LEFT },
        { beat: FIRST_NOTE_BEAT + 12, type: 'slide', from: BTN_LEFT, to: BTN_RIGHT },
      ],
    },
    {
      id: 'touch',
      title: '第五课 · 触摸 TOUCH',
      icon: '▢',
      tint: '#00d4ff',
      desc: '用手掌盖住内侧的高亮箭头',
      short: '触摸',
      tips: [
        '圆盘<b>内侧</b>会出现<b>高亮黄色箭头</b>',
        '在<b>箭头</b>即将<b>抵达中心</b>时，用<b>手掌</b>盖住它',
      ],
      passNeed: 4,
      pattern: [
        // 只放在 B 区（内圈那 8 个六边形格子）。
        //
        // 内屏的格子形状并不统一：B 区是六边形，D 区（四角）和 E 区（四边）
        // 是方块。方块格子比六边形显眼得多，教程里混着出会让玩家以为
        // 「触摸还分两种形状」，反而不好认。所以统一用六边形。
        //
        // 角度（B 区按顺时针，1=正上）：3=右、5=下、7=左、1=上 ——
        // 走一圈「右 → 下 → 左 → 上」，两次落在右手边、两次落在左手边，
        // 站位不用挪。
        { beat: FIRST_NOTE_BEAT + 0,  type: 'touch', zone: 'B', zi: 3, angle: BTN_RIGHT },
        { beat: FIRST_NOTE_BEAT + 4,  type: 'touch', zone: 'B', zi: 5, angle: BTN_LEFT },
        { beat: FIRST_NOTE_BEAT + 8,  type: 'touch', zone: 'B', zi: 7, angle: BTN_RIGHT },
        { beat: FIRST_NOTE_BEAT + 12, type: 'touch', zone: 'B', zi: 1, angle: BTN_LEFT },
      ],
    },
  ];


  // -------------------------------------------------------------------------
  // 状态
  // -------------------------------------------------------------------------
  let active = false;
  let finished = false;
  let lessonIndex = 0;

  let introMs = 0;            // 本课讲解阶段总时长
  let tipIndex = -1;          // 当前显示到第几条讲解
  let lastRenderedTipLesson = -1;  // updateTutorialHud 上次清空文字时的课号
  let lastCountdownNum = -1;  // 上一次显示的倒数字

  let lessonNotes = [];
  let hitsThisLesson = 0;
  let judgedThisLesson = 0;

  let lastBeat = -1;
  let lastIntroBeat = -1;   // 讲解阶段的节拍计数（和练习阶段分开，避免串拍）
  let resultShown = false;
  let hudButtonsBound = false;

  // -------------------------------------------------------------------------
  // 音符构建
  // -------------------------------------------------------------------------
  /**
   * 把 pattern 转成游戏内部的音符数组。
   * hitTime 会加上 introMs 偏移，这样音符正好在讲解和倒数结束后才出现。
   */
  function buildLessonNotes(lesson) {
    const out = [];

    for (const item of lesson.pattern) {
      const hitTime = introMs + item.beat * BEAT_MS;

      if (item.type === 'tap') {
        out.push({
          type: 'tap', angle: item.angle, targetAngle: item.angle,
          hitTime, judged: false,
          isDouble: item.double !== undefined,
          doubleGroup: item.double !== undefined ? hitTime : undefined,
        });
        if (item.double !== undefined) {
          out.push({
            type: 'tap', angle: item.double, targetAngle: item.double,
            hitTime, judged: false,
            isDouble: true, doubleGroup: hitTime,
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
          hitTime,
          // 首判 + 尾判 两段式（和正式游玩保持一致）
          tailTime: hitTime + starTravelTime(),
          headJudged: false,
          tailJudged: false,
          sliding: false,
          slideGrade: null,
          judged: false,
        });
      } else if (item.type === 'touch') {
        out.push({
          type: 'touch', zone: item.zone, zoneIndex: item.zi,
          angle: item.angle, targetAngle: item.angle,
          isHold: false, hitTime, touching: false, judged: false,
        });
      }
    }

    out.sort((a, b) => a.hitTime - b.hitTime);
    return out;
  }

  // -------------------------------------------------------------------------
  // 流程
  // -------------------------------------------------------------------------
  /**
   * 开始教程。
   * @param {number} fromIndex 从第几课开始（0 起）。默认 0 = 第一课。
   *
   * 支持指定起始课，是因为课程目录允许直接点进任意一课 ——
   * 玩家想复习滑动，不该被迫从单点重新打一遍。
   */
  function start(fromIndex) {
    active = true;
    finished = false;
    paused = false;
    const from = Number.isFinite(fromIndex) ? fromIndex : 0;
    lessonIndex = Math.max(0, Math.min(from, LESSONS.length - 1));
    bindHudButtons();
    renderCatalogs();
    startLesson(lessonIndex);
  }

  function startLesson(idx) {
    lessonIndex = Math.max(0, Math.min(idx, LESSONS.length - 1));
    const lesson = LESSONS[lessonIndex];

    // 讲解时长 = 每条提示的停留时间 + 倒数
    introMs = OPENING_MS + lesson.tips.length * TIP_MS + COUNTDOWN_MS;

    lessonNotes = buildLessonNotes(lesson);
    hitsThisLesson = 0;
    judgedThisLesson = 0;
    lastBeat = -1;
    tipIndex = -1;
    lastRenderedTipLesson = -1;
    lastCountdownNum = -1;
    resultShown = false;
    lastDemoHitCycle = -1;
    lastIntroBeat = -1;   // 每课重新开始数拍

    // 演示状态也要归零。这些变量挂在模块上、跨课存活：
    // 上一课停在「按住中」就进下一课的话，demoHoldTicking 还是 true，
    // 第一轮演示会莫名其妙地一直在 tick，而首判特效却不放。
    lastDemoCycle = -1;
    demoHeadHit = false;
    demoTailHit = false;
    demoHoldTicking = false;
    lastHoldDemoTick = 0;
    demoHitSlotCycle = -1;
    demoHitSlots.clear();
    if (typeof HitFX !== 'undefined') HitFX.clear();

    // 时间基准交给 game.js：rawTimeMs() 在教程模式下返回 millis() - tutorialStartWall
    tutorialStartWall = millis();

    chartNotes = lessonNotes.map((n) => ({ ...n }));
    spawnCursor = 0;
    notes = [];

    judgeCounts = { perfect: 0, great: 0, good: 0, miss: 0 };
    score = 0;
    combo = 0;
    maxCombo = 0;

    hideResultCard();
    updateTutorialHud();
    setCountdown('');
    console.log('[教程] 开始第 ' + (lessonIndex + 1) + ' 课：' + lesson.title +
      '（讲解 ' + (introMs / 1000).toFixed(1) + 's）');
  }

  function retry() { startLesson(lessonIndex); }

  /**
   * 跳到第 idx 课。
   * 和 next()/retry() 的区别：它会先解掉「结果卡片」造成的暂停，
   * 否则从结算界面点目录跳课，时间轴还冻着，新课一进去就不动。
   */
  function jumpTo(idx) {
    const i = Math.max(0, Math.min(Number(idx) || 0, LESSONS.length - 1));
    paused = false;
    setCatalogOpen(false);
    if (!active) {
      // 从菜单直接跳课：走完整启动流程（切屏、摄像头、HUD）
      if (typeof startTutorial === 'function') startTutorial(i);
      return;
    }
    startLesson(i);
  }

  function next() {
    if (lessonIndex + 1 >= LESSONS.length) { complete(); return; }
    startLesson(lessonIndex + 1);
  }

  function complete() {
    finished = true;
    // 这里【不要】把 active 设为 false。
    //
    // isTutorialMode() 判的就是 active：一旦置 false，渲染下一帧就切回正式游玩
    // （曲绘背景 + 圆盘曲绘 + 歌曲结束检查），玩家点完最后一课会看到画面「跳」一下。
    // 教程结束卡片要留在教程场景里，所以 active 交给 exit() 去关。
    // update() / drawDemo() 都会因为 resultShown 提前返回，不会继续推进课程。
    chartNotes = [];
    notes = [];
    chartNeedsReload = true;
    showTutorialEnd();
  }

  function exit() {
    active = false;
    finished = false;
    chartNotes = [];
    notes = [];
    paused = false;
    // 清掉状态标记，避免退出后 combo 还保持半透明
    document.body.classList.remove('counting-down');
    document.body.classList.remove('tip-showing');
    // 关键：教程把 chartNotes 换成了课程音符，退出时必须标记，
    // 否则回到正式游戏后谱面是空的（音符一个都不出）。
    chartNeedsReload = true;
    setCatalogOpen(false);
    // 恢复完成度框和暂停按钮
    if (typeof setTutorialChrome === 'function') setTutorialChrome(false);
    hideTutorialHud();
  }

  // -------------------------------------------------------------------------
  // 判定回调
  // -------------------------------------------------------------------------
  /**
   * 本课一共会产生多少次判定。
   * 现在所有音符（含 slide）都只判一次。
   */
  function totalJudgements() {
    return lessonNotes.length;
  }

  function onNoteJudged(kind) {
    if (!active) return;
    judgedThisLesson++;
    if (kind !== 'miss') hitsThisLesson++;
    updateTutorialHud();
  }

  // -------------------------------------------------------------------------
  // 每帧
  // -------------------------------------------------------------------------
  function update() {
    if (!active || resultShown) return;

    const lesson = LESSONS[lessonIndex];
    const elapsed = chartTimeMs();

    // ---------- 阶段一：讲解 ----------
    if (elapsed < introMs) {
      updateIntro(elapsed, lesson);
      return;
    }

    // ---------- 阶段二：练习 ----------
    setCountdown('');
    // 讲解文字已经退出 → combo 恢复正常亮度
    document.body.classList.remove('tip-showing');

    // 练习阶段的鼓点：按拍推进
    const practiceElapsed = elapsed - introMs;
    const beatNow = Math.floor(practiceElapsed / BEAT_MS);
    if (beatNow !== lastBeat) {
      lastBeat = beatNow;
      playDrumBeat(isAccentBeat(beatNow));
    }

    // 本课是否结束
    // 注意：slide 是「首判 + 尾判」两段，一个音符会产生 2 次判定，
    // 所以要按「总判定次数」比，不能拿音符个数比。
    const lastNote = lessonNotes[lessonNotes.length - 1];
    const lastEnd = lastNote
      ? Math.max(lastNote.hitTime, lastNote.tailTime || 0)
      : introMs;
    const allJudged = judgedThisLesson >= totalJudgements();
    const passedTime = elapsed > lastEnd + JUDGE_WINDOWS.good + 600;

    if (allJudged && passedTime) {
      showLessonResult(hitsThisLesson >= lesson.passNeed);
    }
  }

  /** 讲解阶段：轮播文字 + 倒数 */

  /**
   * 本课的寒暄条数。这期间不打鼓点、不演示，让玩家安静读完欢迎语。
   *
   * 取 min(2, 条数-1)：至少留一条「正式讲解」，否则像滑动/触摸这种只有
   * 两条提示的课，寒暄就把整个讲解期吃光了 —— 鼓点被压到只剩倒数那 3 秒，
   * 演示连一个完整循环都跑不完。
   */
  function greetTips(lesson) {
    return Math.min(GREETING_TIPS, Math.max(0, lesson.tips.length - 1));
  }

  /**
   * 本课「拍子网格」的起点（ms）。
   *
   * 鼓点和演示动画都必须以它为基准。之前演示用的是「教程第 0ms」，
   * 而鼓点从寒暄结束才开始，两个网格差了一个非整拍的偏移，
   * 于是演示的命中瞬间永远落在两拍中间 —— 听起来就是「演示没有拍子」。
   */
  function drumOriginMs(lesson) {
    return OPENING_MS + greetTips(lesson) * TIP_MS;
  }

  function updateIntro(elapsed, lesson) {
    // ---- ① 开场静默 ----
    if (elapsed < OPENING_MS) {
      setCountdown('');
      return;
    }

    const talkElapsed = elapsed - OPENING_MS;
    const tipsMs = lesson.tips.length * TIP_MS;

    // ---- ② 寒暄期：只显示文字，不开始教程 ----
    //
    // 前 GREETING_TIPS 条是欢迎语。这期间：
    //   · 不放鼓点（节奏还没开始）
    //   · 不显示倒计时
    //   · 音符本来也不会出现（hitTime 远在后面）
    // 让玩家安静读完欢迎语，再进入正式教学。
    const greetMs = greetTips(lesson) * TIP_MS;
    if (talkElapsed < greetMs) {
      const idx = Math.min(greetTips(lesson) - 1, Math.floor(talkElapsed / TIP_MS));
      if (idx !== tipIndex) {
        tipIndex = idx;
        showTip(lesson.tips[idx], idx, lesson.tips.length);
      }
      setCountdown('');
      lastCountdownNum = -1;
      lastIntroBeat = -1;
      return;
    }

    // ---- ③ 正式讲解：从寒暄之后开始打拍 ----
    const teachElapsed = talkElapsed - greetMs;
    const teachMs = tipsMs - greetMs;

    if (teachElapsed < teachMs + COUNTDOWN_MS) {
      const introBeat = Math.floor(teachElapsed / BEAT_MS);
      if (introBeat !== lastIntroBeat) {
        lastIntroBeat = introBeat;
        playDrumBeat(isAccentBeat(introBeat));
      }
    }

    if (talkElapsed < tipsMs) {
      const idx = Math.min(lesson.tips.length - 1, Math.floor(talkElapsed / TIP_MS));
      if (idx !== tipIndex) {
        tipIndex = idx;
        showTip(lesson.tips[idx], idx, lesson.tips.length);
      }
      setCountdown('');
      lastCountdownNum = -1;
      return;
    }

    // ---- ④ 倒数 ----
    const cdElapsed = talkElapsed - tipsMs;
    const num = Math.ceil((COUNTDOWN_MS - cdElapsed) / 1000);
    if (num !== lastCountdownNum && num >= 1 && num <= 3) {
      lastCountdownNum = num;
      setCountdown(String(num));
      if (tipIndex !== lesson.tips.length - 1) {
        tipIndex = lesson.tips.length - 1;
        showTip(lesson.tips[tipIndex], tipIndex, lesson.tips.length);
      }
    }
  }

  /** 显示一条讲解文字（带淡入动效） */
  function showTip(text, idx, total) {
    const el0 = el('tut-desc');
    if (!el0) return;
    el0.innerHTML = text;
    // 重启 CSS 动画：先移除再强制回流再加回
    el0.classList.remove('tip-anim');
    void el0.offsetWidth;
    el0.classList.add('tip-anim');

    // 讲解文字在显示 → combo 减淡（只改透明度，不改位置）
    document.body.classList.add('tip-showing');

    const counter = el('tut-tip-count');
    if (counter) counter.textContent = `${idx + 1} / ${total}`;
  }

  /**
   * 教程鼓点。
   *
   * 每拍都有声音（用来数拍子），每 4 拍一次重音（音符出现在这里）。
   * 和延迟校准的节奏保持一致，玩家学到的节奏感是统一的。
   */
  function playDrumBeat(accent) {
    if (typeof blip !== 'function') return;
    if (accent) {
      // 重音：清脆的「咚」
      blip(1600, 0.10, 0.44, 'sine', { slideTo: 900 });
      blip(120, 0.12, 0.36, 'sine', { slideTo: 65 });
    } else {
      // 弱拍：轻「嗒」
      blip(1100, 0.05, 0.18, 'square');
    }
  }

  // -------------------------------------------------------------------------
  // 演示动画（讲解阶段用）
  // -------------------------------------------------------------------------
  /**
   * 在圆盘上循环演示本课的音符，让玩家「先看一遍」再动手。
   *
   * 做法：用一个独立的演示时钟 demoClock（从讲解开始算），
   * 每 DEMO_CYCLE 毫秒跑一个完整演示：
   *   0%  音符从圆心出现
   *   0~65% 向外飞向判定点
   *   65%  正好压在判定线上 → 触发一次打击特效（演示「该在这里打」）
   *   65~100% 越过判定线继续飞出并淡出
   *
   * 注意：演示只画，不参与判定，所以不会误判。
   */
  // 演示循环必须和节拍对齐，否则演示的「命中瞬间」和鼓点重拍错开，
  // 两套声音叠在一起就是杂音（之前 2200ms 对不上 500ms 的拍）。
  //
  // 现在：2000ms = 4 拍 = 一个完整的「嗒嗒嗒咚」循环，
  // 命中点放在 3/4 处 = 第 4 拍 = 正好是重拍「咚」。
  const DEMO_CYCLE = BEAT_MS * 4;   // 2000ms
  const DEMO_HIT_AT = 0.75;         // 第 4 拍（重拍）命中

  function drawDemo() {
    // 每帧先清掉上一帧的注入，只有 touch 演示才重新设置
    window.__touchDemoHot = null;
    if (!active || resultShown) return;

    const elapsed = chartTimeMs();
    // 只在讲解阶段演示
    if (elapsed >= introMs) return;

    const lesson = LESSONS[lessonIndex];

    // ---- 演示必须踩在鼓点上 ----
    //
    // 鼓点从「寒暄结束」那一刻才开始（见 updateIntro）。如果演示时钟从
    // 教程第 0ms 起算，两个网格就差了一个非整拍的偏移，演示的命中瞬间
    // 落在两拍中间 —— 玩家看到动画在动、却听不到对应的「咚」，
    // 主观感受就是「这个演示没有拍子」。所以两者共用同一个起点。
    const beatElapsed = elapsed - drumOriginMs(lesson);
    if (beatElapsed < 0) return;   // 鼓点还没开始：只放文字，不演示

    // skip 类：演示全部音符类型？这里只演示本课的主音符
    const kind = lesson.id;
    const phase = (beatElapsed % DEMO_CYCLE) / DEMO_CYCLE;

    // 每轮循环开始时重置「首判/尾判已触发」标记，
    // 否则第二轮开始就不会再放特效了
    const cycleIdx = Math.floor(beatElapsed / DEMO_CYCLE);
    if (cycleIdx !== lastDemoCycle) {
      lastDemoCycle = cycleIdx;
      demoHeadHit = false;
      demoTailHit = false;
      demoHoldTicking = false;
      lastHoldDemoTick = 0;
    }

    // 演示位置和实际练习保持一致：底部右侧那个键
    const angleIdx = BTN_RIGHT;
    const ang = angleIdx * TWO_PI / 8 - PI / 2 + ROTATION_OFFSET;
    const dx = cos(ang);
    const dy = sin(ang);

    const baseX = centerX;
    const baseY = centerY;

    push();

    if (kind === 'touch') {
      // 触摸演示：和正式游玩完全同一套画法（四个箭头 + 中心圆）。
      const touchItem = (lesson.pattern || []).find((it) => it.type === 'touch')
        || { zone: 'B', zi: 3 };
      const pos = touchZonePosition(touchItem.zone, touchItem.zi);
      const px = pos.x;
      const py = pos.y;

      // 演示时间轴：phase 0 → 1，到 DEMO_HIT_AT 时箭头贴到中心圆
      const pIn = constrain(phase / DEMO_HIT_AT, 0, 1);
      const atHit = abs(phase - DEMO_HIT_AT) < 0.06;

      // ★ 关键：把「当前演示的格子 + 进度」注入给 drawTouchZoneGrid，
      //   让它也高亮这一格。
      //   教程讲解阶段 notes 是空的，格子底纹不知道有音符要来，
      //   所以之前演示时格子不会变黄。
      window.__touchDemoHot = {
        key: (touchItem.zone || 'B').toUpperCase() + (touchItem.zi || 1),
        progress: pIn,
      };

      const spread = lerp(TOUCH_ARROW_SPREAD_MAX, TOUCH_ARROW_SPREAD_MIN, pIn);
      const arrowLen = lerp(TOUCH_ARROW_LEN_MAX, TOUCH_ARROW_LEN_MIN, pIn);
      // 和正式游玩一致：黄色（TOUCH_COLOR），高亮时白色
      const col = atHit ? color(255, 255, 255) : color(TOUCH_COLOR);
      const pulse = 0.5 + 0.5 * sin(elapsed / 90);

      push();
      translate(px, py);

      // ---- 中心圆 ----
      noFill();
      stroke(col);
      strokeWeight(atHit ? 6 : 4.2);
      circle(0, 0, TOUCH_CORE_R * 2);

      if (atHit) {
        noStroke();
        fill(color(255, 255, 255, 120 + 80 * pulse));
        circle(0, 0, TOUCH_CORE_R * 1.3);
      }

      // ---- 四个箭头 ----
      noFill();
      stroke(col);
      strokeWeight(atHit ? 5.4 : 3.8);
      for (let k = 0; k < 4; k++) {
        const a = k * PI / 2 - PI / 2;
        const ux = Math.cos(a), uy = Math.sin(a);
        const nx = -uy, ny = ux;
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

      if (atHit) {
        // 高亮时：更粗的扩散圈 + 外层光晕，让「就是现在」非常明显
        noFill();
        stroke(color(255, 255, 255, 130 + 110 * pulse));
        strokeWeight(3.4);
        circle(0, 0, (TOUCH_CORE_R + 26 + 14 * pulse) * 2);

        stroke(color(255, 213, 74, 70 + 60 * pulse));
        strokeWeight(2);
        circle(0, 0, (TOUCH_CORE_R + 40 + 18 * pulse) * 2);
      }

      pop();

      // 重合时放一次特效
      if (atHit && !demoHeadHit) {
        demoHeadHit = true;
        if (typeof HitFX !== 'undefined') HitFX.spawn(px, py, 'perfect');
        // 星星演示的相位不保证落在重拍上，所以不放打击音
      }

      pop();
      return;
    }

    if (kind === 'slide') {
      // 滑动演示：和正式游玩完全同一套画法 ——
      // 星星和提示圈同时出现，圈收到「和星星外沿一样大」的那一刻星星才出发。
      const fromI = BTN_RIGHT;
      const toI = BTN_LEFT;

      const startPt = polarPosition(BTN_RIGHT, judgeRadius);
      const endPt = polarPosition(BTN_LEFT, judgeRadius);

      // ---- 箭头轨道（复用正式游玩的 drawSlideArrows，保证表现一致）----
      drawSlideArrows(fromI, toI, { alpha: 1, weight: 6, count: 5, armLen: 16 });

      // ---- 起点提示圈：一边出现一边收缩，收到和星星外沿重合 ----
      const ringP = constrain(phase / DEMO_HIT_AT, 0, 1);
      if (phase < DEMO_HIT_AT) {
        const ringDia = lerp(96, 52, ringP);
        noFill();
        stroke(color(255, 213, 74, 140 + 115 * ringP));
        strokeWeight(2.5 + 2.5 * ringP);
        circle(startPt.x, startPt.y, ringDia);

        if (ringP > 0.82) {
          const urg = constrain((ringP - 0.82) / 0.18, 0, 1);
          stroke(color(255, 255, 255, 190 * urg));
          strokeWeight(2);
          circle(startPt.x, startPt.y, ringDia + 10 + 8 * urg);
        }
      }

      // ---- 终点：后段亮起来，表示「要滑到这里」----
      if (phase > 0.45) {
        const pulse = 0.5 + 0.5 * sin(elapsed / 90);
        noFill();
        stroke(color(255, 213, 74, 170 + 85 * pulse));
        strokeWeight(3.5);
        circle(endPt.x, endPt.y, 44 + 12 * pulse);
      }

      // ---- 星星：先在起点等着，圈重合之后才沿弧线滑到终点 ----
      const moveP = constrain((phase - DEMO_HIT_AT) / (1 - DEMO_HIT_AT), 0, 1);
      const idx = fromI + (toI - fromI) * moveP;
      const a2 = idx * TWO_PI / 8 - PI / 2 + ROTATION_OFFSET;
      const sx = baseX + cos(a2) * judgeRadius;
      const sy = baseY + sin(a2) * judgeRadius;

      // 星星自转；抵达终点后淡出，循环回起点时不会硬跳
      const rot = (elapsed / 620) % TWO_PI;
      const starAlpha = phase > 0.94
        ? constrain(1 - (phase - 0.94) / 0.06, 0, 1)
        : 1;

      drawStar(sx, sy, 26, 11, { rot, alpha: starAlpha });

      maybeDemoHit(phase, sx, sy);
      pop();
      return;
    }

    if (kind === 'hold') {
      // 长按演示：完整演示「头部压线 → 按住 → 带子外走 → 尾部压线结算」
      //
      // 时间轴（phase 0~1）：
      //   0    ~ 65%   头部从圆心飞向判定圈
      //   65%          头部压线（首判点，放一次打击特效）
      //   65%  ~ 85%   按住，整条带子继续外走，尾部靠近判定圈
      //   85%          尾部压线（尾判点，再放一次特效）
      //   85%  ~ 100%  整体淡出
      const travel = 2000;
      const durMs = 700;                        // 演示用的持续时长
      const lenRatio = durMs / travel;          // 长条长度（以 R 为单位）
      const lenPx = lenRatio * judgeRadius;

      // 头部进度：0 → 1 飞到判定圈，之后 1 → 1+lenRatio 继续外走
      let headP;
      // 首判点必须落在 DEMO_HIT_AT（= 第 4 拍的重音）上，和鼓点的「咚」对齐。
      // 原来写的是 0.65，早了半拍，所以长按演示听起来完全没有节奏。
      const HEAD_AT = DEMO_HIT_AT;              // 头部压线 = 重拍
      const TAIL_AT = 0.92;                     // 尾部压线：留出一段按住时间

      if (phase < HEAD_AT) {
        headP = phase / HEAD_AT;                 // 0 → 1
      } else {
        // 65%~85% 之间走到 1+lenRatio；之后保持
        const k = constrain((phase - HEAD_AT) / (TAIL_AT - HEAD_AT), 0, 1);
        headP = 1 + lenRatio * k;
      }

      const headR = headP * judgeRadius;
      const tailR = max(0, headR - lenPx);

      const head = polarPosition(angleIdx, headR);
      const tail = polarPosition(angleIdx, tailR);

      // 过了首判点就算「按住中」
      const holding = phase >= HEAD_AT;
      // 整体透明度：尾部压线后淡出
      const fade = phase > TAIL_AT ? constrain(1 - (phase - TAIL_AT) / 0.15, 0, 1) : 1;

      // ---- 长条本体 ----
      strokeCap(ROUND);
      stroke(color(255, 213, 74, (holding ? 225 : 165) * fade));
      strokeWeight(24);
      line(tail.x, tail.y, head.x, head.y);

      // ---- 头部圆圈（首判点）----
      noFill();
      stroke(color(255, 213, 74, 255 * fade));
      strokeWeight(6);
      circle(head.x, head.y, 34);

      // ---- 尾部圆圈（尾判点）----
      // 这是之前漏掉的：原版 HOLD 有两个头，尾部也是要画出来的
      if (tailR > 0) {
        // 尾部还没到判定圈时正常画；接近判定圈时高亮
        const tailNearRing = tailR > judgeRadius * 0.85;
        if (tailNearRing) {
          const tw = 0.5 + 0.5 * sin(elapsed / 70);
          noFill();
          stroke(color(255, 255, 255, (120 + 100 * tw) * fade));
          strokeWeight(3);
          circle(tail.x, tail.y, 34 + 12 * tw);
        }
        noFill();
        stroke(color(255, 213, 74, 255 * fade));
        strokeWeight(6);
        circle(tail.x, tail.y, 34);
      }

      // ---- 按住中的脉冲光 ----
      if (holding && phase < TAIL_AT) {
        const pulse = 0.5 + 0.5 * sin(elapsed / 90);
        noFill();
        stroke(color(255, 213, 74, (60 + 90 * pulse) * fade));
        strokeWeight(3);
        circle(head.x, head.y, 34 + 18 * pulse);
      }

      // ---- 两个判定点的特效（不放「嘟」声）----
      // 之前首判/尾判各放一个短促音，玩家听起来就是「音符过了之后莫名其妙的嘟」。
      // 现在改成和实际游玩一致：按住期间持续「嗒嗒嗒」，首尾只放特效。
      if (phase >= HEAD_AT && !demoHeadHit) {
        demoHeadHit = true;
        if (typeof HitFX !== 'undefined') HitFX.spawn(head.x, head.y, 'perfect');
        // 开始持续音（和实际 playHoldStartSound 一样）
        if (typeof playHoldStartSound === 'function') playHoldStartSound();
        demoHoldTicking = true;
      }
      // 按住期间：和正式游玩同一个函数、同一个间隔（50ms 一声）
      if (demoHoldTicking && phase < TAIL_AT) {
        if (typeof playHoldTick === 'function' && millis() - lastHoldDemoTick > 50) {
          lastHoldDemoTick = millis();
          playHoldTick();
        }
      }
      // 尾判：只放特效 + 结束音（和正式 playHoldDoneSound 一致）
      if (phase >= TAIL_AT && !demoTailHit) {
        demoTailHit = true;
        demoHoldTicking = false;
        if (typeof HitFX !== 'undefined') HitFX.spawn(tail.x, tail.y, 'perfect');
        if (typeof playHoldDoneSound === 'function') playHoldDoneSound();
      }

      pop();
      return;
    }

    // 默认：TAP 演示（含双压）
    const isDouble = kind === 'double';
    const p = constrain(phase / DEMO_HIT_AT, 0, 1.2);

    // 主音符
    const r1 = p * judgeRadius;
    const x1 = baseX + dx * r1;
    const y1 = baseY + dy * r1;

    const col = isDouble ? HOLD_COLOR : TAP_COLOR;
    noFill();
    stroke(color(col));
    strokeWeight(isDouble ? 7 : 6);
    circle(x1, y1, isDouble ? 38 : 34);

    if (isDouble) {
      // 双压：另一只手按底部左边那个键
      const ang2 = BTN_LEFT * TWO_PI / 8 - PI / 2 + ROTATION_OFFSET;
      const x2 = baseX + cos(ang2) * r1;
      const y2 = baseY + sin(ang2) * r1;
      circle(x2, y2, 38);

      // 连线
      if (p > 0.2 && p < 1.15) {
        stroke(color(255, 213, 74, 120));
        strokeWeight(2);
        line(x1, y1, x2, y2);
      }

      // 两个位置都要放特效 —— 之前只放了 x1，左边那个永远没反馈
      maybeDemoHit(phase, x1, y1, 'h0');
      maybeDemoHit(phase, x2, y2, 'h1');
    } else {
      maybeDemoHit(phase, x1, y1, 'h0');
    }

    pop();
  }

  /** 演示到「命中点」时放一次特效 + 音效（slot 区分同一轮里的多个音符） */
  let lastDemoHitCycle = -1;
  let lastDemoCycle = -1;    // 当前是第几轮演示循环
  let demoHeadHit = false;   // HOLD 演示：首判是否已触发
  let demoHoldTicking = false;  // HOLD 演示：是否正在持续发声
  let lastHoldDemoTick = 0;     // HOLD 演示：上一次 tick 的时间
  let demoTailHit = false;   // HOLD 演示：尾判是否已触发
  const demoHitSlots = new Set();   // 本轮已放过特效的 slot
  let demoHitSlotCycle = -1;

  function maybeDemoHit(phase, x, y, slot) {
    if (phase < DEMO_HIT_AT) return;
    // 和演示本体用同一个拍子网格（见 drawDemo），
    // 否则「换轮次」的时刻和画面上的循环对不上，特效会漏放或重放。
    const cycle = Math.floor(
      (chartTimeMs() - drumOriginMs(LESSONS[lessonIndex])) / DEMO_CYCLE
    );
    const key = slot || 'main';

    // 换轮次就清空
    if (cycle !== demoHitSlotCycle) {
      demoHitSlotCycle = cycle;
      demoHitSlots.clear();
    }
    if (demoHitSlots.has(key)) return;
    demoHitSlots.add(key);

    if (typeof HitFX !== 'undefined') {
      HitFX.spawn(x, y, 'perfect');
    }
    // tap / 双压演示不放打击音：相位由 DEMO_HIT_AT 决定，
    // 即使对齐了重拍，连续两声也会和鼓点重叠，听起来仍然乱。
    // 统一只留节拍鼓点，命中用视觉特效表示。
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
    const actions = el('tut-actions');
    if (actions) actions.hidden = false;

    const title = el('tut-title');
    if (title) title.textContent = lesson.title;

    // 讲解文字完全由 showTip 控制。
    //
    // 这里【不要】预先填 lesson.tips[0]。
    // 之前有这么一行 `if (!desc.innerHTML) desc.innerHTML = lesson.tips[0]`，
    // 导致教程一进来（开场静默期）就已经显示第一条文字，
    // 等 2 秒后 showTip 又显示同一句 —— 玩家看到的就是「出现了两次」。
    const desc = el('tut-desc');
    if (desc) {
      // 保持空白，等 updateIntro 到点后再由 showTip 填入
      if (lessonIndex !== lastRenderedTipLesson) {
        desc.innerHTML = '';
        lastRenderedTipLesson = lessonIndex;
      }
    }

    const prog = el('tut-progress');
    if (prog) prog.textContent = `本课进度：${hitsThisLesson} / ${lesson.passNeed}`;

    // 目录面板开着的时候，当前课上会变化 → 同步高亮
    const catPanel = el('tut-catalog-panel');
    if (catPanel && !catPanel.hidden) renderCatalogs();

    const dots = el('tut-dots');
    if (dots) {
      dots.innerHTML = LESSONS.map((_, i) => {
        const cls = i < lessonIndex ? 'done' : (i === lessonIndex ? 'now' : '');
        return `<span class="tut-dot ${cls}"></span>`;
      }).join('');
    }
  }

  // -------------------------------------------------------------------------
  // 课程目录
  // -------------------------------------------------------------------------
  /**
   * 画一个课程目录。
   *
   * 菜单页和教程内各有一份（同一份 HTML 结构，容器 id 不同）：
   *   #tut-catalog-menu  —— 主菜单「教程」，点任意一课直接进
   *   #tut-catalog-list  —— 教程中点右上角「目录」，随时跳课
   */
  function catalogHtml(currentIdx) {
    return LESSONS.map((les, i) => {
      const cls = i === currentIdx ? ' tut-card now' : ' tut-card';
      const no = i + 1;
      return '<button class="' + cls.trim() + '" data-lesson="' + i + '"' +
        ' style="--tint:' + les.tint + '">' +
        '<span class="tut-card-no">' + no + '</span>' +
        '<span class="tut-card-icon">' + les.icon + '</span>' +
        '<span class="tut-card-text">' +
          '<span class="tut-card-name">' + les.short + '</span>' +
          '<span class="tut-card-desc">' + les.desc + '</span>' +
        '</span>' +
      '</button>';
    }).join('');
  }

  function renderCatalogs() {
    const menu = el('tut-catalog-menu');
    if (menu) {
      menu.innerHTML = catalogHtml(-1);
      menu.querySelectorAll('.tut-card').forEach((btn) => {
        btn.addEventListener('click', () => jumpTo(Number(btn.dataset.lesson)));
      });
    }

    const list = el('tut-catalog-list');
    if (list) {
      list.innerHTML = catalogHtml(lessonIndex);
      list.querySelectorAll('.tut-card').forEach((btn) => {
        btn.addEventListener('click', () => jumpTo(Number(btn.dataset.lesson)));
      });
    }
  }

  /** 教程内目录面板的开关 */
  function setCatalogOpen(open) {
    const panel = el('tut-catalog-panel');
    if (!panel) return;
    panel.hidden = !open;
    if (open) renderCatalogs();
  }

  function toggleCatalog() {
    const panel = el('tut-catalog-panel');
    setCatalogOpen(!!(panel && panel.hidden));
  }

  function setCountdown(text) {
    const c = el('tut-countdown');
    if (!c) return;
    c.textContent = text;
    c.hidden = !text;
    // 倒计时显示期间给 body 加标记，让 combo 挪开，避免数字叠在连击上
    document.body.classList.toggle('counting-down', !!text);
  }

  function bindHudButtons() {
    if (hudButtonsBound) return;
    hudButtonsBound = true;

    const catBtn = el('tut-hud-catalog');
    if (catBtn) catBtn.addEventListener('click', toggleCatalog);

    const catClose = el('tut-catalog-close');
    if (catClose) catClose.addEventListener('click', () => setCatalogOpen(false));

    // 暂停 / 继续：和正式游玩一样的暂停弹窗
    const pauseBtn = el('tut-hud-pause');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', () => {
        if (!active) return;
        // 结果卡片显示时不该暂停（已经在暂停状态）
        if (resultShown) return;
        if (!paused) {
          pausedRawTime = chartTimeMs();
          paused = true;
          if (typeof show === 'function') show('pause');
        }
      });
    }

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

  function bindCardButton(id, fn) {
    const btn = el(id);
    if (btn) btn.addEventListener('click', fn, { once: true });
  }

  function hideResultCard() {
    resultShown = false;
    const card = el('tut-result');
    if (card) card.hidden = true;
  }

  function showLessonResult(pass) {
    if (resultShown) return;
    resultShown = true;

    const lesson = LESSONS[lessonIndex];
    const card = el('tut-result');
    if (!card) return;

    const isLast = lessonIndex + 1 >= LESSONS.length;

    // 通过 / 不通过都给「重来本课」按钮，保持两边选项一致。
    // 通过时多一个「下一课」，不通过时多一个「跳过本课」。
    card.innerHTML = pass
      ? `<h3 class="tut-ok">✓ 通过</h3>
         <p>${lesson.title} 完成！</p>
         <div class="tut-btn-row">
           <button id="tut-next" class="tut-btn-primary">${isLast ? '完成教程' : '下一课 →'}</button>
           <button id="tut-retry" class="tut-btn-ghost">重来本课</button>
         </div>`
      : `<h3 class="tut-fail">再试一次</h3>
         <p>你完成了 ${hitsThisLesson} / ${lesson.passNeed}。<br>
            再看一遍要点，动作干脆一点更容易判到。</p>
         <div class="tut-btn-row">
           <button id="tut-retry" class="tut-btn-primary">重来本课</button>
           <button id="tut-skip" class="tut-btn-ghost">跳过本课 →</button>
         </div>`;

    card.hidden = false;
    // 冻结时间再暂停：否则 rawTimeMs() 会回落到 pausedRawTime（可能是 0），
    // 导致暂停期间时间显示错乱。
    pausedRawTime = chartTimeMs();
    paused = true;
    setCountdown('');

    bindCardButton('tut-next', () => { paused = false; next(); });
    bindCardButton('tut-retry', () => { paused = false; retry(); });
    bindCardButton('tut-skip', () => { paused = false; next(); });
  }

  function showTutorialEnd() {
    const card = el('tut-result');
    if (!card) return;

    card.innerHTML = `
      <h3 class="tut-ok">教程完成</h3>
      <p>你已经学会了<b>单点</b>、<b>长按</b>、<b>双压</b>、<b>滑动</b>、<b>触摸</b>五种操作。<br><br>
         正式游玩时：<b>达成率 80% 以上</b>算过关，<br>
         全 PERFECT 可以到 <b>101%</b>。</p>
      <button id="tut-finish" class="tut-btn-primary">返回主菜单</button>`;
    card.hidden = false;
    resultShown = true;
    pausedRawTime = chartTimeMs();
    paused = true;

    bindCardButton('tut-finish', () => {
      card.hidden = true;
      exit();
      hide('game');
      show('menu');
    });
  }

  function hideTutorialHud() {
    const box = el('tutorial-hud');
    if (box) box.hidden = true;
    const actions = el('tut-actions');
    if (actions) actions.hidden = true;
    const card = el('tut-result');
    if (card) card.hidden = true;
    setCountdown('');
  }

  return {
    start, exit, retry, next, jumpTo,
    renderCatalogs, setCatalogOpen, toggleCatalog,
    update, onNoteJudged, drawDemo,
    isActive: () => active,
    isFinished: () => finished,
    currentLesson: () => LESSONS[lessonIndex],
    lessonCount: LESSONS.length,
    hideHud: hideTutorialHud,
  };
})();
