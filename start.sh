#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$SCRIPT_DIR"

HOST_OS="$(uname -s 2>/dev/null || echo Unknown)"
export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
macos_node_bin="${SILLYBUNNY_NODE_INSTALL:-$HOME/.sillybunny/node}/bin"

is_truthy() {
    local value
    value="$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]')"

    case "$value" in
        1|true|yes|on)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

# SillyBunny: the Android app (android/) sets this. It bundles git, Node.js and
# npm, so it skips the Termux, prerequisite and runtime detection paths.
is_android_app() {
    [[ "${SILLYBUNNY_ANDROID_APP:-}" == 1 ]]
}

is_termux() {
    # SillyBunny: the Android app ships its own tools and paths, so it never takes
    # the Termux paths, even with a Termux variable set.
    if is_android_app; then
        return 1
    fi

    [[ -n "${TERMUX_VERSION:-}" || "${PREFIX:-}" == /data/data/com.termux/files/usr ]]
}

is_termux_shared_storage_repo() {
    if ! is_termux; then
        return 1
    fi

    case "$SCRIPT_DIR" in
        /storage/*|/sdcard/*)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

refresh_launcher_paths() {
    if [[ -d "$BUN_INSTALL/bin" ]]; then
        case ":$PATH:" in
            *":$BUN_INSTALL/bin:"*) ;;
            *) export PATH="$BUN_INSTALL/bin:$PATH" ;;
        esac
    fi

    # install-prerequisites.sh installs Node.js here on macOS when no system Node exists.
    if [[ "$HOST_OS" == Darwin && -d "$macos_node_bin" ]]; then
        case ":$PATH:" in
            *":$macos_node_bin:"*) ;;
            *) export PATH="$macos_node_bin:$PATH" ;;
        esac
    fi
}

prefer_node_runtime() {
    # Forced via environment variable
    if is_truthy "${SILLYBUNNY_USE_NODE:-}"; then
        return 0
    fi

    # Forced Bun override for users who accept the ARM/macOS CPU tradeoff
    if is_truthy "${SILLYBUNNY_USE_BUN:-}"; then
        return 1
    fi

    # SillyBunny: every APK bundles Node.js, and a release APK bundles Bun too. The app always sets
    # SILLYBUNNY_USE_BUN or SILLYBUNNY_USE_NODE, so the two checks above decide there. This default only applies when
    # the script runs by hand in the app's environment, where Node.js is the one runtime that is always present.
    if is_android_app; then
        return 0
    fi

    # Termux always prefers Node unless overridden
    if is_termux; then
        case "${SILLYBUNNY_TERMUX_RUNTIME:-auto}" in
            bun) return 1 ;;
            *) return 0 ;;
        esac
    fi

    # macOS and ARM platforms: Bun has high idle CPU usage (oven-sh/bun#26415)
    # Auto-switch to Node.js if available
    # SillyBunny: fall back to uname -s when prefer_node_runtime is sourced standalone in tests.
    local os arch
    os="${HOST_OS:-$(uname -s 2>/dev/null || echo Unknown)}"
    arch="$(uname -m 2>/dev/null || echo Unknown)"

    case "$os" in
        Darwin)
            # macOS — Bun CPU bug confirmed on all Mac architectures. The
            # prerequisites step installs Node.js here when it is missing.
            echo "[SillyBunny] macOS detected — using Node.js to avoid Bun CPU overhead (oven-sh/bun#26415)"
            return 0
            ;;
    esac

    case "$arch" in
        aarch64|arm64|armv7l|armv8l)
            # ARM — Bun event loop issue causes 90%+ idle CPU
            if command -v node >/dev/null 2>&1; then
                echo "[SillyBunny] ARM platform detected — using Node.js to avoid Bun CPU overhead (oven-sh/bun#26415)"
                return 0
            fi
            ;;
    esac

    return 1
}

resolve_runtime_command() {
    local runtime_kind="${1:-bun}"

    if [[ "$runtime_kind" == node ]]; then
        if command -v node >/dev/null 2>&1; then
            command -v node
            return 0
        fi

        return 1
    fi

    if command -v bun >/dev/null 2>&1; then
        command -v bun
        return 0
    fi

    if [[ -x "$BUN_INSTALL/bin/bun" ]]; then
        printf '%s\n' "$BUN_INSTALL/bin/bun"
        return 0
    fi

    return 1
}

resolve_package_manager_command() {
    local runtime_kind="${1:-bun}"

    if [[ "$runtime_kind" == node ]]; then
        if command -v npm >/dev/null 2>&1; then
            command -v npm
            return 0
        fi

        return 1
    fi

    resolve_runtime_command bun
}

have_required_prerequisites() {
    if (( auto_update_enabled )) && [[ -e "$SCRIPT_DIR/.git" ]]; then
        local git_cmd=""
        if ! git_cmd="$(command -v git 2>/dev/null)"; then
            return 1
        fi
        if [[ "$HOST_OS" == Darwin && "$git_cmd" == /usr/bin/git ]]; then
            if ! xcode-select -p >/dev/null 2>&1 && [[ ! -x /Library/Developer/CommandLineTools/usr/bin/git ]]; then
                return 1
            fi
        fi
    fi

    if (( self_update_only )); then
        return 0
    fi

    if [[ "$runtime_kind" == node ]]; then
        command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1
        return $?
    fi

    if is_termux; then
        local termux_prefix="${PREFIX:-/data/data/com.termux/files/usr}"
        local glibc_root="${GLIBC_ROOT:-$termux_prefix/glibc}"
        resolve_runtime_command bun >/dev/null 2>&1 \
            && [[ -x "$BUN_INSTALL/bin/buno" && -f "$BUN_INSTALL/lib/bun-shim.so" ]] \
            && (command -v grun >/dev/null 2>&1 || [[ -x "$termux_prefix/bin/grun" ]]) \
            && compgen -G "$glibc_root/lib/ld-linux-*.so.*" >/dev/null 2>&1
        return $?
    fi

    resolve_runtime_command bun >/dev/null 2>&1
}

has_warm_boot_runtime_packages() {
    [[ -f "$SCRIPT_DIR/node_modules/express/package.json" ]] \
        && [[ -f "$SCRIPT_DIR/node_modules/send/package.json" ]] \
        && [[ -f "$SCRIPT_DIR/node_modules/serve-static/package.json" ]] \
        || return 1

    if [[ -f "$SCRIPT_DIR/node_modules/mime/package.json" ]] \
        && [[ ! -f "$SCRIPT_DIR/node_modules/send/node_modules/mime/package.json" ]]; then
        return 1
    fi

    if [[ "$dependency_profile" == *development ]] \
        && [[ ! -f "$SCRIPT_DIR/node_modules/@eslint/eslintrc/package.json" ]]; then
        return 1
    fi

    return 0
}

compute_boot_stamp() {
    local git_dir="" head_state="nogit" line="" ref_rel="" ref_sha="" common_rel=""
    local existing_files=() missing_files="" stat_out="" path_item

    if [[ -d "$SCRIPT_DIR/.git" ]]; then
        git_dir="$SCRIPT_DIR/.git"
    elif [[ -f "$SCRIPT_DIR/.git" ]]; then
        IFS= read -r line < "$SCRIPT_DIR/.git" || line=""
        line="${line%$'\r'}"
        if [[ "$line" == gitdir:\ * ]]; then
            git_dir="${line#gitdir: }"
            if [[ "$git_dir" != /* ]]; then
                git_dir="$SCRIPT_DIR/$git_dir"
            fi
        fi
    fi

    if [[ -n "$git_dir" && -f "$git_dir/HEAD" ]]; then
        IFS= read -r head_state < "$git_dir/HEAD" || head_state=""
        head_state="${head_state%$'\r'}"
        if [[ "$head_state" == "ref: "* ]]; then
            ref_rel="${head_state#ref: }"
            if [[ -f "$git_dir/$ref_rel" ]]; then
                IFS= read -r ref_sha < "$git_dir/$ref_rel" || ref_sha=""
                head_state="$head_state@${ref_sha%$'\r'}"
            elif [[ -f "$git_dir/commondir" ]]; then
                IFS= read -r common_rel < "$git_dir/commondir" || common_rel=""
                common_rel="${common_rel%$'\r'}"
                if [[ "$common_rel" != /* ]]; then
                    common_rel="$git_dir/$common_rel"
                fi
                if [[ -f "$common_rel/$ref_rel" ]]; then
                    IFS= read -r ref_sha < "$common_rel/$ref_rel" || ref_sha=""
                    head_state="$head_state@${ref_sha%$'\r'}"
                elif [[ -f "$common_rel/packed-refs" ]]; then
                    existing_files+=("$common_rel/packed-refs")
                fi
            elif [[ -f "$git_dir/packed-refs" ]]; then
                existing_files+=("$git_dir/packed-refs")
            fi
        fi
    fi

    # server-init.js migrates the config.yaml in the server folder whatever
    # --configPath or --global say, so that file belongs in the stamp. Both
    # locations of mime are inputs because dependency-state.js check fails when
    # send can resolve neither, and has_warm_boot_runtime_packages cannot tell.
    for path_item in \
        package.json \
        package-lock.json \
        bun.lock \
        default/config.yaml \
        config.yaml \
        scripts/dependency-state.js \
        src/server-init.js \
        src/config-init.js \
        node_modules/mime/package.json \
        node_modules/send/node_modules/mime/package.json \
        node_modules/.sillybunny-dependencies.json; do
        if [[ -f "$SCRIPT_DIR/$path_item" ]]; then
            existing_files+=("$path_item")
        else
            missing_files="$missing_files;$path_item=missing"
        fi
    done

    if (( ${#existing_files[@]} > 0 )); then
        if [[ "$HOST_OS" == Darwin ]]; then
            stat_out="$(stat -f '%N=%m:%z' "${existing_files[@]}" 2>/dev/null | tr '\n' ';')" || stat_out=""
            if [[ -z "$stat_out" ]]; then
                stat_out="$(stat -c '%n=%Y:%s' "${existing_files[@]}" 2>/dev/null | tr '\n' ';')" || stat_out=""
            fi
        else
            stat_out="$(stat -c '%n=%Y:%s' "${existing_files[@]}" 2>/dev/null | tr '\n' ';')" || stat_out=""
            if [[ -z "$stat_out" ]]; then
                stat_out="$(stat -f '%N=%m:%z' "${existing_files[@]}" 2>/dev/null | tr '\n' ';')" || stat_out=""
            fi
        fi
        if [[ -z "$stat_out" ]]; then
            return 0
        fi
    fi

    # SillyBunny: include APK versionCode in warm-boot stamp so APK runtime upgrades invalidate it.
    local android_stamp=""
    if [[ "${SILLYBUNNY_ANDROID_APP:-}" == 1 ]]; then
        android_stamp=";apk=${SILLYBUNNY_ANDROID_APP_VERSION_CODE:-}"
    fi

    printf 'v1;%s;%s;%s;%s;%s%s%s\n' \
        "$runtime_kind" \
        "$dependency_profile" \
        "${NODE_ENV:-}" \
        "$head_state" \
        "$stat_out" \
        "$missing_files" \
        "$android_stamp"
}

self_update_requested=0
self_update_only=0
skip_auto_update=0
server_args=()

while (($#)); do
    case "$1" in
        --self-update)
            self_update_requested=1
            ;;
        --self-update-only)
            self_update_requested=1
            self_update_only=1
            ;;
        --skip-self-update)
            skip_auto_update=1
            ;;
        --)
            shift
            server_args+=("$@")
            break
            ;;
        *)
            server_args+=("$1")
            ;;
    esac
    shift
done

if (( ! self_update_only )) && is_termux_shared_storage_repo; then
    echo "[SillyBunny] Termux installs must stay in your Termux home, not Android shared storage." >&2
    echo "[SillyBunny] Android blocks the node_modules links Bun and npm need under paths like /storage/emulated/0." >&2
    echo "[SillyBunny] Reclone into '$HOME/SillyBunny', then rerun this launcher. Use 'termux-setup-storage' only to grant file access." >&2
    exit 1
fi

refresh_launcher_paths

auto_update_enabled=0
if (( self_update_requested )); then
    auto_update_enabled=1
elif (( ! skip_auto_update )) && is_truthy "${SILLYBUNNY_AUTO_UPDATE:-1}"; then
    auto_update_enabled=1
fi

prereq_args=()
if (( self_update_only )); then
    prereq_args+=(--skip-bun)
fi

runtime_kind=bun
if (( ! self_update_only )) && prefer_node_runtime; then
    runtime_kind=node
    prereq_args+=(--require-node-runtime --skip-bun)
fi

if (( auto_update_enabled )) && [[ -e "$SCRIPT_DIR/.git" ]]; then
    prereq_args+=(--require-git)
fi

prerequisites_checked=0

# install-prerequisites.sh runs the runtimes (bun --version, node --version) and repairs one that fails,
# which the existence test in have_required_prerequisites does not do.
run_prerequisite_check() {
    prerequisites_checked=1
    if (( ${#prereq_args[@]} )); then
        bash "$SCRIPT_DIR/scripts/install-prerequisites.sh" "${prereq_args[@]}"
    else
        bash "$SCRIPT_DIR/scripts/install-prerequisites.sh"
    fi
    refresh_launcher_paths
}

if is_android_app; then
    # SillyBunny: the APK ships every prerequisite, and the download tools the
    # installer relies on may not exist on Android.
    prerequisites_checked=1
else
    if ! have_required_prerequisites; then
        run_prerequisite_check
    fi
fi

if (( self_update_requested )); then
    bash "$SCRIPT_DIR/scripts/self-update.sh"
elif (( auto_update_enabled )); then
    # A defect in the updater cannot be repaired by an update, so an optional
    # update must never be able to stop the launch.
    optional_update_status=0
    bash "$SCRIPT_DIR/scripts/self-update.sh" --optional || optional_update_status=$?
    if (( optional_update_status != 0 )); then
        echo "Skipping self-update: the updater stopped with exit code $optional_update_status." >&2
    fi
fi

if (( self_update_only )); then
    exit 0
fi

if is_termux; then
    export TMPDIR="${TMPDIR:-${PREFIX:-/data/data/com.termux/files/usr}/tmp}"
    mkdir -p "$TMPDIR"
fi

resolve_package_manager_kind() {
    # SillyBunny: dedicated Pure Bun uses bun install and dedicated Node uses npm ci.
    printf '%s\n' "${1:-$runtime_kind}"
}

resolve_runtime_commands() {
    package_manager_kind="$(resolve_package_manager_kind "$runtime_kind")"
    RUNTIME_CMD="$(resolve_runtime_command "$runtime_kind")"
    PACKAGE_MANAGER_CMD="$(resolve_package_manager_command "$package_manager_kind")"
}

resolve_runtime_commands

has_existing_dev_dependencies() {
    [[ -f "$SCRIPT_DIR/node_modules/eslint/package.json" ]]
}

export NODE_ENV=production
dependency_profile="${package_manager_kind}-production"
if has_existing_dev_dependencies; then
    dependency_profile="${package_manager_kind}-development"
fi

install_args=()
restore_package_lock_after_install=0
restore_bun_lock_after_install=0

prepare_package_install() {
    if [[ "$package_manager_kind" == node ]]; then
        if [[ -f package-lock.json ]]; then
            install_args=(ci --no-audit --no-fund)
        else
            install_args=(install --no-audit --no-fund)
        fi

        if [[ "$dependency_profile" == *development ]]; then
            # SillyBunny: NODE_ENV=production makes npm omit devDependencies unless --include=dev is explicit.
            install_args+=(--include=dev)
        else
            install_args+=(--omit=dev)
        fi

        if command -v git >/dev/null 2>&1 \
            && git rev-parse --is-inside-work-tree >/dev/null 2>&1 \
            && git ls-files --error-unmatch package-lock.json >/dev/null 2>&1 \
            && git diff --quiet -- package-lock.json; then
            restore_package_lock_after_install=1
        fi
    else
        if is_android_app; then
            # SillyBunny: Pure Bun on Android enforces .npmrc-equivalent supply-chain guards
            # (no lifecycle scripts, 7-day release age) and copyfile backend for Android storage.
            install_args=(install --frozen-lockfile --ignore-scripts --minimum-release-age=604800 --backend=copyfile --no-progress --no-summary)
        else
            install_args=(install --frozen-lockfile --no-progress --no-summary)
        fi
        if [[ "$dependency_profile" != *development ]]; then
            install_args+=(--production)
        fi

        if is_termux; then
            install_args+=(--backend=copyfile)
        fi

        if command -v git >/dev/null 2>&1 \
            && git rev-parse --is-inside-work-tree >/dev/null 2>&1 \
            && git ls-files --error-unmatch bun.lock >/dev/null 2>&1 \
            && git diff --quiet -- bun.lock; then
            restore_bun_lock_after_install=1
        fi
    fi
}

# SillyBunny: on Android the install for the other runtime starts from an empty node_modules, so a
# stale marker or a mixed npm and Bun tree never survives a switch. The old tree is renamed, not
# deleted, so that a failed install (for example with no network) can put it back and the old
# runtime still starts. The rename keeps it on the same filesystem, because phone storage is tight.
# The folder holds only a node_modules, which .gitignore covers, so the self-update status check
# stays clean. The marker and the boot stamp live inside node_modules and travel with the rename.
android_switch_dir="$SCRIPT_DIR/.sillybunny-runtime-switch"
android_switch_kept="$android_switch_dir/node_modules"
android_switch_pending=0

# Puts the kept tree back in place of whatever node_modules holds now. Returns 1 when it cannot,
# and leaves the kept tree where it is, so the next start tries again.
restore_android_runtime_switch() {
    rm -rf "$SCRIPT_DIR/node_modules" || true
    # A node_modules that is still there would receive the kept tree as a subfolder.
    [[ ! -e "$SCRIPT_DIR/node_modules" ]] || return 1
    mv "$android_switch_kept" "$SCRIPT_DIR/node_modules" || return 1
    rm -rf "$android_switch_dir" || true
}

# The marker is the last file an install writes, so a node_modules that has one is a finished new
# tree and the kept one is not needed. Without it the new tree is partial or missing.
recover_android_runtime_switch() {
    is_android_app || return 0
    [[ -d "$android_switch_kept" ]] || return 0
    if [[ -f "$SCRIPT_DIR/node_modules/.sillybunny-dependencies.json" ]]; then
        rm -rf "$android_switch_dir" || true
        return 0
    fi
    echo "[SillyBunny] An earlier runtime switch did not finish. Restoring the previous packages." >&2
    restore_android_runtime_switch || echo "[SillyBunny] Could not restore the previous packages." >&2
}

prepare_android_runtime_switch() {
    is_android_app || return 0
    local marker="$SCRIPT_DIR/node_modules/.sillybunny-dependencies.json"
    local previous_profile
    case "$package_manager_kind" in
        bun) previous_profile='"node-' ;;
        node) previous_profile='"bun-' ;;
        *) return 0 ;;
    esac
    [[ -f "$marker" ]] && grep -q "$previous_profile" "$marker" 2>/dev/null || return 0
    rm -rf "$android_switch_dir" || true
    if mkdir -p "$android_switch_dir" && mv "$SCRIPT_DIR/node_modules" "$android_switch_kept"; then
        android_switch_pending=1
    else
        echo "[SillyBunny] Could not keep the previous packages aside. Removing them." >&2
        rm -rf "$android_switch_dir" "$SCRIPT_DIR/node_modules" || true
    fi
}

run_package_install() {
    if [[ "$package_manager_kind" != bun ]]; then
        "$PACKAGE_MANAGER_CMD" "${install_args[@]}"
        return
    fi

    if "$PACKAGE_MANAGER_CMD" "${install_args[@]}"; then
        return
    fi

    local fallback_args=()
    local arg
    for arg in "${install_args[@]}"; do
        if [[ "$arg" != --frozen-lockfile ]]; then
            fallback_args+=("$arg")
        fi
    done

    echo "Bun lockfile check failed; retrying without --frozen-lockfile so bun.lock can refresh."
    "$PACKAGE_MANAGER_CMD" "${fallback_args[@]}"
}

# SillyBunny: clear package-manager download caches after Android APK installs to keep app storage bounded.
cleanup_android_npm_cache() {
    is_android_app || return 0
    if [[ "$package_manager_kind" == node ]]; then
        if [[ -n "${HOME:-}" && -d "$HOME/.npm" ]]; then
            rm -rf "$HOME/.npm" || true
        fi
        if [[ -n "${TMPDIR:-}" && -d "$TMPDIR/npm-cache" ]]; then
            rm -rf "$TMPDIR/npm-cache" || true
        fi
    elif [[ "$package_manager_kind" == bun ]]; then
        if [[ -n "${BUN_INSTALL_CACHE_DIR:-}" && -d "$BUN_INSTALL_CACHE_DIR" ]]; then
            rm -rf "$BUN_INSTALL_CACHE_DIR" || true
        fi
        if [[ -n "${HOME:-}" && -d "$HOME/.bun/install/cache" ]]; then
            rm -rf "$HOME/.bun/install/cache" || true
        fi
    fi
}

# SillyBunny: delegate Android node_modules pruning to the self-contained helper (preserves LICENSE*/NOTICE* and referenced entrypoints).
prune_android_node_modules() {
    is_android_app || return 0
    [[ -d "$SCRIPT_DIR/node_modules" && -f "$SCRIPT_DIR/scripts/prune-android-node-modules.js" ]] || return 0
    "$RUNTIME_CMD" "$SCRIPT_DIR/scripts/prune-android-node-modules.js" --node-modules "$SCRIPT_DIR/node_modules" >/dev/null 2>&1 || true
}

