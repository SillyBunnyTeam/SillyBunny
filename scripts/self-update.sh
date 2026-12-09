#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
OPTIONAL=0

if [[ "${1:-}" == "--optional" ]]; then
    OPTIONAL=1
    shift
fi

finish_early() {
    local message="$1"

    # The APK gate logs before status I/O, then passes an empty message to exit once.
    if (( OPTIONAL )); then
        if [[ -n "$message" ]]; then
            echo "Skipping self-update: $message" >&2
        fi
        exit 0
    fi

    if [[ -n "$message" ]]; then
        echo "Self-update failed: $message" >&2
    fi
    exit 1
}

restore_lone_bun_lock_change() {
    local status_output="$1"
    local first_line="${status_output%%$'\n'*}"

    if [[ "$status_output" != "$first_line" || "${first_line:3}" != "bun.lock" ]]; then
        return 1
    fi

    if ! git ls-files --error-unmatch bun.lock >/dev/null 2>&1; then
        return 1
    fi

    echo "Restoring tracked bun.lock before self-update..."
    if git restore --staged --worktree -- bun.lock >/dev/null 2>&1; then
        return 0
    fi

    git reset HEAD -- bun.lock >/dev/null 2>&1 || true
    if ! git checkout -- bun.lock >/dev/null 2>&1; then
        finish_early "could not restore generated bun.lock."
    fi

    return 0
}

read_loose_ref_sha() {
    local ref_file="$1"
    local value=""

    if [[ ! -f "$ref_file" ]]; then
        return 1
    fi

    IFS= read -r value < "$ref_file" || value=""
    value="${value%$'\r'}"
    if [[ "$value" =~ ^[0-9a-fA-F]{40,64}$ ]]; then
        printf '%s\n' "$value"
        return 0
    fi

    return 1
}

