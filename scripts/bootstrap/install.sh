#!/usr/bin/env bash
# SillyBunny bootstrap installer for Linux, macOS and Termux.
#
# Runs before the repository exists (usually as `curl -fsSL <url> | bash`), so it
# must stay self-contained: no sourcing of repo scripts until after the clone.
# Everything lives in main(), called on the last line, so a truncated download
# never runs a partial script.

set -euo pipefail

DEFAULT_REPO='https://github.com/SillyBunnyTeam/SillyBunny.git'
DEFAULT_REF='release'
PROJECT_NAME='sillybunny'

install_dir=''
ref="$DEFAULT_REF"
ref_overridden=0
repo="$DEFAULT_REPO"
migrate_from=''
# Repair can opt in to copying user state from an existing Git checkout.
allow_git_source=0
start_after=1
runtime_override=''
migrated_items=()
# File name of this script; stays empty under `curl | bash`, where no file exists.
installer_name=''

# Track whether any arguments were passed so main() can decide whether to show
# the interactive wizard.
_argc=$#

log() {
    printf '[SillyBunny] %s\n' "$*"
}

die() {
    printf '[SillyBunny] %s\n' "$*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
Usage: install.sh [options]

Installs SillyBunny as a Git checkout so it can update itself.
Re-running it on an existing install updates that install instead.

Run with no options for an interactive setup wizard.

Options:
  --dir <path>            Install directory (default: ~/SillyBunny)
  --ref <branch-or-tag>   Branch or tag to install (default: release)
  --repo <url-or-path>    Repository to clone (default: the official repository)
  --migrate-from <path>   Copy data, settings, plugins and extensions from an
                          old non-Git (ZIP) install. The old folder is not changed.
  --allow-git-source      Allow --migrate-from to copy from a Git install
  --use-bun               Force Bun as the runtime (default on Linux/Windows)
  --use-node              Force Node.js as the runtime (default on macOS,
                          where it is installed automatically if missing)
  --no-start              Install only; do not start SillyBunny afterwards
  -h, --help              Show this help
EOF
}

have_command() {
    command -v "$1" >/dev/null 2>&1
}

# The Android APK supplies its own runtimes instead of using host prerequisites.
is_android_app() {
    [[ "${SILLYBUNNY_ANDROID_APP:-}" == 1 ]]
}

is_termux() {
    # The APK is not Termux, even if its environment contains Termux variables.
    if is_android_app; then
        return 1
    fi

    [[ -n "${TERMUX_VERSION:-}" || "${PREFIX:-}" == /data/data/com.termux/files/usr ]]
}

require_value() {
    local flag="$1"
    local value="${2-}"

    if [[ -z "$value" || "$value" == -* ]]; then
        die "$flag needs a value."
    fi
}

parse_args() {
    while (($#)); do
        case "$1" in
            --dir)
                require_value "$1" "${2-}"
                install_dir="$2"
                shift
                ;;
            --ref)
                require_value "$1" "${2-}"
                ref="$2"
                ref_overridden=1
                shift
                ;;
            --repo)
                require_value "$1" "${2-}"
                repo="$2"
                shift
                ;;
            --migrate-from)
                require_value "$1" "${2-}"
                migrate_from="$2"
                shift
                ;;
            --allow-git-source)
                # Repair opts out of only the Git-source refusal, on any platform.
                allow_git_source=1
                ;;
            --use-bun)
                runtime_override='bun'
                ;;
            --use-node)
                runtime_override='node'
                ;;
            --no-start)
                start_after=0
                ;;
            -h|--help)
                usage
                exit 0
                ;;
            *)
                usage >&2
                die "Unknown option: $1"
                ;;
        esac
        shift
    done
}

# Absolute, symlink-resolved path, even when the path does not exist yet: the
# nearest existing parent is resolved and the missing tail appended. Termux's
# ~/storage/shared is a symlink into /storage, so resolving matters there.
resolve_path() {
    local path="$1"
    local tail=''

    # A quoted --dir '~/x' arrives unexpanded; match the literal tilde.
    # shellcheck disable=SC2088
    case "$path" in
        '~') path="$HOME" ;;
        '~/'*) path="$HOME/${path#\~/}" ;;
    esac

    if [[ "$path" != /* ]]; then
        path="$PWD/$path"
    fi

    while [[ "$path" != / && "$path" == */ ]]; do
        path="${path%/}"
    done

    while [[ ! -d "$path" ]]; do
        tail="/${path##*/}$tail"
        path="${path%/*}"
        if [[ -z "$path" ]]; then
            path=/
            break
        fi
    done

    path="$(cd "$path" && pwd -P)"
    if [[ "$path" == / ]]; then
        printf '%s\n' "${tail:-/}"
    else
        printf '%s%s\n' "$path" "$tail"
    fi
}

