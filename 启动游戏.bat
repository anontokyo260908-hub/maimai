@echo off
chcp 936 >nul
title 舞萌手势版 - 本地服务器
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto NONODE

echo.
echo  正在启动本地服务器，稍后会自动打开浏览器...
echo  如果没有自动打开，请手动访问下面显示的地址。
echo.
node server.cjs
goto END

:NONODE
echo.
echo  [错误] 没有找到 Node.js
echo.
echo  这个游戏需要 Node.js 才能启动本地服务器。
echo  请到 https://nodejs.org 下载安装 LTS 版本，安装后重新双击本文件。
echo.
pause
exit /b 1

:END
echo.
echo  服务器已停止，按任意键关闭窗口。
pause >nul
