#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SOURCE_README="$REPO_DIR/README.md"
TARGET_README="$REPO_DIR/.github/readme.md"
MODE="${1:-sync}"
MIRROR_NOTICE='<!-- This file mirrors the root README so GitHub renders the correct project homepage copy. -->'

case "$MODE" in
    sync|--sync)
        ;;
    check|--check)
        MODE="check"
        ;;
    -h|--help)
        cat <<'EOF'
Usage: bash scripts/sync-readme-mirror.sh [sync|--sync|check|--check]

sync / --sync   Update .github/readme.md from README.md
check / --check Exit with status 1 when the mirror is out of sync
EOF
        exit 0
        ;;
    *)
        echo "Unknown mode: $MODE" >&2
        exit 1
        ;;
esac

# README.md is copied verbatim into .github/readme.md, which sits one directory below the repository root.
# Keep every repository-local link and image path in README.md starting with '/' so GitHub resolves it
# from the repository root in both files.
check_root_relative_paths() {
    awk '
        BEGIN { bad = 0; in_fence = 0; fence_char = ""; fence_len = 0 }
        function strip_inline_code(s,    out, tick, tick_len, rest, tail, closed, m_start, m_len) {
            out = ""
            while (match(s, /`+/)) {
                out = out substr(s, 1, RSTART - 1)
                tick = substr(s, RSTART, RLENGTH)
                tick_len = RLENGTH
                rest = substr(s, RSTART + RLENGTH)
                tail = rest
                closed = 0
                while (match(tail, /`+/)) {
                    m_start = RSTART
                    m_len = RLENGTH
                    tail = substr(tail, m_start + m_len)
                    if (m_len == tick_len) {
                        out = out " "
                        s = tail
                        closed = 1
                        break
                    }
                }
                if (!closed) {
                    out = out tick
                    s = rest
                }
            }
            return out s
        }
        function check_url(url, kind) {
            sub(/^[ \t]+/, "", url)
            sub(/[ \t]+$/, "", url)
            if (url ~ /^<.*>$/) {
                url = substr(url, 2, length(url) - 2)
            }
            if (url != "" && url !~ /^(\/|#|[Hh][Tt][Tt][Pp][Ss]?:\/\/|[Mm][Aa][Ii][Ll][Tt][Oo]:|[Dd][Aa][Tt][Aa]:)/) {
                printf "%s:%d: non-root relative %s breaks .github/readme.md: %s\n", FILENAME, NR, kind, url > "/dev/stderr"
                bad = 1
            }
        }
        function check_srcset(s,    url, comma_pos) {
            while (1) {
                sub(/^[ \t,]+/, "", s)
                if (s == "" || !match(s, /^[^ \t]+/)) break
                url = substr(s, 1, RLENGTH)
                s = substr(s, RLENGTH + 1)
                if (url ~ /,$/) {
                    sub(/,+$/, "", url)
                    check_url(url, "srcset path")
                    continue
                }
                check_url(url, "srcset path")
                comma_pos = index(s, ",")
                if (comma_pos == 0) break
                s = substr(s, comma_pos + 1)
            }
        }
        {
            sub(/\r$/, "")
            if (!in_fence) {
                if (match($0, /^ ? ? ?(```+|~~~+)/)) {
                    run = substr($0, RSTART, RLENGTH)
                    sub(/^ +/, "", run)
                    ch = substr(run, 1, 1)
                    rest_after = substr($0, RSTART + RLENGTH)
                    # CommonMark forbids backticks in the info string of a backtick code fence.
                    if (ch != "`" || index(rest_after, "`") == 0) {
                        in_fence = 1
                        fence_char = ch
                        fence_len = length(run)
                        next
                    }
                }
            } else {
                if (match($0, /^ ? ? ?(```+|~~~+)[ \t]*$/)) {
                    run = substr($0, RSTART, RLENGTH)
                    gsub(/[ \t]+/, "", run)
                    if (substr(run, 1, 1) == fence_char && length(run) >= fence_len) {
                        in_fence = 0
                        fence_char = ""
                        fence_len = 0
                    }
                }
                next
            }

            if (match($0, /^ ? ? ?\[[^]]+\]:[ \t]*(<[^>]+>|[^ \t]+)/)) {
                ref_url = substr($0, RSTART, RLENGTH)
                sub(/^ ? ? ?\[[^]]+\]:[ \t]*/, "", ref_url)
                check_url(ref_url, "reference link")
                next
            }

            line = strip_inline_code($0)

            rest = line
            while (match(rest, /\]\([ \t]*(<[^>]+>|[^) \t]+)/)) {
                url = substr(rest, RSTART + 2, RLENGTH - 2)
                rest = substr(rest, RSTART + RLENGTH)
                check_url(url, "link")
            }

            rest = line
            while (match(rest, /(^|[ \t<"'\''])([Hh][Rr][Ee][Ff]|[Ss][Rr][Cc][Ss][Ee][Tt]|[Ss][Rr][Cc])[ \t]*=[ \t]*("[^"]+"|'\''[^'\'']+'\''|[^ \t>"'\''=]+)/)) {
                token = substr(rest, RSTART, RLENGTH)
                # Advance before calling check_srcset, because match() inside it overwrites global RSTART and RLENGTH.
                rest = substr(rest, RSTART + RLENGTH)
                sub(/^[ \t<"'\'']+/, "", token)
                eq = index(token, "=")
                name = tolower(substr(token, 1, eq - 1))
                sub(/[ \t]+$/, "", name)
                attr = substr(token, eq + 1)
                sub(/^[ \t]+/, "", attr)
                q = substr(attr, 1, 1)
                if (q == "\"" || q == "'\''") {
                    attr = substr(attr, 2, length(attr) - 2)
                }
                if (name == "srcset") {
                    check_srcset(attr)
                } else {
                    check_url(attr, name " path")
                }
            }
        }
        END { exit bad }
    ' "$SOURCE_README"
}

if [[ ! -f "$SOURCE_README" ]]; then
    echo "Source README not found: $SOURCE_README" >&2
    exit 1
fi

if ! check_root_relative_paths; then
    echo "Repository-local paths in README.md must start with '/' so .github/readme.md resolves them from the repository root." >&2
    exit 1
fi

TMP_FILE="$(mktemp)"
cleanup() {
    rm -f "$TMP_FILE"
}
trap cleanup EXIT

printf '%s\n\n' "$MIRROR_NOTICE" > "$TMP_FILE"
cat "$SOURCE_README" >> "$TMP_FILE"

if cmp -s "$TMP_FILE" "$TARGET_README"; then
    echo "README mirror is already in sync."
    exit 0
fi

if [[ "$MODE" == "check" ]]; then
    echo "README mirror is out of sync with README.md." >&2
    echo "Run: bash scripts/sync-readme-mirror.sh" >&2
    exit 1
fi

cp "$TMP_FILE" "$TARGET_README"
echo "Updated .github/readme.md from README.md."