# SillyBunny: settle a runtime switch that an earlier start did not finish before anything reads node_modules.
recover_android_runtime_switch

boot_stamp_file="$SCRIPT_DIR/node_modules/.cache/.sillybunny-boot-stamp"
boot_stamp="$(compute_boot_stamp)"
warm_boot_hit=0

if ! is_truthy "${SILLYBUNNY_FORCE_INIT:-}" \
    && [[ -n "$boot_stamp" ]] \
    && [[ -f "$boot_stamp_file" ]] \
    && [[ -f "$SCRIPT_DIR/node_modules/.sillybunny-dependencies.json" ]] \
    && [[ -f "$SCRIPT_DIR/config.yaml" ]] \
    && [[ -f "$SCRIPT_DIR/public/index.html" ]] \
    && [[ ! -e "$SCRIPT_DIR/config.conf" ]] \
    && has_warm_boot_runtime_packages; then
    IFS= read -r saved_boot_stamp < "$boot_stamp_file" || saved_boot_stamp=""
    if [[ "$saved_boot_stamp" == "$boot_stamp" ]]; then
        warm_boot_hit=1
    fi
fi

if (( warm_boot_hit )); then
    echo "Dependencies are up to date."
else
    dependency_check_status=0
    "$RUNTIME_CMD" "$SCRIPT_DIR/scripts/dependency-state.js" check "$dependency_profile" >/dev/null 2>&1 || dependency_check_status=$?
    if (( dependency_check_status > 1 && ! prerequisites_checked )); then
        # The check exits 0 or 1. Any other status means the runtime did not run the script.
        run_prerequisite_check
        resolve_runtime_commands
        dependency_check_status=0
        "$RUNTIME_CMD" "$SCRIPT_DIR/scripts/dependency-state.js" check "$dependency_profile" >/dev/null 2>&1 || dependency_check_status=$?
    fi

    if (( dependency_check_status != 0 )); then
        prepare_package_install

        if [[ "$dependency_profile" == *development ]]; then
            if [[ "$package_manager_kind" == node ]]; then
                echo "Installing packages via npm including development tooling (Node.js mode)..."
            else
                echo "Installing Bun packages including development tooling..."
            fi
        elif [[ "$package_manager_kind" == node ]]; then
            echo "Installing packages via npm (Node.js mode)..."
        else
            echo "Installing Bun packages..."
        fi

        prepare_android_runtime_switch
        if (( android_switch_pending )); then
            # SillyBunny: a failed install puts the previous packages back and exits with the install's own status.
            install_status=0
            run_package_install || install_status=$?
            if (( install_status != 0 )); then
                echo "[SillyBunny] The install for the new runtime failed with exit code $install_status. Restoring the previous packages." >&2
                restore_android_runtime_switch || echo "[SillyBunny] Could not restore the previous packages." >&2
                # The marker of the previous packages hashes the lock files, so a lock file that the failed install rewrote must go back too.
                if (( restore_package_lock_after_install )) && ! git diff --quiet -- package-lock.json; then
                    git restore -- package-lock.json || true
                fi
                if (( restore_bun_lock_after_install )) && ! git diff --quiet -- bun.lock; then
                    git restore -- bun.lock || true
                fi
                exit "$install_status"
            fi
        else
            run_package_install
        fi
        # SillyBunny: reclaim Android APK cache/artifact space immediately after package install.
        cleanup_android_npm_cache
        prune_android_node_modules

        if (( restore_package_lock_after_install )) && ! git diff --quiet -- package-lock.json; then
            echo "Restoring tracked package-lock.json after npm metadata rewrite..."
            git restore -- package-lock.json
        fi

        if (( restore_bun_lock_after_install )) && ! git diff --quiet -- bun.lock; then
            echo "Restoring tracked bun.lock after Bun lockfile refresh..."
            git restore -- bun.lock
        fi

        "$RUNTIME_CMD" "$SCRIPT_DIR/scripts/dependency-state.js" mark "$dependency_profile"
        # SillyBunny: the marker records the new install as finished, so the kept previous packages are not needed.
        if (( android_switch_pending )); then
            rm -rf "$android_switch_dir" || true
        fi
    else
        echo "Dependencies are up to date."
    fi

    "$RUNTIME_CMD" "$SCRIPT_DIR/src/server-init.js"
    boot_stamp="$(compute_boot_stamp)"
    if [[ -n "$boot_stamp" ]]; then
        mkdir -p "$SCRIPT_DIR/node_modules/.cache"
        printf '%s\n' "$boot_stamp" > "$boot_stamp_file"
    fi