# SillyBunny Android app: normalize decimal version codes without shell integer overflow.
normalize_android_version() {
    local value="$1"

    [[ "$value" =~ ^[0-9]+$ ]] || return 1
    while [[ ${#value} -gt 1 && "$value" == 0* ]]; do
        value="${value#0}"
    done
    printf '%s' "$value"
}

# SillyBunny Android app: gate the fetched code before any update decision.
check_android_app_update() {
    local installed required=null reason='' part branch temporary status_file tree_entry
    local minimum_parts=()
    local LC_ALL=C

    if (( behind > 0 )); then
        installed="$(normalize_android_version "${SILLYBUNNY_ANDROID_APP_VERSION_CODE:-}")" || installed=0

        # Check tree membership locally first so a promisor/network failure on a blobless clone
        # is never misclassified as a missing android/min-app-version file.
        if ! tree_entry="$(git ls-tree --name-only "$checked_upstream" -- android/min-app-version 2>/dev/null)"; then
            finish_early "could not inspect '$checked_upstream' for android/min-app-version."
        fi

        if [[ "$tree_entry" != "android/min-app-version" ]]; then
            reason=missing
        else
            # NUL-delimited fields retain whitespace, detect binary input and carry git's result.
            while IFS= read -r -d '' part; do
                minimum_parts+=("$part")
            done < <(if (( OPTIONAL )); then
                GIT_CONFIG_COUNT=2 \
                    GIT_CONFIG_KEY_0=http.lowSpeedLimit GIT_CONFIG_VALUE_0=1024 \
                    GIT_CONFIG_KEY_1=http.lowSpeedTime GIT_CONFIG_VALUE_1="$android_low_speed_time" \
                    git show "$checked_upstream:android/min-app-version" 2>/dev/null && printf '\0ok\0' || printf '\0fetch_error\0'
            else
                git show "$checked_upstream:android/min-app-version" 2>/dev/null && printf '\0ok\0' || printf '\0fetch_error\0'
            fi)

            if [[ "${minimum_parts[${#minimum_parts[@]}-1]}" == fetch_error ]]; then
                finish_early "could not read android/min-app-version from '$checked_upstream'."
            elif (( ${#minimum_parts[@]} != 2 )) || [[ ! "${minimum_parts[0]}" =~ ^[[:space:]]*([0-9]+)[[:space:]]*$ ]]; then
                reason=invalid
            else
                required="$(normalize_android_version "${BASH_REMATCH[1]}")"
                if (( ${#required} > ${#installed} )) \
                    || { (( ${#required} == ${#installed} )) && [[ "$required" > "$installed" ]]; }; then
                    reason=newer
                fi
            fi
        fi

        if [[ -n "$reason" ]]; then
            if (( OPTIONAL )); then
                echo "Skipping self-update: the update needs a newer SillyBunny app, or its android/min-app-version file is missing or invalid." >&2
            else
                echo "Self-update failed: the update needs a newer SillyBunny app, or its android/min-app-version file is missing or invalid." >&2
            fi
            if [[ -n "${SILLYBUNNY_ANDROID_STATUS_DIR:-}" ]]; then
                branch="${current_branch//\\/\\\\}"
                branch="${branch//\"/\\\"}"
                temporary="$SILLYBUNNY_ANDROID_STATUS_DIR/.update-blocked.json.$$"
                # Keep the shared status format atomic; a status I/O error must not allow a pull.
                if ! { mkdir -p -- "$SILLYBUNNY_ANDROID_STATUS_DIR" \
                    && printf '{"required":%s,"installed":%s,"reason":"%s","upstream":"%s","branch":"%s"}\n' \
                        "$required" "$installed" "$reason" "$checked_upstream" "$branch" > "$temporary" \
                    && mv -f -- "$temporary" "$SILLYBUNNY_ANDROID_STATUS_DIR/update-blocked.json"; }; then
                    rm -f -- "$temporary" || true
                fi
            fi
            finish_early ""
        fi
    fi

    if [[ -n "${SILLYBUNNY_ANDROID_STATUS_DIR:-}" ]]; then
        status_file="$SILLYBUNNY_ANDROID_STATUS_DIR/update-blocked.json"
        if [[ -e "$status_file" || -L "$status_file" ]]; then
            rm -f -- "$status_file" || finish_early "could not remove the update-blocked.json status file."
        fi
    fi
}

cd "$REPO_DIR"

if ! command -v git >/dev/null 2>&1; then
    finish_early "Git is not installed."
fi

git_dir=""
common_dir=""
if [[ -z "${GIT_DIR:-}" && -z "${GIT_WORK_TREE:-}" ]]; then
    if [[ -d "$REPO_DIR/.git" ]]; then
        git_dir="$REPO_DIR/.git"
    elif [[ -f "$REPO_DIR/.git" ]]; then
        IFS= read -r git_dir_line < "$REPO_DIR/.git" || git_dir_line=""
        git_dir_line="${git_dir_line%$'\r'}"
        if [[ "$git_dir_line" == gitdir:\ * ]]; then
            git_dir="${git_dir_line#gitdir: }"
            if [[ "$git_dir" != /* ]]; then
                git_dir="$REPO_DIR/$git_dir"
            fi
        fi
    fi

    if [[ -n "$git_dir" ]]; then
        common_dir="$git_dir"
        if [[ -f "$git_dir/commondir" ]]; then
            IFS= read -r common_rel < "$git_dir/commondir" || common_rel=""
            common_rel="${common_rel%$'\r'}"
            if [[ -n "$common_rel" ]]; then
                if [[ "$common_rel" == /* ]]; then
                    common_dir="$common_rel"
                else
                    common_dir="$git_dir/$common_rel"
                fi
            fi
        fi
    fi
fi

current_branch=""
if [[ -n "$git_dir" && -f "$git_dir/HEAD" ]]; then
    IFS= read -r head_line < "$git_dir/HEAD" || head_line=""
    head_line="${head_line%$'\r'}"
    if [[ "$head_line" == "ref: refs/heads/"* && "$head_line" != "ref: refs/heads/.invalid" ]]; then
        current_branch="${head_line#ref: refs/heads/}"
    elif [[ "$head_line" =~ ^[0-9a-fA-F]{40,64}$ ]]; then
        finish_early "detached HEAD checkouts cannot be updated automatically."
    fi
fi

if [[ -z "$current_branch" ]]; then
    if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        finish_early "this checkout is not a Git repository."
    fi

    current_branch="$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
    if [[ -z "$current_branch" ]]; then
        finish_early "detached HEAD checkouts cannot be updated automatically."
    fi
fi

# rev-parse prints the literal '@{upstream}' and exits non-zero when the tracked
# remote branch is missing, so the output alone cannot show a failure.
if ! upstream_ref="$(git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null)" || [[ -z "$upstream_ref" ]]; then
    gone_upstream="$(git for-each-ref --format='%(upstream:short)' "refs/heads/$current_branch" 2>/dev/null || true)"
    gone_remote="$(git config --get "branch.$current_branch.remote" 2>/dev/null || true)"
    if [[ -n "$gone_upstream" && -n "$gone_remote" && "$gone_remote" != "." ]]; then
        finish_early "branch '$current_branch' tracks '$gone_upstream', which was not found. Run 'git fetch $gone_remote' and try again. If the branch was deleted from '$gone_remote', run 'git switch release' to update from the release branch instead."
    fi
    finish_early "branch '$current_branch' does not have an upstream configured."
fi

if ! status_output="$(git status --porcelain --untracked-files=normal)"; then
    finish_early "could not read the repository status."
fi

if [[ -n "$status_output" ]]; then
    if [[ "${SILLYBUNNY_ANDROID_APP:-}" == 1 ]] || ! restore_lone_bun_lock_change "$status_output"; then
        finish_early "the working tree is not clean. Commit, stash, or remove local changes first."
    fi
fi

upstream_remote="${upstream_ref%%/*}"
if [[ -z "$upstream_remote" || "$upstream_remote" == -* ]]; then
    finish_early "branch '$current_branch' does not have a valid upstream remote."
fi

echo "Checking for updates on $upstream_ref..."
low_speed_time="${SILLYBUNNY_GIT_LOW_SPEED_TIME:-10}"
if [[ ! "$low_speed_time" =~ ^[1-9][0-9]*$ ]]; then
    low_speed_time=10
fi
android_low_speed_time="${SILLYBUNNY_GIT_LOW_SPEED_TIME:-5}"
if [[ ! "$android_low_speed_time" =~ ^[1-9][0-9]*$ ]]; then
    android_low_speed_time=5
fi

if [[ "${SILLYBUNNY_ANDROID_APP:-}" == 1 ]] && (( OPTIONAL )); then
    # Bound stalled mobile connections and skip fetching release tags during automatic Android cold-start checks.
    if ! GIT_CONFIG_COUNT=3 \
        GIT_CONFIG_KEY_0=http.lowSpeedLimit GIT_CONFIG_VALUE_0=1024 \
        GIT_CONFIG_KEY_1=http.lowSpeedTime GIT_CONFIG_VALUE_1="$android_low_speed_time" \
        GIT_CONFIG_KEY_2="remote.$upstream_remote.tagOpt" GIT_CONFIG_VALUE_2=--no-tags \
        git fetch --quiet "$upstream_remote"; then
        finish_early "could not fetch from '$upstream_remote'."
    fi
elif (( OPTIONAL )); then
    # 1 B/s aborts truly stalled transfers after low_speed_time while keeping slow links and pack progress alive.
    if ! git \
        -c "remote.$upstream_remote.tagOpt=--no-tags" \
        -c "http.lowSpeedLimit=1" \
        -c "http.lowSpeedTime=$low_speed_time" \
        fetch --quiet --no-tags -- "$upstream_remote"; then
        finish_early "could not fetch from '$upstream_remote'."
    fi
else
    if ! git fetch --quiet -- "$upstream_remote"; then
        finish_early "could not fetch from '$upstream_remote'."
    fi
fi

maybe_seed_release_assets() {
    local force_seed="${1:-}"
    local current_head_sha="${2:-}"

    case "$(printf '%s' "${SILLYBUNNY_SKIP_RELEASE_ASSETS:-}" | tr '[:upper:]' '[:lower:]')" in
        1|true|yes|on) return 0 ;;
    esac

    local seed_script="$REPO_DIR/scripts/seed-release-assets.js"
    [[ -f "$seed_script" ]] || return 0
    if [[ "$force_seed" != "force" && -f "$REPO_DIR/dist/lib/lib.manifest.json" && -f "$REPO_DIR/dist/frontend/asset-manifest.json" ]]; then
        if [[ -n "$current_head_sha" && -f "$REPO_DIR/dist/.release-assets-head" ]]; then
            local stamped_head=""
            IFS= read -r stamped_head < "$REPO_DIR/dist/.release-assets-head" || true
            stamped_head="${stamped_head%$'\r'}"
            if [[ "$stamped_head" == "$current_head_sha" ]]; then
                return 0
            fi
        elif [[ -z "$current_head_sha" ]]; then
            return 0
        fi
    fi

    local runtime_bin=""
    if command -v bun >/dev/null 2>&1; then
        runtime_bin="bun"
    elif command -v node >/dev/null 2>&1; then
        runtime_bin="node"
    else
        return 0
    fi

    local release_tag=""
    release_tag="$(git describe --tags --exact-match HEAD 2>/dev/null || true)"
    if [[ ! "$release_tag" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
        release_tag=""
        if [[ "$current_branch" == "release" && -f "$REPO_DIR/package.json" ]]; then
            local pkg_version=""
            pkg_version="$("$runtime_bin" -e 'try{const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version||"";if(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v))process.stdout.write("v"+v);}catch{}' "$REPO_DIR/package.json" 2>/dev/null || true)"
            if [[ "$pkg_version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
                release_tag="$pkg_version"
            fi
        fi
    fi
    [[ -n "$release_tag" ]] || return 0

    # Keep stamp format and 21600 s (6 h) TTL in sync with scripts/seed-release-assets.js and scripts/self-update.js.
    if [[ -f "$REPO_DIR/dist/.release-assets-none" ]]; then
        local no_assets_tag="" no_assets_ts="" now_sec=""
        {
            IFS= read -r no_assets_tag || true
            IFS= read -r no_assets_ts || true
        } 2>/dev/null < "$REPO_DIR/dist/.release-assets-none" || true
        no_assets_tag="${no_assets_tag%$'\r'}"
        no_assets_ts="${no_assets_ts%$'\r'}"
        if [[ "$no_assets_tag" == "$release_tag" && "$no_assets_ts" =~ ^[1-9][0-9]{0,14}$ ]]; then
            now_sec="$(date +%s 2>/dev/null || true)"
            if [[ "$now_sec" =~ ^[1-9][0-9]{0,14}$ ]] && (( now_sec >= no_assets_ts && now_sec - no_assets_ts < 21600 )); then
                return 0
            fi
        fi
    fi

    # seed-release-assets.js writes this file when gh could not verify: the tag, then describeGhState() of that moment
    # (the path, size and mtime in seconds of the first gh on the PATH, or "missing"). self-update.js builds the same text.
    local no_gh_stamp="$REPO_DIR/dist/.release-assets-no-gh"
    if [[ -f "$no_gh_stamp" ]]; then
        local no_gh_tag="" no_gh_state="" gh_path="" gh_stat="" current_gh_state="missing"
        {
            IFS= read -r no_gh_tag || true
            IFS= read -r no_gh_state || true
        } < "$no_gh_stamp"
        no_gh_tag="${no_gh_tag%$'\r'}"
        no_gh_state="${no_gh_state%$'\r'}"
        if [[ "$no_gh_tag" == "$release_tag" ]]; then
            gh_path="$(type -P gh 2>/dev/null || true)"
            if [[ -n "$gh_path" ]]; then
                gh_stat="$(stat -L -c '%s|%Y' "$gh_path" 2>/dev/null || stat -L -f '%z|%m' "$gh_path" 2>/dev/null || true)"
                if [[ -n "$gh_stat" ]]; then
                    current_gh_state="$gh_path|$gh_stat"
                fi
            fi
            [[ "$no_gh_state" != "$current_gh_state" ]] || return 0
        fi
    fi

    "$runtime_bin" "$seed_script" --optional --repo "$REPO_DIR" --tag "$release_tag" || true
}

read_rev_counts() {
    local target_ref="$1"
    local counts_output=""

    if ! counts_output="$(git rev-list --left-right --count "HEAD...$target_ref")"; then
        finish_early "could not compare the local branch with its upstream."
    fi
    read -r ahead behind <<< "$counts_output"
    if [[ ! "${ahead:-}" =~ ^[0-9]+$ || ! "${behind:-}" =~ ^[0-9]+$ ]]; then
        finish_early "received an unexpected response while comparing revisions."
    fi
}

local_sha=""
# SillyBunny Android app: other install methods retain their existing update flow.
if [[ "${SILLYBUNNY_ANDROID_APP:-}" == 1 ]]; then
    # Pin the app's check and update to one commit even if the tracking ref moves.
    checked_upstream="$(git rev-parse '@{upstream}' 2>/dev/null)" || finish_early "could not read the upstream commit."
    if [[ -n "$common_dir" && "$current_branch" != *..* ]]; then
        local_sha="$(read_loose_ref_sha "$common_dir/refs/heads/$current_branch" || true)"
    fi
    if [[ -z "$local_sha" ]]; then
        local_sha="$(git rev-parse HEAD 2>/dev/null || true)"
    fi
    if [[ -n "$local_sha" && "$local_sha" == "$checked_upstream" ]]; then
        ahead=0
        behind=0
    else
        read_rev_counts "$checked_upstream"
    fi
    check_android_app_update
else
    if [[ -n "$common_dir" && "$current_branch" != *..* && "$upstream_ref" != *..* ]]; then
        local_sha="$(read_loose_ref_sha "$common_dir/refs/heads/$current_branch" || true)"
        remote_sha="$(read_loose_ref_sha "$common_dir/refs/remotes/$upstream_ref" || true)"
        if [[ -n "$local_sha" && "$local_sha" == "$remote_sha" ]]; then
            echo "SillyBunny is already up to date."
            maybe_seed_release_assets "" "$local_sha"
            exit 0
        fi
    fi

    read_rev_counts '@{upstream}'
fi

if (( ahead > 0 && behind > 0 )); then
    finish_early "branch '$current_branch' has diverged from '$upstream_ref'. Resolve it manually before using self-update."
fi

if (( ahead > 0 )); then
    echo "Local branch '$current_branch' is already ahead of '$upstream_ref'; nothing to pull."
    exit 0
fi

if (( behind == 0 )); then
    echo "SillyBunny is already up to date."
    maybe_seed_release_assets "" "$local_sha"
    exit 0
fi

before_rev="$(git rev-parse --short HEAD)"

echo "Updating SillyBunny..."
if [[ "${SILLYBUNNY_ANDROID_APP:-}" == 1 ]]; then
    # A pull would refetch and could merge an unchecked commit in the Android app.
    if (( OPTIONAL )); then
        if ! GIT_CONFIG_COUNT=2 \
            GIT_CONFIG_KEY_0=http.lowSpeedLimit GIT_CONFIG_VALUE_0=1024 \
            GIT_CONFIG_KEY_1=http.lowSpeedTime GIT_CONFIG_VALUE_1="$android_low_speed_time" \
            git merge --ff-only "$checked_upstream"; then
            finish_early "git merge --ff-only failed."
        fi
    else
        if ! git merge --ff-only "$checked_upstream"; then
            finish_early "git merge --ff-only failed."
        fi
    fi
elif (( OPTIONAL )); then
    if ! git \
        -c "remote.$upstream_remote.tagOpt=--no-tags" \
        -c "http.lowSpeedLimit=1" \
        -c "http.lowSpeedTime=$low_speed_time" \
        pull --ff-only; then
        finish_early "git pull --ff-only failed."
    fi
else
    if ! git pull --ff-only; then
        finish_early "git pull --ff-only failed."
    fi
fi

after_rev="$(git rev-parse --short HEAD)"
echo "Updated SillyBunny from $before_rev to $after_rev."
maybe_seed_release_assets force
