@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   KLINKDOM AI 匹克球虛擬教練 Demo
echo   瀏覽器會自動打開 http://localhost:8080
echo   用完之後關閉呢個視窗即可停止。
echo.
python server.py 8080
if errorlevel 1 py server.py 8080
pause