fi

if is_truthy "${SILLYBUNNY_BUN_SMOL:-}" && [[ "$runtime_kind" == node ]]; then
    echo "[SillyBunny] SILLYBUNNY_BUN_SMOL is set, but this host resolved to Node.js — --smol is a Bun flag and will be ignored."
    echo "[SillyBunny] For Bun with --smol, use ./start-bun.sh (Termux: bash start-termux-bun.sh)."
fi

# SillyBunny: a compile cache is executable content, so only a directory that this user owns and that group and others cannot write to is used.
compile_cache_dir_is_private() {
    local dir="$1"
    local writable_by_others
    [[ -d "$dir" && -O "$dir" ]] || return 1
    # A find that fails or rejects these options prints nothing, which must not read as "no write bit set".
    writable_by_others="$(find -H "$dir" -prune \( -perm -020 -o -perm -002 \) -print 2>/dev/null)" || return 1
    [[ -z "$writable_by_others" ]]
}

configure_compile_cache() {
    if [[ -n "${NODE_COMPILE_CACHE:-}" ]]; then
        [[ -e "$NODE_COMPILE_CACHE" ]] || mkdir -p -m 700 "$NODE_COMPILE_CACHE" 2>/dev/null || true
        if ! compile_cache_dir_is_private "$NODE_COMPILE_CACHE"; then
            echo "[SillyBunny] Ignoring NODE_COMPILE_CACHE=$NODE_COMPILE_CACHE: it must be owned by the current user and not writable by group or others."
            unset NODE_COMPILE_CACHE
        fi
    fi

    if [[ -z "${NODE_COMPILE_CACHE:-}" ]]; then
        export NODE_COMPILE_CACHE="$SCRIPT_DIR/node_modules/.cache/sillybunny-v8"
        # A directory that an earlier start created follows the umask, so close it to group and others.
        mkdir -p "$NODE_COMPILE_CACHE" 2>/dev/null && chmod 700 "$NODE_COMPILE_CACHE" 2>/dev/null || true
        if ! compile_cache_dir_is_private "$NODE_COMPILE_CACHE"; then
            # A directory that could not be created (for example under a read-only node_modules) has no owner or mode to report, so the notice below would blame the wrong thing.
            if [[ -d "$NODE_COMPILE_CACHE" ]]; then
                echo "[SillyBunny] Compile cache stays off: $NODE_COMPILE_CACHE must be owned by the current user and not writable by group or others."
            fi
            unset NODE_COMPILE_CACHE
        fi
    fi
}

