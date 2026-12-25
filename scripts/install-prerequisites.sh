#!/usr/bin/env bash

set -euo pipefail

require_bun=1
require_git=0
require_node_runtime=0

while (($#)); do
    case "$1" in
        --require-git)
            require_git=1
            ;;
        --require-node-runtime|--require-node|--node-runtime)
            require_node_runtime=1
            ;;
        --skip-bun|--no-bun)
            require_bun=0
            ;;
        --require-bun)
            require_bun=1
            ;;
        *)
            echo "Unknown argument: $1" >&2
            exit 1
            ;;
    esac
    shift
done

# APK mode bundles Git, Node.js, npm and bash; its shell lacks download tools.
if [[ "${SILLYBUNNY_ANDROID_APP:-}" == 1 ]]; then
    exit 0
fi

OS_NAME="$(uname -s 2>/dev/null || echo unknown)"
PACKAGE_JSON_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)/package.json"
BUN_INSTALL_DIR="${BUN_INSTALL:-$HOME/.bun}"
TERMUX_PREFIX_DEFAULT='/data/data/com.termux/files/usr'
TERMUX_PREFIX="${PREFIX:-$TERMUX_PREFIX_DEFAULT}"
TERMUX_GLIBC_ROOT="${GLIBC_ROOT:-$TERMUX_PREFIX/glibc}"
TERMUX_BUN_WRAPPER_MARKER='SillyBunny Termux Bun wrapper'
# Pinned to bun-termux-manager v1.0.1. This script is piped into bash, so it is
# tracked by commit rather than by branch.
TERMUX_BUN_MANAGER_COMMIT='b9f47733b0198d59dc9775a487a8a731cde322cb'
TERMUX_BUN_MANAGER_URL="https://raw.githubusercontent.com/Happ1ness-dev/bun-termux/$TERMUX_BUN_MANAGER_COMMIT/helper_scripts/bun-termux-manager"
TERMUX_BUN_SOURCE_DIR="${TERMUX_BUN_SOURCE_DIR:-$HOME/bun-termux}"
TERMUX_BUN_SHIM_PATH="$BUN_INSTALL_DIR/lib/bun-shim.so"
# macOS has no system package manager to install Node.js with, so the launcher
# installs this official build into a folder the user owns (no sudo needed).
# Pinned by version and SHA-256 because the archive is unpacked and run.
MACOS_NODE_VERSION='v24.22.1'
MACOS_NODE_SHA256_ARM64='89c682593d76cd44233fa53b1563264e7de9cbb189cad169135c5b4fadfbc0a7'
MACOS_NODE_SHA256_X64='d132557e7ee2b85af08b0c8c34338e65c6430f2238d01f727728ef42dc83b035'
MACOS_NODE_DIR="${SILLYBUNNY_NODE_INSTALL:-$HOME/.sillybunny/node}"

have_command() {
    command -v "$1" >/dev/null 2>&1
}

is_termux() {
    if [[ -n "${TERMUX_VERSION:-}" ]]; then
        return 0
    fi

    if [[ "${PREFIX:-}" == "$TERMUX_PREFIX_DEFAULT" ]]; then
        return 0
    fi

    if [[ "$HOME" == /data/data/com.termux/files/home* && -x "$TERMUX_PREFIX_DEFAULT/bin/pkg" ]]; then
        return 0
    fi

    return 1
}

have_working_bun() {
    have_command bun && bun --version >/dev/null 2>&1
}

required_bun_version() {
    local version
    version="$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"bun@\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)["+-].*/\1/p' "$PACKAGE_JSON_PATH" 2>/dev/null | head -n 1)" || true

    if [[ -z "$version" ]]; then
        echo "Could not read the Bun version that \"packageManager\" names in $PACKAGE_JSON_PATH." >&2
        return 1
    fi

    printf '%s\n' "$version"
}

