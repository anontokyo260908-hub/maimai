/**
 * 本地静态服务器（零依赖，只用 Node 内置模块）
 *
 * 为什么需要它：
 *   浏览器不允许 file:// 页面读取本地音频（song.mp3）和模型文件（.task），
 *   也不允许 file:// 里创建 Web Worker。所以这个游戏必须通过 http:// 打开。
 *
 * 用法：双击「启动游戏.bat」，或在本目录执行 `node server.cjs`。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const ROOT = __dirname;
const START_PORT = 8080;
const MAX_PORT_TRIES = 20;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.task': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function createServer() {
  return http.createServer((req, res) => {
    let urlPath;
    try {
      urlPath = decodeURIComponent(req.url.split('?')[0]);
    } catch (e) {
      res.writeHead(400);
      return res.end('bad url');
    }

    if (urlPath === '/') urlPath = '/index.html';

    const file = path.resolve(ROOT, '.' + urlPath);

    // 防目录穿越
    if (!file.startsWith(ROOT)) {
      res.writeHead(403);
      return res.end('forbidden');
    }

    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404 Not Found: ' + urlPath);
      }

      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        // 开发期禁用缓存，改完代码刷新就能看到
        'Cache-Control': 'no-store',
      });

      const stream = fs.createReadStream(file);
      stream.on('error', () => res.end());
      stream.pipe(res);
    });
  });
}

function openBrowser(url) {
  // 测试时可用 NO_OPEN=1 跳过自动开浏览器
  if (process.env.NO_OPEN === '1') return;

  // Windows 用 start 交给默认浏览器；其它平台各用各的
  const cmd = process.platform === 'win32'
    ? `start "" "${url}"`
    : process.platform === 'darwin'
      ? `open "${url}"`
      : `xdg-open "${url}"`;

  exec(cmd, (err) => {
    if (err) console.log('（自动打开浏览器失败，请手动访问上面的地址）');
  });
}

function listen(port, attempt) {
  const server = createServer();

  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < MAX_PORT_TRIES) {
      console.log(`端口 ${port} 被占用，换 ${port + 1} 试试…`);
      listen(port + 1, attempt + 1);
      return;
    }
    console.error('启动失败：', err.message);
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log('');
    console.log('  舞萌手势版 已启动');
    console.log('  地址：' + url);
    console.log('');
    console.log('  关闭这个黑窗口即停止游戏服务。');
    console.log('');
    openBrowser(url);
  });
}

listen(START_PORT, 0);
