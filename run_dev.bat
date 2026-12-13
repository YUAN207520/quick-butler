@echo off
set PATH=D:\Tools\w64devkit\w64devkit\bin;D:\tools\rust\cargo\bin;%PATH%
set CARGO_HOME=D:\tools\rust\cargo
set RUSTUP_HOME=D:\tools\rust\rustup
cd /d D:\uidq3834\AI\AI-demo\quick-butler
npx tauri dev > dev.log 2>&1
echo EXIT=%ERRORLEVEL% >> dev.log