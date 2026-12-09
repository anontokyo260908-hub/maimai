/**
 * 界面区块切换逻辑
 * 仅负责各 section 的显示 / 隐藏，不含任何游戏逻辑。
 */

/** 显示指定 id 的区块（移除 hidden 属性） */
function show(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = false;
}

/** 隐藏指定 id 的区块（加上 hidden 属性） */
function hide(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = true;
}

/** 安全绑定：元素缺失时跳过，避免整份脚本因一个元素中断 */
function bind(id, event, handler) {
  const el = document.getElementById(id);
  if (el) el.addEventListener(event, handler);
}

// 说明：startGame() / requestStart() 由 game.js 提供（p5.js 渲染相关）。

// ---------------------------------------------------------------------------
// 按钮绑定（脚本置于 body 底部，DOM 已就绪）
// ---------------------------------------------------------------------------

// 教程：弹窗盖在菜单上，不隐藏 #menu
bind('btn-tutorial', 'click', () => {
  show('tutorial');
  // 目录由教程模块渲染 —— 课程数据只在那边维护，避免两处各写一份
  if (typeof Tutorial !== 'undefined' && Tutorial.renderCatalogs) {
    Tutorial.renderCatalogs();
  }
});
bind('btn-tutorial-back', 'click', () => hide('tutorial'));

// 开始互动教程：直接进游戏场景，由教程模块接管
bind('btn-tutorial-start', 'click', () => {
  if (typeof startTutorial !== 'function') {
    console.warn('教程模块未加载');
    return;
  }
  hide('tutorial');
  hide('menu');
  show('game');
  startTutorial(0);   // 从第一课开始
});

// 设置
bind('btn-settings', 'click', () => show('settings'));
bind('btn-settings-back', 'click', () => hide('settings'));

// 开始游戏：先进入选曲页，确认曲目后再真正开始
bind('btn-start', 'click', () => {
  if (typeof openSongSelect === 'function') {
    openSongSelect();
  } else {
    // 兜底：选曲页异常时直接开始
    if (typeof requestStart === 'function') requestStart(false);
  }
});

// 选曲页：返回 / 开始
bind('btn-songselect-back', 'click', () => {
  hide('songselect');
  show('menu');
});
bind('btn-song-start', 'click', () => {
  if (typeof confirmSongSelect === 'function') {
    confirmSongSelect();
  } else {
    hide('songselect');
    requestStart(false);
  }
});

// 结算页「重新开始」
bind('btn-restart', 'click', () => {
  if (typeof requestStart === 'function') {
    requestStart(true);
  } else {
    hide('result');
    show('game');
    startGame();
  }
});
