/**
 * simai 谱面解析器
 * ---------------------------------------------------------------------------
 * 把 maimai 的 maidata.txt 解析成游戏能用的音符数组。
 *
 * 时间轴规则（已用真实谱面交叉验证）：
 *   · 每一行 {n}... 代表一个「4 拍小节」
 *   · {n} 表示把这一小节的 4 拍等分成 n 份，每份 = 4/n 拍
 *   · 行内用逗号分隔，每个逗号之间是一个时值格
 *   · 行尾没写满的部分按休止处理（仍然占时间）
 *
 * 支持范围（按当前作业需求裁剪）：
 *   ✔ {1} {2} {4} {8} {16}      时值划分
 *   ✔ 1~8                       外圈按键
 *   ✔ A~E + 数字                内屏触摸
 *   ✔ h[4:1]                    长按，时值 = y/x 拍
 *   ✔ [x:y]                     时值后缀
 *   ✔ /                         双压
 *   ✔ -                         直线滑（基础的滑动音符）
 *   ✔ p q                       折返滑
 *   ✔ b / bx                     break（降级为普通 tap）
 *   ✘ < > v V w z s             转向/螺旋/多段滑 —— 跳过并记录警告
 *
 * 对外接口：
 *   SimaiChart.parse(text, levelIndex)  → { bpm, title, notes, warnings }
 *   SimaiChart.loadFromFile(url, levelIndex) → Promise（浏览器里读本地文件用）
 */