have_working_termux_bun() {
    local bun_path="$BUN_INSTALL_DIR/bin/bun"

    if ! is_termux; then
        return 1
    fi

    if [[ ! -x "$bun_path" ]]; then
        if ! have_command bun; then
            return 1
        fi

        bun_path="$(command -v bun)"
    fi

    "$bun_path" --version >/dev/null 2>&1 \
        && [[ -x "$BUN_INSTALL_DIR/bin/buno" ]] \
        && [[ -f "$TERMUX_BUN_SHIM_PATH" ]]
}

have_working_git() {
    have_command git && git --version >/dev/null 2>&1
}

have_working_node_runtime() {
    have_command node && node --version >/dev/null 2>&1 && have_command npm && npm --version >/dev/null 2>&1
}

add_to_path() {
    local candidate="$1"

    if [[ -z "$candidate" || ! -d "$candidate" ]]; then
        return
    fi

    case ":$PATH:" in
        *":$candidate:"*)
            ;;
        *)
            export PATH="$candidate:$PATH"
            ;;
    esac
}

append_to_path() {
    local candidate="$1"

    if [[ -z "$candidate" || ! -d "$candidate" ]]; then
        return
    fi

    case ":$PATH:" in
        *":$candidate:"*)
            ;;
        *)
            export PATH="${PATH:+$PATH:}$candidate"
            ;;
    esac
}

refresh_known_paths() {
    add_to_path "$BUN_INSTALL_DIR/bin"
    if [[ "$OS_NAME" == Darwin ]]; then
        add_to_path "$MACOS_NODE_DIR/bin"
    fi
    if is_termux; then
        add_to_path "$TERMUX_PREFIX/bin"
    fi
    # Append fallback system bins so they do not shadow BUN_INSTALL_DIR or caller PATH entries.
    append_to_path /opt/homebrew/bin
    append_to_path /usr/local/bin
    hash -r 2>/dev/null || true
}

run_with_privilege() {
    if (( EUID == 0 )); then
        "$@"
        return
    fi

    if have_command sudo; then
        sudo "$@"
        return
    fi

    echo "Automatic package installation requires root access or sudo." >&2
    exit 1
}

install_linux_packages() {
    local packages=("$@")

    if have_command apt-get; then
        run_with_privilege apt-get update
        run_with_privilege apt-get install -y "${packages[@]}"
        return
    fi

    if have_command dnf; then
        run_with_privilege dnf install -y "${packages[@]}"
        return
    fi

    if have_command yum; then
        run_with_privilege yum install -y "${packages[@]}"
        return
    fi

    if have_command pacman; then
        run_with_privilege pacman -Sy --noconfirm "${packages[@]}"
        return
    fi

    if have_command zypper; then
        run_with_privilege zypper --non-interactive install "${packages[@]}"
        return
    fi

    if have_command apk; then
        run_with_privilege apk add --no-cache "${packages[@]}"
        return
    fi

    if have_command pkg; then
        pkg install -y "${packages[@]}"
        return
    fi

    echo "Unable to install packages automatically on this system." >&2
    echo "Please install the following manually: ${packages[*]}" >&2
    exit 1
}

ensure_download_tool() {
    if have_command curl || have_command wget; then
        return
    fi

    echo "A download tool was not found. Installing curl automatically..."

    case "$OS_NAME" in
        Linux|GNU/Linux)
            install_linux_packages curl
            ;;
        *)
            echo "Neither curl nor wget is available." >&2
            echo "Install curl manually so Bun can be downloaded from https://bun.sh/." >&2
            exit 1
            ;;
    esac
}

termux_glibc_runner_path() {
    if have_command grun; then
        command -v grun
        return 0
    fi

    if [[ -x "$TERMUX_PREFIX/bin/grun" ]]; then
        printf '%s\n' "$TERMUX_PREFIX/bin/grun"
        return 0
    fi

    return 1
}

# bun-termux needs the glibc dynamic linker, not just the 'grun' launcher, and it
# aborts on a missing linker with an error that names glibc-repo/glibc-runner as
# unavailable even when 'grun' resolves fine. Check both signals so a half
# provisioned glibc is repaired here instead of failing later inside bun-termux.
termux_glibc_ready() {
    termux_glibc_runner_path >/dev/null 2>&1 \
        && compgen -G "$TERMUX_GLIBC_ROOT/lib/ld-linux-*.so.*" >/dev/null 2>&1
}