is_shared_storage_path() {
    case "$1" in
        /storage|/storage/*|/sdcard|/sdcard/*) return 0 ;;
        *) return 1 ;;
    esac
}

is_sillybunny_dir() {
    [[ -f "$1/package.json" ]] && grep -Eq "\"name\"[[:space:]]*:[[:space:]]*\"$PROJECT_NAME\"" "$1/package.json"
}

is_empty_dir() {
    [[ -d "$1" ]] && [[ -z "$(ls -A "$1")" ]]
}

# git clones only into an empty folder, and people often save the installer into
# the folder they want to install to.
holds_installer() {
    [[ -n "$installer_name" && -f "$1/$installer_name" ]]
}

run_with_privilege() {
    if (( EUID == 0 )); then
        "$@"
    elif have_command sudo; then
        sudo "$@"
    else
        die "Installing Git needs root access or sudo. Install Git manually, then rerun this installer."
    fi
}

have_working_git() {
    have_command git && git --version >/dev/null 2>&1
}

install_git() {
    # APK mode already supplies Git and cannot use desktop package managers.
    if is_android_app; then
        return 0
    fi

    if have_working_git; then
        return
    fi

    log 'Git was not found. Installing it...'

    if is_termux; then
        pkg install -y git
    else
        case "$(uname -s 2>/dev/null || echo unknown)" in
            Darwin)
                # /usr/bin/git is a shim until the Command Line Tools exist.
                xcode-select --install >/dev/null 2>&1 || true
                die 'Finish installing the macOS Command Line Tools in the window that opened, then rerun this installer.'
                ;;
            Linux)
                if have_command apt-get; then
                    run_with_privilege apt-get update
                    run_with_privilege apt-get install -y git
                elif have_command dnf; then
                    run_with_privilege dnf install -y git
                elif have_command yum; then
                    run_with_privilege yum install -y git
                elif have_command pacman; then
                    run_with_privilege pacman -Sy --noconfirm git
                elif have_command zypper; then
                    run_with_privilege zypper --non-interactive install git
                elif have_command apk; then
                    run_with_privilege apk add --no-cache git
                else
                    die 'No supported package manager found. Install Git from https://git-scm.com/downloads, then rerun this installer.'
                fi
                ;;
            *)
                die 'Automatic Git installation is not supported here. Install Git from https://git-scm.com/downloads, then rerun this installer.'
                ;;
        esac
    fi

    hash -r
    have_working_git || die "Git was installed, but 'git' is still unavailable in this shell."
}

# macOS runs SillyBunny on Node.js (Bun idles at high CPU there, oven-sh/bun#26415).
# The clone's own prerequisites script installs Node.js when it is missing, so a
# --no-start install is ready to run too. Best effort: the clone and any migration
# are already done, and clones of older refs (e.g. a pinned tag) whose prerequisites
# script cannot install Node.js on macOS exit non-zero here.
install_macos_node() {
    # The APK bundles Node.js; do not run the clone's desktop prerequisites.
    if is_android_app; then
        return 0
    fi

    [[ "$(uname -s 2>/dev/null)" == Darwin ]] || return 0
    if [[ "$runtime_override" == bun ]]; then
        return 0
    fi
    # start.sh honours the same override, e.g. `curl -fsSL <url> | SILLYBUNNY_USE_BUN=1 bash`.
    local forced
    forced="$(printf '%s' "${SILLYBUNNY_USE_BUN:-}" | tr '[:upper:]' '[:lower:]')"
    case "$forced" in
        1|true|yes|on) return 0 ;;
    esac
    if ! bash "$install_dir/scripts/install-prerequisites.sh" --require-node-runtime --skip-bun; then
        log 'Node.js was not installed automatically; the install itself is complete.'
        log 'Install Node.js from https://nodejs.org so start.sh can run SillyBunny on it.'
    fi
}

# Prints the data root relative to the install folder, or an absolute path.
read_data_root() {
    local config="$1/config.yaml"
    local value=''

    if [[ -f "$config" ]]; then
        # YAML starts a comment only at a # after whitespace. A config.yaml can start with a UTF-8 byte order mark.
        value="$(sed -n -e "1s/^$(printf '\357\273\277')//" -e 's/^dataRoot:[[:space:]]*//p' "$config" | head -n 1)"
        value="${value%%[[:space:]]#*}"
        [[ "$value" != '#'* ]] || value=''
        value="${value%$'\r'}"
        value="$(printf '%s' "$value" | sed -e 's/[[:space:]]*$//' -e "s/^[\"']//" -e "s/[\"']\$//")"
    fi

    printf '%s\n' "${value:-./data}"
}