const SimaiChart = (function () {
  'use strict';

  // 一拍 4 分音符对应的「格子权重」
  // 一个 {n} 小节固定 4 拍，被等分成 n 格，每格 4/n 拍
  const BEATS_PER_MEASURE = 4;

  /** 触摸区字母 → 判定点索引（A~E 共 5 个区，映射到内圈的 8 个方位） */
  const TOUCH_ZONE_TO_ANGLE = {
    A: 0, B: 1, C: 2, D: 3, E: 4,
  };

  /**
   * 去掉 [4:1] 这种时值括号，便于判断音符类型。
   */
  function stripBracket(s) {
    return s.replace(/\[[^\]]*\]/g, '');
  }

  /**
   * 解析时值后缀 [x:y]，返回「拍」数。
   * 例：[2:1] → 1/2 拍；[4:3] → 3/4 拍；[1:1] → 1 拍
   * 没有后缀时返回 null，由调用方用格子自身时值兜底。
   */
  function parseDuration(bracket) {
    if (!bracket) return null;
    const m = /\[(\d+):(\d+)\]/.exec(bracket);
    if (!m) return null;
    const denom = parseInt(m[1], 10); // 分母：把 1 拍分成 denom 份
    const num = parseInt(m[2], 10);   // 分子：占 num 份
    if (!denom || !num) return null;
    return num / denom; // 单位：拍
  }

  /**
   * 解析一个时值格，可能含双压，返回音符描述数组。
   */
  function parseCell(cell, warnings) {
    const notes = [];
    const raw = cell.trim();
    if (!raw) return notes;

    // 双压：1/2、1b/8b、A1/A8
    const parts = raw.split('/').filter((p) => p.trim());

    for (const part of parts) {
      const p = part.trim();
      if (!p) continue;

      const bracketMatch = /\[[^\]]*\]/.exec(p);
      const bracket = bracketMatch ? bracketMatch[0] : null;
      const plain = stripBracket(p);

      // ---------- 1) 内屏触摸：A~E 后面跟区域数字 ----------
      // 注意：B 既可能是触摸区「B」，也可能是 break 后缀「b」，必须区分大小写。
      // 触摸区是大写 A~E，break 后缀是小写 b 或 x（或组合 bx）。
      // 触摸也可以长按：C1h[2:1]
      const touchMatch = /^([A-E])(\d)?(f)?(h)?$/.exec(plain);
      if (touchMatch) {
        const zone = touchMatch[1];
        const zoneIndex = touchMatch[2] ? parseInt(touchMatch[2], 10) : 1;
        const isTouchHold = !!touchMatch[4];
        notes.push({
          type: 'touch',
          zone,
          zoneIndex,
          angle: TOUCH_ZONE_TO_ANGLE[zone] ?? 0,
          isHold: isTouchHold,
          durationBeats: isTouchHold ? (parseDuration(bracket) ?? 0) : 0,
        });
        continue;
      }

      // ---------- 2) 滑动：起点 + 操作符 + 终点 ----------
      // 也可能是 break 滑：1b-5b、8b-4b
      const slideMatch = /^([1-8])[bx]?([-<>pqszvwV]+)([1-8])[bx]?/.exec(plain);
      if (slideMatch) {
        const from = parseInt(slideMatch[1], 10) - 1;
        const op = slideMatch[2];
        const to = parseInt(slideMatch[3], 10) - 1;
        const isBreakSlide = /b|x/i.test(plain);

        if (/[<>vVwzs]/.test(op)) {
          // 复杂滑：当前版本不支持，跳过但要留痕
          warnings.push({ kind: 'unsupported-slide', op, raw: p });
          continue;
        }

        const isReturn = /[pq]/.test(op);   // 折返

        // ---- 走向：直线 or 弧线 ----
        //   "-"          两点之间直线连（原版深海少女 6 级的星星基本都是这种）
        //   ">" "<" "v"  沿判定圈的弧线
        //   "p" "q"      折返，走弧线
        let curve = 'arc';
        if (op === '-') curve = 'line';
        else if (/[pq]/.test(op)) curve = 'arc';
        else if (/[<>vV]/.test(op)) curve = 'arc';

        notes.push({
          type: 'slide',
          fromAngle: from,
          toAngle: to,
          angle: to,
          direction: op.includes('p') ? -1 : 1,
          isReturn,
          isBreak: isBreakSlide,
          curve,
          durationBeats: parseDuration(bracket) ?? 0,
        });
        continue;
      }

      // ---------- 3) 外圈按键：数字 + 可选的 h / b / x ----------
      // 后缀顺序不固定：3h、3b、3x、3bx，还有 3bh（break 长按）
      const tapMatch = /^([1-8])((?:[hbx])*)$/i.exec(plain);
      if (tapMatch) {
        const angle = parseInt(tapMatch[1], 10) - 1;
        const suffix = tapMatch[2].toLowerCase();
        const isHold = suffix.includes('h');
        const isBreak = suffix.includes('b') || suffix.includes('x');

        if (isHold) {
          notes.push({
            type: 'hold',
            angle,
            durationBeats: parseDuration(bracket) ?? 0,
            isBreak,
          });
        } else {
          notes.push({
            type: 'tap',
            angle,
            isBreak,
            durationBeats: 0,
          });
        }
        continue;
      }

      // ---------- 4) 其它记号：记录后忽略 ----------
      warnings.push({ kind: 'unknown-token', raw: p });
    }

    return notes;
  }

  /**
   * 解析指定难度的谱面。
   *
   * @param {string} text       maidata.txt 全文
   * @param {number} levelIndex 难度下标（2~5，对应 BASIC/ADVANCED/EXPERT/MASTER）
   * @returns {{bpm:number, title:string, offsetSec:number, notes:Array, warnings:Array}}
   */
  function parse(text, levelIndex) {
    const warnings = [];

    // ---- 元信息 ----
    const bpmMatch = /&wholebpm=([\d.]+)/.exec(text);
    const bpm = bpmMatch ? parseFloat(bpmMatch[1]) : 120;

    const titleMatch = /&title=(.*)/.exec(text);
    const title = titleMatch ? titleMatch[1].trim() : '';

    const lvMatch = new RegExp('&lv_' + levelIndex + '=(.*)').exec(text);
    const level = lvMatch ? lvMatch[1].trim() : '';

    // ---- 截取该难度的谱面正文 ----
    const bodyRe = new RegExp('&inote_' + levelIndex + '=\\s*\\n([\\s\\S]*?)(?=&inote_|$)', '');
    const bodyMatch = bodyRe.exec(text);
    if (!bodyMatch) {
      warnings.push({ kind: 'no-level', raw: String(levelIndex) });
      return { bpm, title, level, notes: [], warnings, totalBeats: 0 };
    }
    const body = bodyMatch[1];

    // ---- 逐行解析 ----
    const notes = [];
    let beatCursor = 0;          // 当前拍位置
    let measureCount = 0;

    const lines = body.split(/\r?\n/);

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line === 'E') break;                       // 结束标记
      if (/^\([\d.]+\)/.test(line)) continue;        // (137) 这类 BPM 标记行

      const m = /^\{(\d+)\}(.*)$/.exec(line);
      if (!m) {
        warnings.push({ kind: 'bad-line', raw: line });
        continue;
      }

      const div = parseInt(m[1], 10);
      if (!div || div <= 0) continue;

      measureCount++;
      const cells = m[2].split(',');
      // 行尾常有一个空元素（结尾逗号造成），去掉它但保留中间的休止
      if (cells.length && cells[cells.length - 1].trim() === '') cells.pop();

      const cellBeats = BEATS_PER_MEASURE / div;   // 每格几拍

      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const beat = beatCursor + i * cellBeats;
        const parsed = parseCell(cell, warnings);

        for (const n of parsed) {
          n.beat = beat;
          // 长按/滑动可能跨格，时长以 [x:y] 为准
          n.durationBeats = n.durationBeats || 0;
          notes.push(n);
        }
      }

      // 整小节固定 4 拍
      beatCursor += BEATS_PER_MEASURE;
    }

    // ---- 转成毫秒 ----
    const msPerBeat = 60000 / bpm;
    for (const n of notes) {
      n.hitTime = n.beat * msPerBeat;
      if (n.type === 'hold') {
        n.holdDuration = n.durationBeats * msPerBeat;
        n.holdEndTime = n.hitTime + n.holdDuration;
      }
    }

    // 按时间排序，保证播放顺序
    notes.sort((a, b) => a.hitTime - b.hitTime);

    return {
      bpm,
      title,
      level,
      notes,
      warnings,
      totalBeats: beatCursor,
      totalMs: beatCursor * msPerBeat,
      measureCount,
    };
  }

  /**
   * 读取谱面并解析。
   *
   * 优先级：
   *   1. 内嵌数据 window.SIMAI_CHARTS[url]（见 js/chart-data.js）
   *      —— 这条路不受 file:// 的 fetch 限制，双击打开也能用
   *   2. 退回到 fetch(url) —— 只有在用本地服务器时才走得通
   *
   * 之所以要内嵌：浏览器禁止 fetch() 读 file:// 下的本地文件，
   * 双击 index.html 时会直接报 "Failed to fetch"，谱面就加载不出来。
   * 而 <script> 标签没有这个限制。
   */
  async function loadFromFile(url, levelIndex) {
    // 1) 内嵌数据
    const embedded = (typeof window !== 'undefined' && window.SIMAI_CHARTS)
      ? window.SIMAI_CHARTS[url]
      : undefined;

    if (typeof embedded === 'string' && embedded.length > 0) {
      return parse(embedded, levelIndex);
    }

    // 2) 回退到网络读取
    let res;
    try {
      res = await fetch(url);
    } catch (e) {
      // 典型情况：file:// 下 fetch 被浏览器拦截
      throw new Error(
        '无法读取谱面文件（' + url + '）。' +
        '如果你是双击 index.html 打开的，浏览器会禁止读取本地文件。' +
        '请确认 js/chart-data.js 已加载，或改用「启动游戏.bat」启动。'
      );
    }
    if (!res.ok) throw new Error('谱面读取失败：HTTP ' + res.status + '（' + url + '）');
    const text = await res.text();
    return parse(text, levelIndex);
  }

  /** 有哪些谱面可用（内嵌数据里的键） */
  function availableCharts() {
    if (typeof window === 'undefined' || !window.SIMAI_CHARTS) return [];
    return Object.keys(window.SIMAI_CHARTS);
  }

  return { parse, loadFromFile, availableCharts, BEATS_PER_MEASURE };
})();
