@echo off
setlocal
pushd "%~dp0" || exit /b 1
title Highlight Server

if "%~1"=="--dev" goto :dev
if "%~1"=="--build" goto :build
goto :server

:dev
call "%~dp0scripts\dev.bat"
popd
exit /b %ERRORLEVEL%

:build
call "%~dp0scripts\build.bat"
if %errorlevel% neq 0 (
    echo aborting...
    pause
    popd
    exit /b 1
)

:server
call "%~dp0ascii.bat"
echo.
echo Starting Server...

set IP=
for /f "usebackq tokens=*" %%a in (`powershell -NoProfile -Command "[System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback' -and $_.Description -notmatch 'Virtual|VMware|Hyper-V|WSL|TAP' } | ForEach-Object { $_.GetIPProperties().UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.Address.ToString() } } | Select-Object -First 1"`) do (
    set IP=%%a
)

if "%IP%"=="" (
    for /f "tokens=4" %%a in ('route print -4 ^| find " 0.0.0.0" ^| findstr /v "192.168.190. 192.168.187. 192.168.56. 169.254. Default"') do (
        set IP=%%a
        goto :found_ip
    )
)

:found_ip
if "%IP%"=="" set IP=127.0.0.1
set IP=%IP: =%

echo.
echo ========================================================
echo   Hi-Light StudioFlow Server
echo ========================================================
echo.
echo  CLIENT port 8090 - students / guest Wi-Fi (kiosk only):
echo    - Registration:    http://%IP%:8090
echo.
echo  STAFF port 8091 - staff network only (never the guest Wi-Fi):
echo    - Stations:        http://%IP%:8091
echo    - Admin Dashboard: http://%IP%:8091/_/
echo    - On this PC:      http://localhost:8091
echo.
echo  Router: let the guest network reach %IP%:8090 only.
echo ========================================================
echo.

:: The stations, the printed QR codes and the Photo Floor laptops reach this PC by its address. When it
:: changes (the router gave this PC a new one), every bookmark stops working, and the laptops lose their
:: Auto-send setup (the browser ties the folder access and its saved choices to the address).
set LAST_IP=
if exist "%~dp0pb_data\last_lan_ip.txt" set /p LAST_IP=<"%~dp0pb_data\last_lan_ip.txt"
if not "%LAST_IP%"=="" if not "%LAST_IP%"=="%IP%" (
    echo  ********************************************************
    echo   WARNING: this PC's address CHANGED: %LAST_IP%  -^>  %IP%
    echo   Stations bookmarked at http://%LAST_IP%:8091 can't reach StudioFlow.
    echo   Photo Floor laptops: open the new address, set the Chrome flag
    echo   "Insecure origins treated as secure" to http://%IP%:8091 and
    echo   choose the EOS folder again. Printed QR codes point to the old address.
    echo   To stop this happening: reserve this address for this PC in the
    echo   router ^(DHCP reservation^) or give the PC a fixed IP.
    echo  ********************************************************
    echo.
)
if exist "%~dp0pb_data" if not "%IP%"=="127.0.0.1" (echo %IP%)>"%~dp0pb_data\last_lan_ip.txt"

:: Client port: the kiosk build plus only the calls the kiosk makes (scripts\client-gateway.cjs).
:: studioflow-gateway.exe is that gateway built into one program (npm run build:gateway), so this PC
:: needs no Node.js. Without the exe, Node.js runs the script instead.
set "GATEWAY="
if exist "%~dp0studioflow-gateway.exe" (
    set "GATEWAY="%~dp0studioflow-gateway.exe""
) else (
    where node >nul 2>&1
    if not errorlevel 1 set "GATEWAY=node "%~dp0scripts\client-gateway.cjs""
)

if not defined GATEWAY (
    echo [ERROR] The client port 8090 can't start: studioflow-gateway.exe is missing from this folder.
    echo         Copy it here from the PC that built StudioFlow ^(npm run build:gateway^),
    echo         or students will not be able to register.
    echo.
) else if not exist "%~dp0pb_public_kiosk\index.html" (
    echo [WARN] No kiosk build in pb_public_kiosk. Run "run.bat --build" so port 8090 has a page to show.
    echo.
)

:: Copies left running by an earlier start (its window closed with X, or run.bat started again):
:: close them first, so there is one gateway and one owner sync, running this version's code.
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -like '*--http=0.0.0.0:8090*' -or $_.CommandLine -like '*owner-sync.mjs*') } | ForEach-Object { taskkill /pid $_.ProcessId /t /f }" >nul 2>&1

if not exist "%~dp0logs" mkdir "%~dp0logs"
if defined GATEWAY (
    echo Launching the client gateway on 0.0.0.0:8090 ^(hidden, log: logs\gateway.log^)...
    set "SF_CMD=%GATEWAY% --http=0.0.0.0:8090 --upstream=http://127.0.0.1:8091 --publicDir="%~dp0pb_public_kiosk" >> "%~dp0logs\gateway.log" 2>&1"
    powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath $env:ComSpec -ArgumentList ('/c \"' + $env:SF_CMD + '\"')"
)

:: Owner Online: when its settings exist, the owner sync sends the figures and Excel files to the
:: owner's website whenever this PC has internet (scripts\owner-sync, see its README). It waits and
:: retries while the server is still starting or the internet is down.
if exist "%~dp0scripts\owner-sync\owner-sync.config.json" (
    where node >nul 2>&1
    if not errorlevel 1 (
        echo Launching the owner sync ^(hidden, log: logs\owner-sync.log^)...
        set "SF_CMD=node "%~dp0scripts\owner-sync\owner-sync.mjs" >> "%~dp0logs\owner-sync.log" 2>&1"
        powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -WorkingDirectory '%~dp0' -FilePath $env:ComSpec -ArgumentList ('/c \"' + $env:SF_CMD + '\"')"
    )
)

echo Launching PocketBase on 0.0.0.0:8091 ^(staff port^)...

:: Bind to 0.0.0.0 so all physical network adapters accept connections
"%~dp0pocketbase.exe" serve --http="0.0.0.0:8091" --publicDir="%~dp0pb_public"

set "SERVER_RESULT=%ERRORLEVEL%"
:: The staff server stopped: stop the client gateway and the owner sync with it.
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -like '*--http=0.0.0.0:8090*' -or $_.CommandLine -like '*owner-sync.mjs*') } | ForEach-Object { taskkill /pid $_.ProcessId /t /f }" >nul 2>&1
pause
popd
exit /b %SERVER_RESULT%
