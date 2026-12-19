@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0deploy-g0.ps1"
if errorlevel 1 echo Deployment check stopped. Review the message above.
pause
