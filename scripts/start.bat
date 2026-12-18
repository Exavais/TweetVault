@echo off
setlocal enabledelayedexpansion

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "ROOT_DIR=%%~fI"
set "BACKEND_DIR=%ROOT_DIR%\backend"
set "FRONTEND_DIR=%ROOT_DIR%\frontend"
set "VENV_DIR=%BACKEND_DIR%\.venv-win"

if exist "%ROOT_DIR%\tweetvault.env.bat" (
  call "%ROOT_DIR%\tweetvault.env.bat"
)

if "%HOST%"=="" set "HOST=127.0.0.1"
if "%PORT%"=="" set "PORT=8000"
set "SERVE_FRONTEND=1"

set "REBUILD=0"
set "NO_BROWSER=0"
for %%A in (%*) do (
  if /I "%%~A"=="--build" (
    set "REBUILD=1"
  ) else if /I "%%~A"=="--no-browser" (
    set "NO_BROWSER=1"
  ) else (
    set "TWEETVAULT_DATA_DIR=%%~A"
  )
)

rem Locate Windows Python
set "SYS_PYTHON="
where py >nul 2>&1 && set "SYS_PYTHON=py -3"
if "%SYS_PYTHON%"=="" (
  where python >nul 2>&1 && set "SYS_PYTHON=python"
)
if "%SYS_PYTHON%"=="" (
  echo [ERROR] Python 3.10+ was not found in PATH. Please install Python for Windows first.
  if "%NO_BROWSER%"=="0" pause
  exit /b 1
)

rem Create isolated Windows virtualenv (.venv-win) so WSL .venv is never touched
if not exist "%VENV_DIR%\Scripts\python.exe" (
  echo Creating Windows Python environment at "%VENV_DIR%"...
  %SYS_PYTHON% -m venv "%VENV_DIR%"
  if errorlevel 1 (
    echo [ERROR] Failed to create virtual environment.
    if "%NO_BROWSER%"=="0" pause
    exit /b 1
  )
  echo Installing backend dependencies...
  "%VENV_DIR%\Scripts\python.exe" -m pip install --upgrade pip
  "%VENV_DIR%\Scripts\python.exe" -m pip install -r "%BACKEND_DIR%\requirements.txt"
  if errorlevel 1 (
    echo [ERROR] Failed to install backend dependencies.
    if "%NO_BROWSER%"=="0" pause
    exit /b 1
  )
)

if "%REBUILD%"=="1" goto :build_frontend
if not exist "%FRONTEND_DIR%\dist\index.html" goto :build_frontend
goto :start_server

:build_frontend
echo Building frontend bundle...
pushd "%FRONTEND_DIR%"
if not exist "%FRONTEND_DIR%\node_modules" (
  echo Installing frontend dependencies...
  call npm install
  if errorlevel 1 (
    popd
    echo [ERROR] npm install failed. Ensure Node.js is installed or copy frontend\dist from WSL.
    if "%NO_BROWSER%"=="0" pause
    exit /b 1
  )
)
call npm run build
set "BUILD_ERR=%errorlevel%"
popd
if not "%BUILD_ERR%"=="0" (
  echo [ERROR] Frontend build failed. Ensure Node.js is installed or pre-build frontend\dist in WSL.
  if "%NO_BROWSER%"=="0" pause
  exit /b 1
)

:start_server
if not "%TWEETVAULT_DATA_DIR%"=="" (
  echo Data directory: %TWEETVAULT_DATA_DIR%
) else (
  echo Data directory: %BACKEND_DIR% (default)
)

echo Starting TweetVault at http://%HOST%:%PORT% ...

if "%NO_BROWSER%"=="0" (
  start /B powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://%HOST%:%PORT%'"
)

pushd "%BACKEND_DIR%"
"%VENV_DIR%\Scripts\python.exe" -m uvicorn app.main:app --host "%HOST%" --port "%PORT%"
set "EXIT_CODE=%errorlevel%"
popd
exit /b %EXIT_CODE%
