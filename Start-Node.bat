@echo off
REM Force SillyBunny to use Node.js instead of Bun.
REM Use this if Bun causes high CPU usage on your platform.
setlocal enabledelayedexpansion
pushd %~dp0
REM SillyBunny: Node.js reads NODE_COMPILE_CACHE when a process starts, so an unchecked external value is cleared before any Node.js process runs.
set "SILLYBUNNY_REQUESTED_COMPILE_CACHE=!NODE_COMPILE_CACHE!"
set "NODE_COMPILE_CACHE="

REM Prepend common Node.js install locations so double-click launches still find
REM Node when the launching shell inherited a stale PATH (e.g. right after install,
REM before Explorer refreshes environment variables). Mirrors the PATH augmentation
REM Start.bat applies for Bun/Git discovery.
set "PATH=%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%APPDATA%\npm;%LocalAppData%\Volta\bin;%USERPROFILE%\scoop\shims;%PATH%"

set "RUNTIME_CMD="
if exist "%ProgramFiles%\nodejs\node.exe" (
    set "RUNTIME_CMD=%ProgramFiles%\nodejs\node.exe"
) else if exist "!ProgramFiles(x86)!\nodejs\node.exe" (
    set "RUNTIME_CMD=!ProgramFiles(x86)!\nodejs\node.exe"
) else if exist "%LocalAppData%\Volta\bin\node.exe" (
    set "RUNTIME_CMD=%LocalAppData%\Volta\bin\node.exe"
) else if exist "%USERPROFILE%\scoop\shims\node.exe" (
    set "RUNTIME_CMD=%USERPROFILE%\scoop\shims\node.exe"
) else (
    for /f "delims=" %%I in ('where node 2^>nul') do if not defined RUNTIME_CMD set "RUNTIME_CMD=%%I"
)
if not defined RUNTIME_CMD (
    echo Node.js was not found in PATH.
    echo Install Node.js from https://nodejs.org/ or use Start.bat for Bun.
    echo If you just installed Node.js, restart your PC or relaunch from a fresh
    echo Command Prompt so the updated PATH is picked up.
    goto end
)

set "_has_npm=0"
if exist "%ProgramFiles%\nodejs\npm.cmd" (
    set "_has_npm=1"
) else if exist "!ProgramFiles(x86)!\nodejs\npm.cmd" (
    set "_has_npm=1"
) else if exist "%APPDATA%\npm\npm.cmd" (
    set "_has_npm=1"
) else if exist "%LocalAppData%\Volta\bin\npm.exe" (
    set "_has_npm=1"
) else if exist "%USERPROFILE%\scoop\shims\npm.cmd" (
    set "_has_npm=1"
) else if exist "%USERPROFILE%\scoop\shims\npm.exe" (
    set "_has_npm=1"
) else (
    where npm > nul 2>&1
    if !errorlevel! equ 0 set "_has_npm=1"
)
if "!_has_npm!"=="0" (
    echo npm was not found in PATH.
    echo Install a complete Node.js distribution from https://nodejs.org/
    goto end
)

set NODE_ENV=production
set SILLYBUNNY_LAUNCHER=1
set "_dependency_profile=node-production"
if exist node_modules\eslint\package.json set "_dependency_profile=node-development"

set "_force_init=0"
if /I "!SILLYBUNNY_FORCE_INIT!"=="1" set "_force_init=1"
if /I "!SILLYBUNNY_FORCE_INIT!"=="true" set "_force_init=1"
if /I "!SILLYBUNNY_FORCE_INIT!"=="yes" set "_force_init=1"
if /I "!SILLYBUNNY_FORCE_INIT!"=="on" set "_force_init=1"

