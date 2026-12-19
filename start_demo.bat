@echo off
setlocal
title CompostIQ Demo Launcher

set "ROOT=%~dp0"
set "BACKEND_DIR=%ROOT%backend"
set "FRONTEND_DIR=%ROOT%frontend"

REM Pick a Python interpreter that has FastAPI installed
set "PY_CMD=python"
if exist "%BACKEND_DIR%\venv\Scripts\python.exe" (
    "%BACKEND_DIR%\venv\Scripts\python.exe" -c "import fastapi, uvicorn" >nul 2>&1
    if not errorlevel 1 set "PY_CMD=%BACKEND_DIR%\venv\Scripts\python.exe"
)
if "%PY_CMD%"=="python" if exist "%ROOT%venv\Scripts\python.exe" (
    "%ROOT%venv\Scripts\python.exe" -c "import fastapi, uvicorn" >nul 2>&1
    if not errorlevel 1 set "PY_CMD=%ROOT%venv\Scripts\python.exe"
)

echo ========================================================
echo   CompostIQ - Starting Full-Stack Prototype
echo   Backend : http://localhost:8000 (FastAPI + SQLite + WS)
echo   Frontend: http://localhost:5173 (Vite + React + 3D/D3)
echo ========================================================
echo.

echo [1/2] Launching FastAPI backend on port 8000...
start "CompostIQ Backend (:8000)" /D "%BACKEND_DIR%" cmd /k ""%PY_CMD%" -m uvicorn main:app --port 8000"

echo [2/2] Launching Vite frontend on port 5173...
start "CompostIQ Frontend (:5173)" /D "%FRONTEND_DIR%" cmd /k "npm run dev"

echo.
echo Waiting for servers to initialize...
timeout /t 3 /nobreak >nul
start "" "http://localhost:5173"

echo.
echo Demo is launching at http://localhost:5173
echo Close the backend and frontend terminal windows to stop.
endlocal
