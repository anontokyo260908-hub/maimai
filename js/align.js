/**
 * 谱面自动对齐
 * ---------------------------------------------------------------------------
 * 解决的问题：
 *   maimai 街机版把歌剪成约 78 小节（约 2 分 16 秒），
 *   而完整版 mp3 可能有 3 分半。谱面的「第 1 拍」到底对应歌曲的第几秒，没人知道。
 *   靠人工裁切音频风险很大，所以改成：给谱面找到一个「起始偏移」。
 *
 * 做法：
 *   1. 用 AudioContext 解码 mp3，算出能量包络
 *   2. 取能量上升沿作为「鼓点候选」（onset）
 *   3. 让谱面整体在歌曲时间轴上滑动，找「最多音符踩在鼓点上」的位置
 *   4. 输出这个偏移量（毫秒）
 *
 * 对外接口：
 *   AudioAlign.analyze(url)            → Promise<{onsets, songMs, sr}>
 *   AudioAlign.findBestOffset(...)     → {offsetMs, score, matched}
 *   AudioAlign.autoAlign(url, chart)   → Promise<{offsetMs, ...}>
 */

const AudioAlign = (function () {
  'use strict';

  const HOP_MS = 10;        // 能量包络的时间分辨率
  const WIN_MS = 40;        // 每个能量窗口长度
  const PEAK_SIGMA = 1.5;   // 峰值阈值：均值 + N 倍标准差
  const TOL_BUCKETS = 3;    // 匹配容差 ±3 个桶 = ±30ms

  // -------------------------------------------------------------------------
  // 1. 解码
  // -------------------------------------------------------------------------
  let sharedCtx = null;

  function getAudioContext() {
    if (sharedCtx) return sharedCtx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('浏览器不支持 WebAudio');
    sharedCtx = new Ctx();
    return sharedCtx;
  }

  async function decode(url) {
    const ctx = getAudioContext();

    // 说明：音频分析必须拿到原始 PCM 数据，而浏览器出于安全考虑，
    // <audio> / MediaElementSource 都不允许读取原始采样（拿到的是静音）。
    // 唯一可行的是 fetch + decodeAudioData，而 fetch 在 file:// 下被禁止。
    // 所以「自动对齐」只能在用本地服务器（http://）时使用。
    let buf = null;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      buf = await res.arrayBuffer();
    } catch (e) {
      if (typeof location !== 'undefined' && location.protocol === 'file:') {
        throw new Error(
          '当前是 file:// 模式，浏览器禁止读取本地音频做分析，自动对齐用不了。' +
          '解决方法：① 用「启动游戏.bat」启动后再点对齐；' +
          '② 或者直接手动拖「谱面起始偏移」滑杆，深海少女先试 40000ms 左右。'
        );
      }
      throw new Error('音频读取失败：' + (e && e.message ? e.message : e));
    }

    // decodeAudioData 在不同浏览器上回调/promise 行为不一，这里统一用 promise
    const audio = await new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(buf, resolve, reject);
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
    return audio;
  }


  // -------------------------------------------------------------------------
  // 2. 能量包络
  // -------------------------------------------------------------------------
  function energyEnvelope(audio) {
    const chCount = audio.numberOfChannels;
    const len = audio.length;
    const sr = audio.sampleRate;

    const hop = Math.max(1, Math.round(sr * HOP_MS / 1000));
    const win = Math.max(hop, Math.round(sr * WIN_MS / 1000));

    const channels = [];
    for (let c = 0; c < chCount; c++) channels.push(audio.getChannelData(c));

    const nWin = Math.floor((len - win) / hop) + 1;
    if (nWin <= 1) return { hop, nWin: 0, energy: new Float32Array(0), flux: new Float32Array(0) };

    // 分帧求 RMS 能量
    const energy = new Float32Array(nWin);
    for (let i = 0; i < nWin; i++) {
      const start = i * hop;
      let sum = 0;
      for (let j = win; j-- >0;) {
        let v = 0;
        if (chCount === 1) {
          v = channels[0][start + j];
        } else {
          for (let c = 0; c < chCount; c++) v += channels[c][start + j];
          v /= chCount;
        }
        sum += v * v;
      }
      energy[i] = sum / win;
    }

    // 能量上升沿：log 域的正向差分，对「起音」敏感、对音量整体变化不敏感
    const flux = new Float32Array(nWin);
    for (let i = 1; i < nWin; i++) {
      const a = Math.log(1e-8 + energy[i]);
      const b = Math.log(1e-8 + energy[i - 1]);
      flux[i] = Math.max(0, a - b);
    }

    return { hop, nWin, energy, flux, sr };
  }

  // -------------------------------------------------------------------------
  // 3. 取鼓点候选
  // -------------------------------------------------------------------------
  function pickOnsets(flux, nWin) {
    if (nWin < 3) return [];

    let sum = 0;
    for (let i = 0; i < nWin; i++) sum += flux[i];
    const mean = sum / nWin;

    let varSum = 0;
    for (let i = 0; i < nWin; i++) {
      const d = flux[i] - mean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / nWin);
    const threshold = mean + PEAK_SIGMA * std;

    const raw = [];
    for (let i = 1; i < nWin - 1; i++) {
      const v = flux[i];
      if (v < threshold) continue;
      if (v < flux[i - 1] || v < flux[i + 1]) continue; // 只保留局部极大
      raw.push({ timeMs: i * HOP_MS, strength: v });
    }

    // 去掉开头的爆音（淡入/点击声），它们强度极高但没有节奏意义，
    // 会把对齐结果整体带偏。
    const SKIP_HEAD_MS = 1500;
    const filtered = raw.filter((o) => o.timeMs > SKIP_HEAD_MS);

    // 强度做上限截断：单个异常强点不应该压过其余所有鼓点
    if (filtered.length > 10) {
      const strengths = filtered.map((o) => o.strength).sort((a, b) => a - b);
      const cap = strengths[Math.floor(strengths.length * 0.95)];
      for (const o of filtered) {
        if (o.strength > cap) o.strength = cap;
      }
    }

    return filtered.length >= 8 ? filtered : raw;
  }

  // -------------------------------------------------------------------------
  // 4. 匹配
  // -------------------------------------------------------------------------
  /**
   * 把 onset 铺进按桶索引的数组，查表 O(1)。
   * 同一桶里多个 onset 取最大值。
   */
  function buildBuckets(onsets, maxMs, bucketMs) {
    const n = Math.ceil(maxMs / bucketMs) + 2;
    const arr = new Float32Array(n);
    for (const o of onsets) {
      const b = Math.round(o.timeMs / bucketMs);
      if (b >= 0 && b < n && o.strength > arr[b]) arr[b] = o.strength;
    }
    return arr;
  }

  /**
   * 用谱面的 BPM 构造「节拍网格」，再找网格与鼓点最吻合的相位。
   *
   * 为什么不用原始鼓点直接匹配：
   *   真实音乐 3 分半有 600+ 个能量峰，平均每 0.3 秒一个。
   *   这么密的情况下，几乎任何偏移都能让一半音符"踩到"鼓点，偏移就失去了意义。
   *   但节拍网格只有一个自由度（相位），而且要求「连续多个拍点」都踩中，
   *   误匹配的概率会低得多。
   *
   * @param {number} bpm          谱面 BPM
   * @param {Array}  onsets       鼓点
   * @param {object} opts         { songMs, chartMs, beatsPerBar }
   */
  function alignByBeatGrid(bpm, onsets, opts) {
    const songMs = opts.songMs;
    const chartMs = opts.chartMs;
    const beatMs = 60000 / bpm;
    const tolerance = 60;  // 每拍容差 ±60ms

    // 鼓点按 10ms 分桶
    const bucketMs = 10;
    const buckets = buildBuckets(onsets, songMs + 2000, bucketMs);
    const tolB = Math.round(tolerance / bucketMs);

    /** 某个相位下，节拍网格有多少拍踩中鼓点 */
    function scorePhase(phaseMs, startBeat, endBeat) {
      let hit = 0;
      let total = 0;
      for (let b = startBeat; b < endBeat; b++) {
        const t = phaseMs + b * beatMs;
        if (t < 0 || t >= songMs) continue;
        total++;
        const idx = Math.round(t / bucketMs);
        let best = 0;
        for (let k = -tolB; k <= tolB; k++) {
          const j = idx + k;
          if (j >= 0 && j < buckets.length && buckets[j] > best) best = buckets[j];
        }
        if (best > 0) hit++;
      }
      return total ? hit / total : 0;
    }

    // 谱面占多少个拍
    const chartBeats = Math.ceil(chartMs / beatMs);

    // 相位扫描：0 ~ beatMs，步长 5ms
    let best = { phaseMs: 0, score: -1, hitRate: 0 };
    const phaseStep = 5;

    for (let phase = 0; phase < beatMs; phase += phaseStep) {
      // 相位 + k 个整拍，覆盖歌曲全长的所有可能起点
      // 但谱面必须落在歌曲内，所以起点范围是 [0, songMs - chartMs]
      const maxStart = Math.max(0, songMs - chartMs);
      for (let start = phase; start <= maxStart; start += beatMs) {
        const startBeat = Math.round(start / beatMs) || 1;
        const rate = scorePhase(phase, startBeat, startBeat + chartBeats);
        if (rate > best.score) {
          best = { phaseMs: phase, score: rate, hitRate: rate, startMs: start };
        }
      }
    }

    return best;
  }

  /**
   * 给定「谱面各音符相对时间」和「歌曲鼓点」，找最佳起始偏移。
   *
   * 打分函数要能区分「真的对齐」和「碰巧踩到密集鼓点」，所以：
   *   · 只对「强鼓点」计分（低于 80 分位的 onset 不算）——避免鼓点密集时到处都能命中
   *   · 命中强度按 onset 强度加权，强拍比弱拍值钱
   *   · 同时要求「覆盖率高」：命中音符数 / 总音符数
   *
   * @param {number[]} chartTimesMs 谱面音符时间（相对谱面开头，ms）
   * @param {Array}    onsets       鼓点候选
   * @param {object}   opts         { songMs, chartMs, bucketMs, stepMs, tolBuckets, minOffsetMs, maxOffsetMs }
   * @returns {{offsetMs:number, score:number, matched:number, total:number}}
   */
  function findBestOffset(chartTimesMs, onsets, opts) {
    const bucketMs = opts.bucketMs || 10;
    const tolBuckets = opts.tolBuckets ?? TOL_BUCKETS;
    const songMs = opts.songMs;
    const chartMs = opts.chartMs;

    // 只保留强鼓点：取强度的 80 分位作为门槛，避免弱鼓点把结果带偏
    let strong = onsets;
    if (onsets.length > 20) {
      const sorted = onsets.map((o) => o.strength).sort((a, b) => a - b);
      const p80 = sorted[Math.floor(sorted.length * 0.8)];
      strong = onsets.filter((o) => o.strength >= p80);
      if (strong.length < 8) strong = onsets; // 太少就退回全部，避免误杀
    }

    const buckets = buildBuckets(strong, songMs + 2000, bucketMs);
    const maxOff = Math.min(
      opts.maxOffsetMs ?? songMs,
      Math.max(0, songMs - chartMs + 2000)
    );
    const minOff = opts.minOffsetMs ?? 0;

    const times = chartTimesMs;
    const total = times.length;
    if (!total) return { offsetMs: 0, score: 0, matched: 0, total: 0 };

    function scoreAt(offsetMs) {
      let sum = 0;
      let matched = 0;
      for (let i = 0; i < total; i++) {
        const idx = Math.round((times[i] + offsetMs) / bucketMs);
        let best = 0;
        for (let k = -tolBuckets; k <= tolBuckets; k++) {
          const j = idx + k;
          if (j >= 0 && j < buckets.length && buckets[j] > best) best = buckets[j];
        }
        if (best > 0) matched++;
        sum += best;
      }
      // 覆盖率优先：先保证「尽量多的音符踩到鼓点」，
      // 再用平均强度做同分时的区分。只优化强度会选到「命中少但全是强拍」的错位置。
      const cover = matched / total;
      const avg = total ? sum / total : 0;
      return { score: cover * 1000 + avg, matched };
    }

    // 粗扫：步长 20ms
    let best = { offsetMs: minOff, score: -Infinity, matched: 0, total };
    const coarseStep = opts.stepMs || 20;
    for (let off = minOff; off <= maxOff; off += coarseStep) {
      const r = scoreAt(off);
      if (r.score > best.score) best = { offsetMs: off, score: r.score, matched: r.matched, total };
    }

    // 精修：在粗扫结果附近 ±20ms，步长 2ms
    const center = best.offsetMs;
    for (let off = Math.max(minOff, center - coarseStep); off <= Math.min(maxOff, center + coarseStep); off += 2) {
      const r = scoreAt(off);
      if (r.score > best.score) best = { offsetMs: off, score: r.score, matched: r.matched, total };
    }

    return best;
  }

  // -------------------------------------------------------------------------
  // 5. 一站式：分析音频 + 匹配谱面
  // -------------------------------------------------------------------------
  /**
   * @param {string} audioUrl  音频地址
   * @param {{bpm:number, notes:Array, totalMs:number}} chart  SimaiChart.parse 的结果
   * @param {(msg:string)=>void} onProgress 进度回调
   */
  async function autoAlign(audioUrl, chart, onProgress) {
    const log = onProgress || function () {};

    log('正在解码音频…');
    const audio = await decode(audioUrl);
    const songMs = audio.duration * 1000;

    log('正在分析节拍…');
    const env = energyEnvelope(audio);
    if (!env.nWin) throw new Error('音频太短，无法分析');

    const onsets = pickOnsets(env.flux, env.nWin);
    log(`检测到 ${onsets.length} 个鼓点候选，正在匹配谱面…`);

    // 谱面相对时间（用 hitTime，此时还没有加任何偏移）
    const times = chart.notes.map((n) => n.hitTime).sort((a, b) => a - b);

    // ---- 主方案：按 BPM 节拍网格找相位 ----
    // 真实音乐鼓点太密，逐个音符匹配会有大量等价解，
    // 用节拍网格约束后解基本唯一。
    let gridResult = null;
    try {
      gridResult = alignByBeatGrid(chart.bpm, onsets, {
        songMs,
        chartMs: chart.totalMs,
      });
    } catch (e) {
      console.warn('[对齐] 节拍网格失败，回退到音符匹配', e);
    }

    // ---- 备选：逐音符匹配 ----
    const noteResult = findBestOffset(times, onsets, {
      songMs,
      chartMs: chart.totalMs,
      bucketMs: HOP_MS,
      tolBuckets: TOL_BUCKETS,
    });

    // 两种方案都给出候选，取「命中率更高」的那个
    const gridHitRate = gridResult ? gridResult.hitRate : 0;
    const noteHitRate = noteResult.total ? noteResult.matched / noteResult.total : 0;

    let chosen;
    if (gridResult && gridHitRate >= noteHitRate) {
      // 节拍网格给出的是「第 0 拍对应的歌曲时间」
      const offsetMs = gridResult.startMs !== undefined
        ? gridResult.startMs
        : gridResult.phaseMs;
      chosen = {
        offsetMs: Math.round(offsetMs),
        matched: Math.round(gridHitRate * (chart.totalMs / (60000 / chart.bpm))),
        total: Math.round(chart.totalMs / (60000 / chart.bpm)),
        matchRate: gridHitRate,
        method: 'beat-grid',
      };
    } else {
      chosen = {
        offsetMs: noteResult.offsetMs,
        matched: noteResult.matched,
        total: noteResult.total,
        matchRate: noteHitRate,
        method: 'note-match',
      };
    }

    log(`对齐完成：谱面从歌曲第 ${(chosen.offsetMs / 1000).toFixed(2)} 秒开始` +
        `（${chosen.method === 'beat-grid' ? '节拍网格' : '音符匹配'}，` +
        `命中率 ${(chosen.matchRate * 100).toFixed(1)}%）`);

    return {
      offsetMs: chosen.offsetMs,
      matched: chosen.matched,
      total: chosen.total,
      matchRate: chosen.matchRate,
      method: chosen.method,
      songMs,
      chartMs: chart.totalMs,
      onsetCount: onsets.length,
      onsets,
      gridResult,
      noteResult,
    };
  }

  return {
    analyze: decode,
    autoAlign,
    findBestOffset,
    alignByBeatGrid,
    energyEnvelope,
    pickOnsets,
  };
})();