validate_migration_source() {
    [[ -d "$migrate_from" ]] || die "The folder to migrate from does not exist: $migrate_from"
    is_sillybunny_dir "$migrate_from" || die "This doesn't look like a SillyBunny folder: $migrate_from"

    if [[ -d "$migrate_from/.git" ]]; then
        # A proper bootstrap-managed Git install has scripts/self-update.sh alongside
        # .git. Old ZIP releases that were packaged from a git clone also contain .git
        # but do not have the self-update script, so migration from them is allowed.
        if [[ -f "$migrate_from/scripts/self-update.sh" ]]; then
            # Repair preserves the old checkout; all other migration checks still apply.
            if (( ! allow_git_source )); then
                die "$migrate_from is already a Git install and updates itself. Run its start.sh instead of migrating."
            fi
        else
            log "Note: $migrate_from contains a .git folder but no self-update script; treating it as a ZIP release."
        fi
    fi

    if [[ "$migrate_from" == "$install_dir" ]]; then
        die "The old install is at the target folder. Pick a new folder with --dir, for example: --dir \"$HOME/SillyBunny-new\""
    fi

    case "$install_dir/" in
        "$migrate_from/"*) die 'The new install folder cannot be inside the old one.' ;;
    esac

    # Quote "$data_root" and split with parameter expansion so spaces and glob characters stay literal.
    local data_root
    data_root="$(read_data_root "$migrate_from")"
    if [[ "$data_root" != /* ]]; then
        local rest="$data_root" seg has_real_segment=0
        while [[ -n "$rest" ]]; do
            seg="${rest%%/*}"
            if [[ "$rest" == */* ]]; then
                rest="${rest#*/}"
            else
                rest=''
            fi
            if [[ "$seg" == '..' ]]; then
                has_real_segment=-1
                break
            elif [[ -n "$seg" && "$seg" != '.' ]]; then
                has_real_segment=1
            fi
        done
        if (( has_real_segment <= 0 )); then
            die "The old config.yaml has a dataRoot outside its folder ($data_root). Set an absolute dataRoot there, then rerun."
        fi
    fi
}

# Copies the entries of an old folder, skipping anything the new clone tracks
# (bundled plugins and extensions stay at the version that was just installed).
copy_untracked_entries() {
    local relative="$1"
    local source="$migrate_from/$relative"
    local target="$install_dir/$relative"
    local entry name

    [[ -d "$source" ]] || return 0
    mkdir -p "$target"

    for entry in "$source"/* "$source"/.[!.]* "$source"/..?*; do
        [[ -e "$entry" || -L "$entry" ]] || continue
        name="${entry##*/}"
        if git -C "$install_dir" ls-files --error-unmatch -- "$relative/$name" >/dev/null 2>&1; then
            continue
        fi
        cp -Rp "$entry" "$target/"
        migrated_items+=("$relative/$name")
    done
}

