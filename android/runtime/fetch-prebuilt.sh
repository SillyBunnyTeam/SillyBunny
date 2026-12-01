#!/usr/bin/env bash
# Stage the pinned Android APK runtime payload in one command (APK-8).
#
# Pulls Termux natives/assets, prebuilt Node (from GHCR by android/runtime.lock digest, or from
# --local-node builds), and builds npm.zip from the pinned Node source tarball (caching the tarball
# in android/runtime/cache/sources/ so Gradle also generates THIRD_PARTY_NOTICES).
#
# Usage:
#   android/runtime/fetch-prebuilt.sh [options]
#
# Options:
#   --abi <arm64-v8a|x86_64>   ABI to stage (repeatable; default: arm64-v8a).
#   --local-node <ABI=PATH>    Stage a local libnode.so instead of pulling from GHCR (repeatable).
#   --mirror-only              Read Termux debs and source tarballs only from the GHCR mirror.
#   --with-sources [FILE]      Also assemble the corresponding-sources tarball (default:
#                              android/runtime/cache/SillyBunny-android-sources.tar.zst).
#   -h, --help                 Show this help message and exit.
set -euo pipefail

usage() {
    cat <<'EOF'
Usage: android/runtime/fetch-prebuilt.sh [options]

Stage the pinned SillyBunny Android APK runtime payload (Termux, Node, npm, and cached Node
sources for THIRD_PARTY_NOTICES) into android/runtime/{out,node-out,npm-out}.

Options:
  --abi <arm64-v8a|x86_64>   ABI to stage from GHCR (repeatable; default: arm64-v8a).
  --local-node <ABI=PATH>    Stage a local libnode.so build for development (repeatable;
                             cannot be combined with --abi).
  --mirror-only              Read Termux debs and sources only from the GHCR mirror.
  --with-sources [FILE]      Also build the corresponding-sources archive before npm.zip.
  --with-bun [VERSION]       Also stage optional Android Bun runtime (APK-10b; default: 1.4.5).
  -h, --help                 Show this help message and exit.
EOF
}

die() {
    printf 'fetch-prebuilt.sh: %s\n' "$*" >&2
    exit 1
}

die_usage() {
    printf 'fetch-prebuilt.sh: %s\n' "$*" >&2
    printf 'Run android/runtime/fetch-prebuilt.sh --help for usage.\n' >&2
    exit 2
}

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

declare -a ABIS=()
declare -a LOCAL_NODES=()
MIRROR_ONLY=0
WITH_SOURCES=0
WITH_BUN=0
BUN_VERSION="1.4.5"
SOURCES_OUTPUT="$SCRIPT_DIR/cache/SillyBunny-android-sources.tar.zst"

while [ "$#" -gt 0 ]; do
    case "$1" in
        -h|--help)
            usage
            exit 0
            ;;
        --abi)
            [ "$#" -ge 2 ] || die_usage "--abi requires a value"
            case "$2" in
                arm64-v8a|x86_64) ABIS+=("$2") ;;
                *) die_usage "unsupported ABI '$2' (expected arm64-v8a or x86_64)" ;;
            esac
            shift 2
            ;;
        --local-node)
            [ "$#" -ge 2 ] || die_usage "--local-node requires ABI=PATH"
            case "$2" in
                arm64-v8a=*|x86_64=*) LOCAL_NODES+=("$2") ;;
                *) die_usage "invalid --local-node '$2' (expected arm64-v8a=PATH or x86_64=PATH)" ;;
            esac
            shift 2
            ;;
        --mirror-only)
            MIRROR_ONLY=1
            shift
            ;;
        --with-sources)
            WITH_SOURCES=1
            if [ "$#" -ge 2 ] && [[ "$2" != -* ]]; then
                SOURCES_OUTPUT=$2
                shift 2
            else
                shift
            fi
            ;;
        --with-bun)
            WITH_BUN=1
            if [ "$#" -ge 2 ] && [[ "$2" != -* ]]; then
                BUN_VERSION=$2
                shift 2
            else
                shift
            fi
            ;;
        *)
            die_usage "unknown option '$1'"
            ;;
    esac
