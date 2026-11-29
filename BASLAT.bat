@echo off
title Shaz
echo [Shaz] Sistem baslatiliyor...
cd /d "%~dp0"

if not exist "node_modules" (
    echo [Shaz] Paketler yukleniyor...
    call npm.cmd install
)

echo [Shaz] Guncel kodlar derleniyor...
call npm.cmd run build

set NODE_ENV=production
call .\node_modules\.bin\electron.cmd .
exit