set "_boot_stamp_file=node_modules\.cache\.sillybunny-boot-stamp"
call :compute_boot_stamp
set "_warm_boot_hit=0"
if "!_force_init!"=="0" if defined _boot_stamp if exist "!_boot_stamp_file!" if exist "node_modules\.sillybunny-dependencies.json" if exist "config.yaml" if exist "public\index.html" if not exist "config.conf" (
    set "_runtime_pkgs_ok=1"
    if not exist "node_modules\express\package.json" set "_runtime_pkgs_ok=0"
    if not exist "node_modules\send\package.json" set "_runtime_pkgs_ok=0"
    if not exist "node_modules\serve-static\package.json" set "_runtime_pkgs_ok=0"
    if exist "node_modules\mime\package.json" if not exist "node_modules\send\node_modules\mime\package.json" set "_runtime_pkgs_ok=0"
    if "!_dependency_profile!"=="node-development" if not exist "node_modules\@eslint\eslintrc\package.json" set "_runtime_pkgs_ok=0"
    if "!_runtime_pkgs_ok!"=="1" (
        set "_saved_boot_stamp="
        set /p _saved_boot_stamp=<"!_boot_stamp_file!"
        if "!_saved_boot_stamp!"=="!_boot_stamp!" set "_warm_boot_hit=1"
    )
)

