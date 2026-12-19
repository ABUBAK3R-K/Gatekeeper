@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0run-g0.ps1"
if errorlevel 1 (
  echo Foundation setup stopped. See the error above.
) else (
  echo Branch published. See https://github.com/ABUBAK3R-K/Gatekeeper/actions
)
pause
