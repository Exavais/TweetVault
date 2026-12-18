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

if not "%~1"=="" (
  if /I not "%~1"=="--no-browser" (
    set "TWEETVAULT_DATA_DIR=%~1"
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
  pause
  exit /b 1
)

rem Create isolated Windows virtualenv (.venv-win) so WSL .venv is never touched
if not exist "%VENV_DIR%\Scripts\python.exe" (
  echo Creating Windows Python environment at "%VENV_DIR%"...
  %SYS_PYTHON% -m venv "%VENV_DIR%"
  if errorlevel 1 (
    echo [ERROR] Failed to create virtual environment.
    pause
    exit /b 1
  )
  echo Installing backend dependencies...
  "%VENV_DIR%\Scripts\python.exe" -m pip install --upgrade pip
  "%VENV_DIR%\Scripts\python.exe" -m pip install -r "%BACKEND_DIR%\requirements.txt"
  if errorlevel 1 (
    echo [ERROR] Failed to install backend dependencies.
    pause
    exit /b 1
  )
)

if not exist "%FRONTEND_DIR%\dist\index.html" (
  echo Frontend build not found. Running npm run build...
  pushd "%FRONTEND_DIR%"
  call npm run build
  set "BUILD_ERR=!errorlevel!"
  popd
  if not "!BUILD_ERR!"=="0" (
    echo [ERROR] Frontend build failed. Ensure Node.js is installed or pre-build frontend\dist in WSL.
    pause
    exit /b 1
  )
)

if not "%TWEETVAULT_DATA_DIR%"=="" (
  echo Data directory: %TWEETVAULT_DATA_DIR%
) else (
  echo Data directory: %BACKEND_DIR% (default)
)

echo Starting TweetVault at http://%HOST%:%PORT% ...

if /I not "%~1"=="--no-browser" if /I not "%~2"=="--no-browser" (
  start "" cmd /c "timeout /t 2 /nobreak >nul && start http://%HOST%:%PORT%"
)

pushd "%BACKEND_DIR%"
"%VENV_DIR%\Scripts\python.exe" -m uvicorn app.main:app --host "%HOST%" --port "%PORT%"
set "EXIT_CODE=%errorlevel%"
popd
exit /b %EXIT_CODE%
