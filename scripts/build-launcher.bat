@echo off
setlocal
:: Builds StudioFlow.exe (the windowless launcher, launcher\StudioFlow.cs) with the C# compiler that
:: ships with Windows (.NET Framework 4.x): no SDK, no Node.js. The exe goes in the project folder.
pushd "%~dp0.." || exit /b 1
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
    echo [ERROR] csc.exe not found. .NET Framework 4.x is part of Windows 10 / 11, so this PC looks damaged.
    popd
    exit /b 1
)
set "ICONARG="
if exist "public\logo\hi-light-studio.ico" set "ICONARG=/win32icon:public\logo\hi-light-studio.ico"
"%CSC%" /nologo /target:winexe /optimize+ /out:StudioFlow.exe %ICONARG% /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll launcher\StudioFlow.cs
set "R=%ERRORLEVEL%"
popd
if not "%R%"=="0" (
    echo [ERROR] Launcher build failed.
    exit /b %R%
)
echo [OK] StudioFlow.exe built.
exit /b 0
