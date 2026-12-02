@echo off
setlocal
if "%~1"=="" exit /b 2
if "%~2"=="" exit /b 2
set "SDK=%~f1"
set "BUILD=%~f2"
set "BRIDGE=%~dp0"
if not exist "%SDK%\Headers\AE_GeneralPlug.h" exit /b 2
if not exist "%BUILD%" mkdir "%BUILD%" || exit /b 1
pushd "%BUILD%" || exit /b 1
cl /nologo /I "%SDK%\Headers" /EP "%BRIDGE%AEffectMCPBridge.r" > bridge.rr || exit /b 1
"%SDK%\Resources\PiPLtool.exe" bridge.rr bridge.rrc || exit /b 1
cl /nologo /D MSWindows /EP bridge.rrc > bridge.rc || exit /b 1
rc /nologo /fo bridge.res bridge.rc || exit /b 1
cl /nologo /std:c++17 /EHsc /O2 /LD /D MSWindows /D _WINDOWS /I "%SDK%\Headers" /I "%SDK%\Headers\SP" "%BRIDGE%AEffectMCPBridge.cpp" bridge.res /link /OUT:AEffectMCPBridge.aex || exit /b 1
popd
