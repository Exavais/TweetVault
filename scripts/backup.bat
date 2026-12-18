@echo off
setlocal enabledelayedexpansion

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "ROOT_DIR=%%~fI"
set "BACKEND_DIR=%ROOT_DIR%\backend"
set "VENV_PY=%BACKEND_DIR%\.venv-win\Scripts\python.exe"

if exist "%ROOT_DIR%\tweetvault.env.bat" (
  call "%ROOT_DIR%\tweetvault.env.bat"
)

set "PY_CMD="
if exist "%VENV_PY%" (
  set "PY_CMD=%VENV_PY%"
) else (
  where py >nul 2>&1 && set "PY_CMD=py -3"
  if "!PY_CMD!"=="" where python >nul 2>&1 && set "PY_CMD=python"
)

if "%PY_CMD%"=="" (
  echo [ERROR] Python not found.
  exit /b 1
)

if "%~1"=="" (
  "%PY_CMD%" "%SCRIPT_DIR%backup_data.py"
) else (
  "%PY_CMD%" "%SCRIPT_DIR%backup_data.py" "%~1"
)
exit /b %errorlevel%