# SillyBunny: only one Bun version is supported, the one that "packageManager" in package.json pins. This prints
# it, such as 1.4.5, or prints nothing when package.json names none.
required_bun_version() {
    sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"bun@\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' "$SCRIPT_DIR/package.json" 2>/dev/null | head -n 1
}

# Succeeds when version $1 is lower than version $2. A suffix such as -canary.1 or +abc123 is ignored, and a
# value that is not major.minor.patch never counts as older.
bun_version_is_older() {
    local pattern='^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$'
    local found="${1%%[-+]*}" required="${2%%[-+]*}"
    local found_major found_minor found_patch required_major required_minor required_patch

    [[ "$found" =~ $pattern && "$required" =~ $pattern ]] || return 1

    IFS=. read -r found_major found_minor found_patch <<<"$found"
    IFS=. read -r required_major required_minor required_patch <<<"$required"

    (( 10#$found_major * 1000000000000 + 10#$found_minor * 1000000 + 10#$found_patch \
        < 10#$required_major * 1000000000000 + 10#$required_minor * 1000000 + 10#$required_patch ))
}

# The launcher keeps the Bun that an install already has, so an older one only gets a notice.
warn_if_bun_is_outdated() {
    local required found

    [[ "$runtime_kind" == bun ]] || return 0
    # The APK bundles the Bun that it is tested with.
    if is_android_app; then
        return 0
    fi

    required="$(required_bun_version)" || return 0
    found="$("$RUNTIME_CMD" --version 2>/dev/null | head -n 1)" || return 0

    if bun_version_is_older "$found" "$required"; then
        echo "[SillyBunny] Bun $found is older than the supported $required. Update Bun with \`bun upgrade\`."
    fi
}

warn_if_bun_is_outdated

echo "Entering SillyBunny..."
export NODE_NO_WARNINGS=1
export SILLYBUNNY_LAUNCHER=1
# SillyBunny: enable Node V8 bytecode compile cache outside git-tracked paths.
configure_compile_cache

restart_exit_code=75
# SillyBunny: exit 77 reloads the server/supervisor in place in Android APK mode.
supervisor_reload_exit_code=77
server_restart_count=0

run_server() {
    if [[ "$runtime_kind" == node ]]; then
        "$RUNTIME_CMD" --no-warnings server.js "$@"
    elif is_truthy "${SILLYBUNNY_BUN_SMOL:-}"; then
        # Bun grows the JSC heap freely while RAM looks plentiful, so on small
        # hosts RSS sawtooths by more than a gigabyte between collections.
        # --smol trades throughput for much more aggressive GC, matching the
        # start:mobile script in package.json.
        "$RUNTIME_CMD" --smol server.js "$@"
    else
        "$RUNTIME_CMD" server.js "$@"
    fi
}

while true; do
    if (( server_restart_count > 0 )); then
        export SILLYBUNNY_SKIP_BROWSER_AUTO_LAUNCH=1
    fi

    if (( ${#server_args[@]} )); then
        if run_server "${server_args[@]}"; then
            server_exit_code=0
        else
            server_exit_code=$?
        fi
    else
        if run_server; then
            server_exit_code=0
        else
            server_exit_code=$?
        fi
    fi

    # SillyBunny: keep non-APK installs unchanged while allowing exit 77 reloads in APK mode.
    if (( server_exit_code == restart_exit_code )) || { is_android_app && (( server_exit_code == supervisor_reload_exit_code )); }; then
        ((server_restart_count += 1))
        echo "Restarting SillyBunny..."
        continue
    fi

    # 126 and 127 mean the shell could not run the runtime at all. Nothing before the server ran it
    # on a warm boot, so the full prerequisite check gets one chance to repair it.
    if (( (server_exit_code == 126 || server_exit_code == 127) && ! prerequisites_checked )); then
        run_prerequisite_check
        resolve_runtime_commands
        continue
    fi

    exit "$server_exit_code"
done