done

if [ "${#ABIS[@]}" -gt 0 ] && [ "${#LOCAL_NODES[@]}" -gt 0 ]; then
    die_usage "--abi and --local-node cannot be combined"
fi

if [ "${#ABIS[@]}" -eq 0 ] && [ "${#LOCAL_NODES[@]}" -eq 0 ]; then
    ABIS=("arm64-v8a")
fi

# Verify prerequisites before touching any output directory.
missing_tools=()
for tool in python3 patchelf; do
    command -v "$tool" >/dev/null 2>&1 || missing_tools+=("$tool")
done
if [ "$WITH_SOURCES" -eq 1 ]; then
    command -v zstd >/dev/null 2>&1 || missing_tools+=("zstd")
fi
if [ "${#LOCAL_NODES[@]}" -eq 0 ]; then
    command -v oras >/dev/null 2>&1 || missing_tools+=("oras")
fi
if [ "${#missing_tools[@]}" -gt 0 ]; then
    die "missing required tool(s): ${missing_tools[*]} (on Debian/Ubuntu: apt-get install python3 python3-pyelftools patchelf zstd; install oras from https://oras.land)"
fi

# Step 1: Termux natives, shared assets, and Termux license files.
printf '== [1/3] Staging Termux runtime\n' >&2
termux_args=()
if [ "$MIRROR_ONLY" -eq 1 ]; then
    termux_args+=(--mirror-only)
fi
bash "$SCRIPT_DIR/fetch-termux.sh" "${termux_args[@]}"

# Step 2: Node runtime (GHCR digest-pinned or local dev build).
printf '== [2/3] Staging Node runtime\n' >&2
node_args=()
if [ "${#LOCAL_NODES[@]}" -gt 0 ]; then
    for spec in "${LOCAL_NODES[@]}"; do
        node_args+=(--local "$spec")
    done
else
    for abi in "${ABIS[@]}"; do
        node_args+=(--abi "$abi")
    done
fi
python3 -I -B "$SCRIPT_DIR/fetch-node.py" "${node_args[@]}"

# Step 3: Corresponding sources (optional) + npm.zip (also caches Node source tarball for THIRD_PARTY_NOTICES).
if [ "$WITH_SOURCES" -eq 1 ]; then
    printf '== [3/3] Building sources archive and offline npm.zip\n' >&2
    mkdir -p "$(dirname -- "$SOURCES_OUTPUT")"
    sources_args=(--require-node --output "$SOURCES_OUTPUT")
    if [ "$MIRROR_ONLY" -eq 1 ]; then
        sources_args=(--mirror-only "${sources_args[@]}")
    fi
    bash "$SCRIPT_DIR/build-sources.sh" "${sources_args[@]}"
    python3 -I -B "$SCRIPT_DIR/build-npm.py" --offline
else
    printf '== [3/3] Building npm.zip (and caching pinned Node tarball for notices)\n' >&2
    python3 -I -B "$SCRIPT_DIR/build-npm.py"
fi

# Step 4 (optional): Stage Android Bun runtime into android/runtime/bun-out (APK-10b).
if [ "$WITH_BUN" -eq 1 ]; then
    printf '== [opt] Staging optional Bun %s Android runtime\n' "$BUN_VERSION" >&2
    bun_args=(--fetch-release "$BUN_VERSION")
    if [ "${#ABIS[@]}" -gt 0 ]; then
        for abi in "${ABIS[@]}"; do
            bun_args+=(--abi "$abi")
        done
    else
        for spec in "${LOCAL_NODES[@]}"; do
            bun_args+=(--abi "${spec%%=*}")
        done
    fi
    python3 -I -B "$SCRIPT_DIR/fetch-bun.py" "${bun_args[@]}"
fi

printf '== Runtime staging complete. Build an APK with: (cd android && ./gradlew :app:assembleDebug)\n' >&2