install_termux_glibc_runner() {
    if ! is_termux; then
        return 0
    fi

    if termux_glibc_ready; then
        return 0
    fi

    echo "Termux detected. Installing glibc support for Bun..."
    if have_command pkg; then
        pkg update -y || true
        if ! pkg install -y glibc-repo || ! pkg install -y glibc-runner; then
            echo "Termux could not install the glibc packages Bun depends on." >&2
            echo "Run 'pkg update && pkg install -y glibc-repo && pkg install -y glibc-runner' manually to see why, then rerun this launcher." >&2
            echo "To start now without Bun, use Node.js instead: bash start-termux-node.sh" >&2
            exit 1
        fi

        refresh_known_paths
        if ! termux_glibc_ready; then
            echo "The glibc packages are registered but incomplete. Reinstalling their runtime files..."
            if ! pkg install -y --reinstall glibc glibc-runner; then
                echo "Termux could not repair the glibc runtime Bun depends on." >&2
                echo "Run 'pkg install -y --reinstall glibc glibc-runner' manually to see why, then rerun this launcher." >&2
                echo "To start now without Bun, use Node.js instead: bash start-termux-node.sh" >&2
                exit 1
            fi
        fi
    else
        install_linux_packages glibc-repo
        install_linux_packages glibc-runner
    fi
    refresh_known_paths

    if ! termux_glibc_ready; then
        echo "Termux glibc support installation finished, but Bun still cannot run through it in this session." >&2
        if ! termux_glibc_runner_path >/dev/null 2>&1; then
            echo "'grun' is unavailable on PATH." >&2
        else
            echo "'grun' resolves, but no glibc dynamic linker was found in '$TERMUX_GLIBC_ROOT/lib'." >&2
            echo "Reinstall with 'pkg install -y --reinstall glibc glibc-runner', or set GLIBC_ROOT if your glibc lives elsewhere." >&2
        fi
        echo "To start now without Bun, use Node.js instead: bash start-termux-node.sh" >&2
        exit 1
    fi
}

install_termux_bun_manager() {
    if ! is_termux; then
        return 1
    fi

    echo "Termux detected. Installing Bun through bun-termux..."
    ensure_download_tool

    local manager_args=(install --source "$TERMUX_BUN_SOURCE_DIR")
    # bun-termux replaces the Bun it installed earlier when it gets a version, so only a first install names one.
    if [[ ! -e "$BUN_INSTALL_DIR/bin/buno" ]]; then
        local required
        required="$(required_bun_version)" || exit 1
        manager_args+=(--bun-version "$required")
    fi

    if have_command curl; then
        curl -fsSL "$TERMUX_BUN_MANAGER_URL" | BUN_INSTALL="$BUN_INSTALL_DIR" GLIBC_ROOT="$TERMUX_GLIBC_ROOT" bash -s "${manager_args[@]}"
    else
        wget -qO- "$TERMUX_BUN_MANAGER_URL" | BUN_INSTALL="$BUN_INSTALL_DIR" GLIBC_ROOT="$TERMUX_GLIBC_ROOT" bash -s "${manager_args[@]}"
    fi
}

is_termux_bun_wrapper() {
    local bun_path="$BUN_INSTALL_DIR/bin/bun"

    [[ -f "$bun_path" ]] && grep -aq "$TERMUX_BUN_WRAPPER_MARKER" "$bun_path"
}

