@echo off
setlocal EnableExtensions
title SINGULYAR - Local EIR
set "REPO_URL=https://github.com/rtynbirf/singulyar/archive/refs/heads/feat/eir-live-discovery-agent-pipeline-v0.2.zip"
set "WORK=%LOCALAPPDATA%\SINGULYAR\EIR"
set "ZIP=%TEMP%\singulyar-eir-runtime.zip"
set "ROOT=%WORK%\singulyar-feat-eir-live-discovery-agent-pipeline-v0.2"
set "PKG=%ROOT%\БИБЛИОТЕКИ\рантайм-намерений"
set "LOGDIR=%WORK%\logs"
set "LOG=%LOGDIR%\eir-local.log"
set "PYTHON_EXE="

if not exist "%WORK%" mkdir "%WORK%" >nul 2>&1
if not exist "%LOGDIR%" mkdir "%LOGDIR%" >nul 2>&1
if not exist "%WORK%" goto :fail_storage

where py >nul 2>&1
if not errorlevel 1 set "PYTHON_EXE=py -3"
if not defined PYTHON_EXE (
  where python >nul 2>&1
  if not errorlevel 1 set "PYTHON_EXE=python"
)
if not defined PYTHON_EXE (
  echo Python 3 not found. Attempting a per-user install with Windows Package Manager...
  where winget.exe >nul 2>&1
  if errorlevel 1 goto :fail_python
  winget.exe install --id Python.Python.3.12 --exact --scope user --silent --accept-package-agreements --accept-source-agreements >nul
  if errorlevel 1 goto :fail_python
  if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PYTHON_EXE="%LOCALAPPDATA%\Programs\Python\Python312\python.exe""
  if not defined PYTHON_EXE goto :fail_python
)

if not exist "%PKG%\src\local_eir_http.py" (
  echo [1/4] Downloading the project snapshot...
  curl.exe -fL --retry 2 --connect-timeout 15 "%REPO_URL%" -o "%ZIP%" >nul
  if errorlevel 1 goto :fail_download
  powershell.exe -NoProfile -NonInteractive -Command ^
    "Expand-Archive -LiteralPath '%ZIP%' -DestinationPath '%WORK%\extract' -Force; $d=Get-ChildItem '%WORK%\extract' -Directory | Select-Object -First 1; if(-not $d){exit 2}; if(Test-Path '%ROOT%'){Remove-Item '%ROOT%' -Recurse -Force}; Move-Item $d.FullName '%ROOT%'; Remove-Item '%WORK%\extract' -Recurse -Force; Remove-Item '%ZIP%' -Force"
  if errorlevel 1 goto :fail_extract
)
if not exist "%PKG%\src\local_eir_http.py" goto :fail_layout

echo [2/4] Checking local EIR health...
powershell.exe -NoProfile -NonInteractive -Command ^
  "try {$r=Invoke-RestMethod -Uri 'http://127.0.0.1:8765/health' -TimeoutSec 2; if($r.status -eq 'READY'){exit 0}} catch {}; exit 1" >nul 2>&1
if not errorlevel 1 goto :already_running

echo [3/4] Starting loopback-only Python EIR...
set "PYTHONPATH=%PKG%\src"
start "SINGULYAR Local EIR" /min cmd.exe /d /c "cd /d ""%PKG%"" ^&^& %PYTHON_EXE% -m local_eir_http --db ""%WORK%\eir-local.sqlite3"" --host 127.0.0.1 --port 8765 >> ""%LOG%"" 2^>^&1"
set "READY="
for /L %%I in (1,1,20) do (
  powershell.exe -NoProfile -NonInteractive -Command ^
    "try {$r=Invoke-RestMethod -Uri 'http://127.0.0.1:8765/health' -TimeoutSec 2; if($r.status -eq 'READY'){exit 0}} catch {}; exit 1" >nul 2>&1
  if not errorlevel 1 set "READY=1"
  if defined READY goto :ready
  timeout /t 1 /nobreak >nul
)
goto :fail_health

:already_running
echo Local EIR is already running.
goto :open_page

:ready
echo Local EIR is READY at http://127.0.0.1:8765/health

:open_page
echo [4/4] Opening SINGULYAR...
start "" "https://rtynbirf.github.io/singulyar/index.html"
echo.
echo Done. SQLite state: "%WORK%\eir-local.sqlite3"
echo Service log: "%LOG%"
echo The service accepts route proposals only; it does not execute doors.
echo Close the separate "SINGULYAR Local EIR" console to stop the service.
exit /b 0

:fail_storage
echo ERROR: Cannot create the local working directory: "%WORK%"
exit /b 10
:fail_python
echo ERROR: Python 3.12 could not be found or installed. This launcher requires winget for automatic per-user installation.
exit /b 11
:fail_download
echo ERROR: Could not download the project snapshot. Check network access and retry.
exit /b 12
:fail_extract
echo ERROR: Could not unpack the project snapshot.
exit /b 13
:fail_layout
echo ERROR: Downloaded project does not contain the expected EIR service.
exit /b 14
:fail_health
echo ERROR: EIR did not become READY. Inspect "%LOG%" for the startup error.
exit /b 15