if "!_warm_boot_hit!"=="1" (
    echo Dependencies are up to date.
) else (
    node scripts\dependency-state.js check !_dependency_profile! > nul 2>&1
    if !errorlevel! neq 0 (
        if "!_dependency_profile!"=="node-development" (
            echo Installing packages via npm including development tooling ^(Node.js mode^)...
        ) else (
            echo Installing packages via npm ^(Node.js mode^)...
        )
        REM SillyBunny: NODE_ENV=production makes npm omit devDependencies unless --include=dev is explicit.
        if exist package-lock.json (
            if "!_dependency_profile!"=="node-development" (
                call npm ci --no-audit --no-fund --include=dev --loglevel=error
            ) else (
                call npm ci --no-audit --no-fund --omit=dev --loglevel=error
            )
        ) else (
            if "!_dependency_profile!"=="node-development" (
                call npm install --no-audit --no-fund --include=dev --loglevel=error
            ) else (
                call npm install --no-audit --no-fund --omit=dev --loglevel=error
            )
        )
        if !errorlevel! neq 0 goto end
        node scripts\dependency-state.js mark !_dependency_profile!
        if !errorlevel! neq 0 goto end
    ) else (
        echo Dependencies are up to date.
    )
    node "%~dp0src\server-init.js"
    if !errorlevel! neq 0 goto end
    call :compute_boot_stamp
    if defined _boot_stamp (
        if not exist "node_modules\.cache" mkdir "node_modules\.cache" > nul 2>&1
        (echo(!_boot_stamp!)>"!_boot_stamp_file!"
    )
)

echo Entering SillyBunny (Node.js mode)...
set NODE_NO_WARNINGS=1
REM SillyBunny: disable delayed expansion while setting the cache path so exclamation marks in paths stay literal.
setlocal disabledelayedexpansion
REM SillyBunny: Windows uses only the default folder. It shares the trust of the install's own JavaScript, and the owner and ACL of another folder cannot be checked cheaply.
set "NODE_COMPILE_CACHE=%~dp0node_modules\.cache\sillybunny-v8"
call :warn_ignored_compile_cache
set "SILLYBUNNY_REQUESTED_COMPILE_CACHE="

:server_loop
node --no-warnings server.js %*
set "_server_exit=%errorlevel%"
if "%_server_exit%"=="75" (
    echo.
    echo [SillyBunny] Restarting server...
    set SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH=1
    goto server_loop
)
endlocal

:end
pause
popd
endlocal
goto :eof

:compute_boot_stamp
set "_boot_stamp="
set "_git_dir="
if exist ".git\HEAD" (
    set "_git_dir=.git"
) else if exist ".git" (
    set "_gitfile_line="
    set /p _gitfile_line=<".git"
    if /I "!_gitfile_line:~0,8!"=="gitdir: " (
        set "_git_dir=!_gitfile_line:~8!"
        set "_git_dir=!_git_dir:/=\!"
    )
)
set "_head_state=nogit"
set "_packed_refs_file="
set "_head_unresolved=0"
if defined _git_dir if exist "!_git_dir!\HEAD" (
    set /p _head_state=<"!_git_dir!\HEAD"
    if "!_head_state:~0,5!"=="ref: " (
        set "_head_ref_posix=!_head_state:~5!"
        set "_head_ref=!_head_ref_posix:/=\!"
        if /I "!_head_ref_posix!"=="refs/heads/.invalid" (
            set "_head_unresolved=1"
        ) else if exist "!_git_dir!\!_head_ref!" (
            set "_head_sha="
            set /p _head_sha=<"!_git_dir!\!_head_ref!"
            set "_head_state=!_head_state!@!_head_sha!"
        ) else if exist "!_git_dir!\commondir" (
            set "_common_rel="
            set /p _common_rel=<"!_git_dir!\commondir"
            set "_common_rel=!_common_rel:/=\!"
            if exist "!_git_dir!\!_common_rel!\!_head_ref!" (
                set "_head_sha="
                set /p _head_sha=<"!_git_dir!\!_common_rel!\!_head_ref!"
                set "_head_state=!_head_state!@!_head_sha!"
            ) else if exist "!_common_rel!\!_head_ref!" (
                set "_head_sha="
                set /p _head_sha=<"!_common_rel!\!_head_ref!"
                set "_head_state=!_head_state!@!_head_sha!"
            ) else if exist "!_git_dir!\!_common_rel!\packed-refs" (
                set "_packed_refs_file=!_git_dir!\!_common_rel!\packed-refs"
            ) else if exist "!_common_rel!\packed-refs" (
                set "_packed_refs_file=!_common_rel!\packed-refs"
            ) else (
                set "_head_unresolved=1"
            )
        ) else if exist "!_git_dir!\packed-refs" (
            set "_packed_refs_file=!_git_dir!\packed-refs"
        ) else (
            set "_head_unresolved=1"
        )
    )
)
if defined _packed_refs_file (
    set "_packed_sha="
    for /f "eol=# tokens=1,2" %%A in ('findstr /L /C:" !_head_ref_posix!" "!_packed_refs_file!" 2^>nul') do (
        if "%%B"=="!_head_ref_posix!" set "_packed_sha=%%A"
    )
    if defined _packed_sha (
        set "_head_state=!_head_state!@!_packed_sha!"
    ) else (
        set "_head_unresolved=1"
    )
)
if "!_head_unresolved!"=="1" exit /b 0
set "_files_state="
for %%P in ("package.json" "package-lock.json" "bun.lock" "default\config.yaml" "config.yaml" "scripts\dependency-state.js" "src\server-init.js" "src\config-init.js" "node_modules\mime\package.json" "node_modules\send\node_modules\mime\package.json" "node_modules\.sillybunny-dependencies.json") do (
    if exist %%P (
        for %%F in (%%P) do set "_files_state=!_files_state!;%%~P=%%~tF:%%~zF"
    ) else (
        set "_files_state=!_files_state!;%%~P=missing"
    )
)
set "_boot_stamp=v1;!_dependency_profile!;!NODE_ENV!;!_head_state!!_files_state!"
exit /b 0

:warn_ignored_compile_cache
REM Delayed expansion keeps quotes, ampersands, carets and percent signs in the captured value literal.
setlocal enabledelayedexpansion
if defined SILLYBUNNY_REQUESTED_COMPILE_CACHE if /i not "!SILLYBUNNY_REQUESTED_COMPILE_CACHE!"=="!NODE_COMPILE_CACHE!" (
    echo [SillyBunny] Ignoring NODE_COMPILE_CACHE: on Windows only the default compile cache folder is used.
)
endlocal
exit /b 0
