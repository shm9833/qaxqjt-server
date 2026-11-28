@echo off
chcp 65001 >nul
setlocal EnableExtensions

rem ===== 桌面版管理员密码重置（客户侧，双击运行）=====
rem 用法：先退出软件，再双击本文件；重置后 admin 密码为 admin123456。
rem 自定义新密码：把本文件与 reset-admin.js 放到同一目录后，
rem   在命令行执行：重置管理员密码.bat 你的新密码

set "INST=%LOCALAPPDATA%\Programs\QAXQJT"
if not exist "%INST%\node.exe" (
  for /f "tokens=2,*" %%a in ('reg query "HKCU\Software\QAXQJT" /v InstallDir 2^>nul ^| findstr /C:"InstallDir"') do set "INST=%%b"
)
if not exist "%INST%\node.exe" (
  echo [错误] 未找到软件安装目录，请联系供应商。
  pause
  exit /b 1
)

echo 提示：如软件正在运行，请先完全退出，再按任意键继续...
pause >nul

set "QAXQJT_INST=%INST%"
"%INST%\node.exe" "%~dp0reset-admin.js" %*
echo.
pause