configure_termux_bun_wrapper() {
    local bin_dir="$BUN_INSTALL_DIR/bin"
    local bun_path="$bin_dir/bun"
    local bun_real_path="$bin_dir/buno"
    local glibc_runner

    if ! is_termux; then
        return 1
    fi

    glibc_runner="$(termux_glibc_runner_path)" || return 1

    mkdir -p "$bin_dir"

    if [[ -x "$bun_path" ]] && ! is_termux_bun_wrapper; then
        mv -f "$bun_path" "$bun_real_path"
    fi

    if [[ ! -x "$bun_real_path" ]]; then
        return 1
    fi

    cat >"$bun_path" <<EOF
#!/usr/bin/env bash
set -euo pipefail

# $TERMUX_BUN_WRAPPER_MARKER
REAL_BUN="$bun_real_path"
GLIBC_RUNNER="$glibc_runner"

if [[ ! -x "\$REAL_BUN" ]]; then
    echo "SillyBunny could not find the Termux Bun runtime at '\$REAL_BUN'." >&2
    exit 1
fi

if [[ ! -x "\$GLIBC_RUNNER" ]]; then
    echo "SillyBunny could not find Termux glibc-runner at '\$GLIBC_RUNNER'." >&2
    exit 1
fi

exec "\$GLIBC_RUNNER" "\$REAL_BUN" "\$@"
EOF
    chmod +x "$bun_path"
}

repair_termux_bun() {
    if ! is_termux; then
        return 1
    fi

    if have_working_termux_bun; then
        return 0
    fi

    # Provision glibc first. bun-termux bails out early when the dynamic linker
    # is missing, so delegating this to it turns a fixable glibc problem into an
    # opaque wrapper failure.
    install_termux_glibc_runner

    if install_termux_bun_manager; then
        refresh_known_paths
        have_working_termux_bun && return 0
    fi

    configure_termux_bun_wrapper || return 1
    refresh_known_paths
    have_working_bun
}

install_git() {
    if have_working_git; then
        return
    fi

    echo "Git was not found. Installing it automatically..."

    case "$OS_NAME" in
        Darwin)
            if have_command xcode-select && ! xcode-select -p >/dev/null 2>&1; then
                echo "Opening the macOS Command Line Tools installer..."
                xcode-select --install >/dev/null 2>&1 || true
                echo "Finish installing the Command Line Tools, then rerun the launcher." >&2
                exit 1
            fi

            if have_working_git; then
                return
            fi

            echo "Git still is not available on this Mac." >&2
            echo "Run 'xcode-select --install' or install Git manually, then rerun the launcher." >&2
            exit 1
            ;;
        Linux|GNU/Linux)
            install_linux_packages git
            ;;
        *)
            echo "Automatic Git installation is not supported on this platform." >&2
            echo "Install Git manually from https://git-scm.com/downloads" >&2
            exit 1
            ;;
    esac

    refresh_known_paths

    if ! have_working_git; then
        echo "Git installation finished, but 'git' is still unavailable in this session." >&2
        exit 1
    fi
}

# macOS ships shasum; sha256sum and openssl cover other hosts the tests run on.
sha256_of() {
    if have_command shasum; then
        shasum -a 256 "$1" | awk '{print $1}'
    elif have_command sha256sum; then
        sha256sum "$1" | awk '{print $1}'
    elif have_command openssl; then
        openssl dgst -sha256 "$1" | awk '{print $NF}'
    else
        return 1
    fi
}