# Rewrites `cors.origin` from the old default to 2.0's default `[]`. The old defaults list the one string "null",
# and the server of 2.0 warns about that value on every start. No YAML parser exists before the install, so only that
# exact block list is changed: no comment on its two lines, no other entry. Any other file stays byte for byte as it is.
reset_old_default_cors_origin() {
    local config="$1"
    local re_blank='^[[:space:]]*(#.*)?$'
    local re_cors='^cors:[[:space:]]*$'
    local re_origin='^([[:space:]]+)origin:[[:space:]]*$'
    local re_item='^([[:space:]]*)-[[:space:]]+"null"[[:space:]]*$'
    local re_dash='^([[:space:]]*)-([[:space:]]|$)'
    local re_indent='^([[:space:]]+)'
    # State: 0 before cors, 1 inside cors, 2 after the origin key, 3 after the "null" entry.
    local state=0 lineno=0 child_indent='' origin_line=0 origin_indent='' origin_eol=$'\n' item_line=0 item_has_newline=1
    local line text indent has_newline

    while :; do
        has_newline=1
        if ! IFS= read -r line; then
            [[ -n "$line" ]] || break
            has_newline=0
        fi
        lineno=$((lineno + 1))
        text="${line%$'\r'}"

        case "$state" in
            0)
                if [[ "$text" =~ $re_cors ]]; then
                    state=1
                fi
                ;;
            1)
                if [[ "$text" =~ $re_blank ]]; then
                    continue
                fi
                if [[ "$text" != [[:space:]]* ]]; then
                    return 0
                fi
                [[ "$text" =~ $re_indent ]]
                indent="${BASH_REMATCH[1]}"
                if [[ -z "$child_indent" ]]; then
                    child_indent="$indent"
                fi
                if [[ "$text" =~ $re_origin && "${BASH_REMATCH[1]}" == "$child_indent" ]]; then
                    origin_line="$lineno"
                    origin_indent="$indent"
                    if [[ "$line" == *$'\r' ]]; then
                        origin_eol=$'\r\n'
                    fi
                    state=2
                fi
                ;;
            2)
                if [[ "$text" =~ $re_item ]] && (( ${#BASH_REMATCH[1]} >= ${#origin_indent} )); then
                    item_line="$lineno"
                    item_has_newline="$has_newline"
                    state=3
                else
                    return 0
                fi
                ;;
            3)
                if [[ "$text" =~ $re_blank ]]; then
                    continue
                fi
                if [[ "$text" =~ $re_dash ]] && (( ${#BASH_REMATCH[1]} >= ${#origin_indent} )); then
                    return 0
                fi
                [[ "$text" =~ $re_indent ]] && indent="${BASH_REMATCH[1]}" || indent=''
                if (( ${#indent} > ${#origin_indent} )); then
                    return 0
                fi
                break
                ;;
        esac
    done < "$config"

    if (( state != 3 )); then
        return 0
    fi
    # A config.yaml that cannot be written keeps the old value, so that the migration can go on. The server still
    # warns about that value at each start.
    [[ -w "$config" ]] || return 0

    local rewritten
    rewritten="$(mktemp "$config.XXXXXX")" || return 0
    if {
        head -n "$((origin_line - 1))" "$config" &&
            printf '%sorigin: []' "$origin_indent" &&
            if (( item_has_newline )); then printf '%s' "$origin_eol"; fi &&
            tail -n "+$((item_line + 1))" "$config"
    } > "$rewritten" && cat "$rewritten" > "$config"; then
        log 'Changed cors.origin in config.yaml from the old default ["null"] to [], the default of this version.'
    fi
    rm -f "$rewritten"
}

# A data root inside the install folder that .gitignore does not cover shows up as an untracked change. The updater
# then refuses to run, and the in-app update with Auto-Stash would stash the data. Excluding the folder in the
# clone's own .git/info/exclude keeps the tracked .gitignore as it is.
exclude_data_root() {
    local relative="$1"
    local segment rest="$relative" normalized=''

    while [[ -n "$rest" ]]; do
        segment="${rest%%/*}"
        if [[ "$rest" == */* ]]; then
            rest="${rest#*/}"
        else
            rest=''
        fi
        if [[ -n "$segment" && "$segment" != '.' ]]; then
            normalized="${normalized:+$normalized/}$segment"
        fi
    done
    # The default folder is in .gitignore, but its tracked .gitkeep makes git check-ignore report it as not ignored.
    [[ -n "$normalized" && "$normalized" != 'data' ]] || return 0

    if git -C "$install_dir" check-ignore -q -- "$normalized/"; then
        return 0
    fi

    local exclude_file="$install_dir/.git/info/exclude"
    local pattern
    pattern="/$(printf '%s' "$normalized" | sed -e 's/[][\*?]/\\&/g')/"
    mkdir -p "${exclude_file%/*}"
    if [[ -s "$exclude_file" && -n "$(tail -c 1 "$exclude_file")" ]]; then
        printf '\n' >> "$exclude_file"
    fi
    printf '%s\n' "$pattern" >> "$exclude_file"
    log "Added $pattern to .git/info/exclude so that git and the updater do not count your data folder as a local change."
}

migrate_old_install() {
    local data_root

    log "Copying your data from $migrate_from. The old folder is left as it is."

    if [[ -f "$migrate_from/config.yaml" ]]; then
        cp -p "$migrate_from/config.yaml" "$install_dir/config.yaml"
        migrated_items+=('config.yaml')
        reset_old_default_cors_origin "$install_dir/config.yaml"
    fi

    data_root="$(read_data_root "$migrate_from")"
    if [[ "$data_root" == /* ]]; then
        log "Your data root is $data_root, outside the old folder; the new install will keep using it."
    else
        data_root="${data_root#./}"
        if [[ -d "$migrate_from/$data_root" ]]; then
            mkdir -p "$install_dir/$data_root"
            cp -Rp "$migrate_from/$data_root/." "$install_dir/$data_root/"
            migrated_items+=("$data_root/")
        fi
        exclude_data_root "$data_root"
    fi

    copy_untracked_entries plugins
    copy_untracked_entries public/scripts/extensions/third-party

    if [[ -f "$migrate_from/secrets.json" ]]; then
        cp -p "$migrate_from/secrets.json" "$install_dir/secrets.json"
        migrated_items+=('secrets.json')
    fi

    if [[ -d "$migrate_from/certs" ]]; then
        cp -Rp "$migrate_from/certs" "$install_dir/"
        migrated_items+=('certs/')
    fi

    if (( ${#migrated_items[@]} )); then
        log 'Copied:'
        printf '    %s\n' "${migrated_items[@]}"
    else
        log 'Nothing to copy was found in the old folder.'
    fi
}

clone_install() {
    log "Downloading SillyBunny ($ref) into $install_dir..."
    mkdir -p "$(dirname "$install_dir")"
    if is_android_app; then
        # Android only runs the Node server. Exclude non-runtime folders and historical tags to save storage and download time.
        # Git 2.54+ ignores --no-tags during initial clone when combined with --no-single-branch, so clone single-branch first
        # and then fetch the remaining remote branch tips with --no-tags.
        git -c advice.detachedHead=false clone --single-branch --no-tags --depth 1 --filter=blob:none --no-checkout --branch "$ref" -- "$repo" "$install_dir"
        git -C "$install_dir" remote set-branches origin '*'
        git -C "$install_dir" fetch --quiet --no-tags --depth 1 --filter=blob:none origin
        git -C "$install_dir" sparse-checkout init --no-cone
        git -C "$install_dir" sparse-checkout set --no-cone '/*' '!/.github/' '!/android/' '!/assets-src/' '!/docs/' '!/output/' '!/screenshots/' '!/tests/'
        git -C "$install_dir" checkout --quiet
        # Pre-fetch the min-app-version blob while online so offline gate checks succeed without
        # materializing android/ in the working tree.
        git -C "$install_dir" show 'HEAD:android/min-app-version' >/dev/null 2>&1 || true
    else
        git -c advice.detachedHead=false clone --filter=blob:none --branch "$ref" -- "$repo" "$install_dir"
    fi

    if ! git -C "$install_dir" symbolic-ref --quiet HEAD >/dev/null 2>&1; then
        log "Installed tag $ref. Automatic updates are off for a pinned tag."
        log "To follow stable releases later, run: git -C \"$install_dir\" checkout release"
    fi
}

is_official_repo() {
    local normalized="${repo%/}"
    normalized="${normalized%.git}"
    [[ "$normalized" == 'https://github.com/SillyBunnyTeam/SillyBunny' ]]
}

# Best-effort seeding of prebuilt dist/lib and dist/frontend from GitHub Release
# tarballs during fresh installs (including Android APK first run and Repair).
# Falls back silently to raw public/ when the ref has no release assets or the
# network is unavailable.
seed_release_assets() {
    case "$(printf '%s' "${SILLYBUNNY_SKIP_RELEASE_ASSETS:-}" | tr '[:upper:]' '[:lower:]')" in
        1|true|yes|on) return 0 ;;
    esac

    # Avoid hitting github.com when installing from a local fixture or third-party fork
    # unless a custom release-asset base URL is explicitly configured.
    if [[ -z "${SILLYBUNNY_RELEASE_ASSET_BASE_URL:-}" ]] && ! is_official_repo; then
        return 0
    fi

    local seed_script="$install_dir/scripts/seed-release-assets.js"
    [[ -f "$seed_script" ]] || return 0

    local runtime_bin=''
    if [[ "$runtime_override" == bun ]]; then
        if have_command bun; then
            runtime_bin='bun'
        elif have_command node; then
            runtime_bin='node'
        fi
    elif is_android_app || [[ "$runtime_override" == node ]]; then
        if have_command node; then
            runtime_bin='node'
        elif have_command bun; then
            runtime_bin='bun'
        fi
    elif have_command bun; then
        runtime_bin='bun'
    elif have_command node; then
        runtime_bin='node'
    fi
    [[ -n "$runtime_bin" ]] || return 0

    local release_tag=''
    release_tag="$(git -C "$install_dir" describe --tags --exact-match HEAD 2>/dev/null || true)"
    if [[ ! "$release_tag" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
        release_tag=''
        local current_branch=''
        current_branch="$(git -C "$install_dir" symbolic-ref --short -q HEAD 2>/dev/null || true)"
        if [[ -z "$current_branch" && "$ref" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
            # Shallow --no-tags clones of a release tag land on detached HEAD without local tags.
            release_tag="$ref"
        elif [[ "$current_branch" == 'release' && -f "$install_dir/package.json" ]]; then
            local pkg_version=''
            pkg_version="$("$runtime_bin" -e 'try{const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version||"";if(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v))process.stdout.write("v"+v);}catch{}' "$install_dir/package.json" 2>/dev/null || true)"
            if [[ "$pkg_version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
                release_tag="$pkg_version"
            fi
        fi
    fi
    [[ -n "$release_tag" ]] || return 0

    # seed-release-assets.js writes this file when the release publishes no tarballs.
    local no_assets_tag=''
    if [[ -f "$install_dir/dist/.release-assets-none" ]]; then
        IFS= read -r no_assets_tag < "$install_dir/dist/.release-assets-none" || true
        no_assets_tag="${no_assets_tag%$'\r'}"
        [[ "$no_assets_tag" != "$release_tag" ]] || return 0
    fi

    "$runtime_bin" "$seed_script" --optional --repo "$install_dir" --tag "$release_tag" || true
}

update_install() {
    log "SillyBunny is already installed in $install_dir. Updating it instead of reinstalling."
    if (( ref_overridden )); then
        log "--ref is ignored for an existing install."
    fi
    bash "$install_dir/scripts/self-update.sh" --optional
}

start_install() {
    if (( ! start_after )); then
        log "Done. Start SillyBunny with: bash \"$install_dir/start.sh\""
        return
    fi

    log 'Starting SillyBunny...'
    cd "$install_dir"
    case "$runtime_override" in
        bun)  SILLYBUNNY_USE_BUN=1  exec bash ./start.sh ;;
        node) SILLYBUNNY_USE_NODE=1 exec bash ./start.sh ;;
        *)                          exec bash ./start.sh ;;
    esac
}

# Expand a user-typed path: handle literal ~ from read without word-splitting.
expand_path() {
    local p="$1"
    # shellcheck disable=SC2088
    case "$p" in
        '~') printf '%s\n' "$HOME" ;;
        '~/'*) printf '%s\n' "$HOME/${p#\~/}" ;;
        *) printf '%s\n' "$p" ;;
    esac
}

# Interactive setup wizard. Called by main() when no arguments were passed and
# stdin is a terminal. Sets install_dir, migrate_from, and start_after.
run_wizard() {
    local answer=''

    printf '\n'
    printf '[SillyBunny] Setup\n'
    printf '══════════════════════════════════════════\n'
    printf '\n'

    # Step 1 — install directory
    local default_dir="$HOME/SillyBunny"
    printf 'Install directory\n'
    printf '  Where should SillyBunny be installed?\n'
    printf '  Leave blank for the default: %s\n' "$default_dir"
    while true; do
        printf '  > '
        read -r answer
        local candidate
        candidate="$(resolve_path "$(expand_path "${answer:-$default_dir}")")"
        if holds_installer "$candidate"; then
            printf '  That folder holds this installer (%s), and the install needs an empty folder.\n' "$installer_name"
            printf '  Pick another folder, for example: %s/SillyBunny\n' "$candidate"
            continue
        fi
        if [[ -n "$answer" ]]; then
            install_dir="$(expand_path "$answer")"
        fi
        break
    done

    # Step 2 — migration
    printf '\n'
    printf 'Migrate from an older installation? (optional)\n'
    printf '  If you have a previous SillyBunny ZIP release, enter its folder path\n'
    printf '  to copy your chats, settings, and plugins to the new install.\n'
    printf '  Leave blank to skip.\n'
    while true; do
        printf '  > '
        read -r answer
        if [[ -z "$answer" ]]; then
            migrate_from=''
            break
        fi
        local expanded
        expanded="$(expand_path "$answer")"
        if [[ ! -d "$expanded" ]]; then
            printf '  That folder does not exist. Try again, or leave blank to skip.\n'
            continue
        fi
        migrate_from="$expanded"
        break
    done

    # Step 3 — runtime (Linux/Termux only; macOS auto-selects Node)
    if [[ "$(uname -s 2>/dev/null)" != Darwin ]]; then
        printf '\n'
        printf 'Runtime\n'
        printf '  Which JavaScript runtime should SillyBunny use?\n'
        printf '  Bun is faster; Node.js is the fallback for systems where Bun has issues.\n'
        printf '  [B]un / [n]ode (default: Bun) '
        read -r answer
        # ${answer,,} needs bash 4; macOS ships bash 3.2 as /bin/bash.
        answer="$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]')"
        case "$answer" in
            n|node) runtime_override='node' ;;
            *)      runtime_override='bun'  ;;
        esac
    fi

    # Step 4 — start after install
    printf '\n'
    printf 'Start SillyBunny when setup finishes? [Y/n] '
    read -r answer
    answer="$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]')"
    case "$answer" in
        n|no) start_after=0 ;;
    esac

    local start_label='Yes'
    (( start_after == 0 )) && start_label='No'
    local runtime_label='default'
    [[ "$runtime_override" == 'bun'  ]] && runtime_label='Bun'
    [[ "$runtime_override" == 'node' ]] && runtime_label='Node.js'
    printf '\n'
    printf '══════════════════════════════════════════\n'
    printf '  Install to:          %s\n' "${install_dir:-$default_dir}"
    if [[ -n "$migrate_from" ]]; then
        printf '  Migrate from:        %s\n' "$migrate_from"
    fi
    if [[ "$(uname -s 2>/dev/null)" != Darwin ]]; then
        printf '  Runtime:             %s\n' "$runtime_label"
    fi
    printf '  Start after install: %s\n' "$start_label"
    printf '══════════════════════════════════════════\n'
    printf 'Press Enter to begin, or Ctrl+C to cancel. '
    read -r _
    printf '\n'
}

main() {
    parse_args "$@"

    if [[ -f "${BASH_SOURCE[0]:-}" ]]; then
        installer_name="$(basename "${BASH_SOURCE[0]}")"
    fi

    # Show the interactive wizard when the script is run directly with no
    # arguments in a terminal. Piped or scripted invocations skip it.
    if [[ -t 0 && $_argc -eq 0 ]]; then
        run_wizard
    fi

    [[ "$ref" != -* && "$repo" != -* ]] || die 'Invalid --ref or --repo value.'

    install_dir="$(resolve_path "${install_dir:-$HOME/SillyBunny}")"
    if [[ -n "$migrate_from" ]]; then
        migrate_from="$(resolve_path "$migrate_from")"
    fi

    if is_termux && is_shared_storage_path "$install_dir"; then
        die "Termux installs must stay in your Termux home, not Android shared storage. Use the default ($HOME/SillyBunny) or another folder under $HOME."
    fi

    install_git

    if [[ -d "$install_dir/.git" ]]; then
        is_sillybunny_dir "$install_dir" || die "$install_dir is a Git checkout of something else. Pick another folder with --dir."
        if [[ -n "$migrate_from" ]]; then
            die "$install_dir already has an install. Migrate into a new folder with --dir."
        fi
        update_install
        install_macos_node
        start_install
        return
    fi

    if [[ -e "$install_dir" ]] && ! is_empty_dir "$install_dir"; then
        if is_sillybunny_dir "$install_dir"; then
            die "$install_dir is an old ZIP install. Install into a new folder and copy your data across with: --dir \"$HOME/SillyBunny-new\" --migrate-from \"$install_dir\""
        fi
        if holds_installer "$install_dir"; then
            die "$install_dir holds this installer ($installer_name), and the install needs an empty folder. Install into a subfolder instead: --dir \"$install_dir/SillyBunny\""
        fi
        die "$install_dir exists and isn't empty. Pick another folder with --dir."
    fi

    if [[ -n "$migrate_from" ]]; then
        validate_migration_source
    fi

    clone_install

    if [[ -n "$migrate_from" ]]; then
        migrate_old_install
    fi

    install_macos_node
    seed_release_assets

    start_install
}

main "$@"