install_macos_node() {
    local arch expected_sha
    arch="$(uname -m 2>/dev/null || echo unknown)"
    case "$arch" in
        arm64) arch=arm64; expected_sha="$MACOS_NODE_SHA256_ARM64" ;;
        x86_64) arch=x64; expected_sha="$MACOS_NODE_SHA256_X64" ;;
        *)
            echo "No Node.js build is available for this Mac ($arch)." >&2
            echo "Install Node.js from https://nodejs.org, then rerun the launcher." >&2
            exit 1
            ;;
    esac

    local name="node-$MACOS_NODE_VERSION-darwin-$arch"
    local url="https://nodejs.org/dist/$MACOS_NODE_VERSION/$name.tar.gz"
    local parent work actual_sha
    parent="$(dirname "$MACOS_NODE_DIR")"
    mkdir -p "$parent"
    work="$(mktemp -d "$parent/.node-download.XXXXXX")"

    echo "Downloading Node.js $MACOS_NODE_VERSION into $MACOS_NODE_DIR..."
    if ! curl -fSL --retry 3 --progress-bar -o "$work/$name.tar.gz" "$url"; then
        rm -rf "$work"
        echo "Downloading Node.js from $url failed." >&2
        echo "Check your connection, or install Node.js from https://nodejs.org, then rerun the launcher." >&2
        exit 1
    fi

    if ! actual_sha="$(sha256_of "$work/$name.tar.gz")"; then
        rm -rf "$work"
        echo "No SHA-256 tool (shasum, sha256sum or openssl) is available to verify the Node.js download." >&2
        echo "Install Node.js from https://nodejs.org, then rerun the launcher." >&2
        exit 1
    fi
    if [[ "$actual_sha" != "$expected_sha" ]]; then
        rm -rf "$work"
        echo "The Node.js download did not match its expected checksum, so it was not installed." >&2
        echo "Expected $expected_sha, got $actual_sha." >&2
        exit 1
    fi

    if ! tar -xzf "$work/$name.tar.gz" -C "$work"; then
        rm -rf "$work"
        echo "Unpacking the Node.js download failed." >&2
        exit 1
    fi
    # Only a launcher-managed folder is replaced, so a broken earlier copy is repaired.
    rm -rf "$MACOS_NODE_DIR"
    mv "$work/$name" "$MACOS_NODE_DIR"
    rm -rf "$work"
}

install_node_runtime() {
    if ! (( require_node_runtime )); then
        return
    fi

    if have_working_node_runtime; then
        return
    fi

    echo "Node.js was not found. Installing it automatically..."

    case "$OS_NAME" in
        Linux|GNU/Linux)
            if is_termux; then
                if have_command pkg; then
                    pkg install -y nodejs-lts
                else
                    install_linux_packages nodejs-lts
                fi
            else
                install_linux_packages nodejs npm
            fi
            ;;
        Darwin)
            install_macos_node
            ;;
        *)
            echo "Automatic Node.js installation is not supported on this platform." >&2
            echo "Install Node.js manually, then rerun the launcher." >&2
            exit 1
            ;;
    esac

    refresh_known_paths

    if ! have_working_node_runtime; then
        echo "Node.js installation finished, but 'node' and 'npm' are still unavailable in this session." >&2
        exit 1
    fi
}

install_bun() {
    if is_termux; then
        if have_working_termux_bun; then
            return
        fi

        if repair_termux_bun; then
            return
        fi

        echo "Termux Bun installation finished, but a Termux-compatible Bun wrapper is still unavailable in this session." >&2
        echo "SillyBunny uses bun-termux on native Termux so Bun can install packages and run from normal home-directory checkouts." >&2
        echo "If it still fails, rerun with network access or install manually via:" >&2
        local manual_install_cmd="curl -fsSL '$TERMUX_BUN_MANAGER_URL' | bash -s install"
        if [[ ! -e "$BUN_INSTALL_DIR/bin/buno" ]]; then
            local manual_required=""
            manual_required="$(required_bun_version 2>/dev/null)" || true
            if [[ -n "$manual_required" ]]; then
                manual_install_cmd+=" --bun-version $manual_required"
            fi
        fi
        echo "$manual_install_cmd" >&2
        exit 1
    fi

    # Everything below is the non-Termux path; the branch above always returns or exits.
    if have_working_bun; then
        return
    fi

    local required
    required="$(required_bun_version)" || exit 1

    echo "Bun was not found. Installing it automatically..."

    ensure_download_tool

    # The install script takes the git tag of the release as its first argument.
    if have_command curl; then
        curl -fsSL https://bun.sh/install | bash -s "bun-v$required"
    else
        wget -qO- https://bun.sh/install | bash -s "bun-v$required"
    fi

    refresh_known_paths

    if ! have_working_bun; then
        echo "Bun installation finished, but 'bun' is still unavailable in this session." >&2
        echo "Install Bun manually from https://bun.sh/" >&2
        exit 1
    fi
}

refresh_known_paths

if (( require_git )); then
    install_git
fi

if (( require_node_runtime )); then
    install_node_runtime
fi

if (( require_bun )); then
    install_bun
fi
