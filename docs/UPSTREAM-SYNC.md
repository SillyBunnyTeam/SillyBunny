# SillyBunny Upstream Sync Process

This is a technical reference for the few people who merge SillyTavern, the upstream project, into SillyBunny. If you send a normal PR, you only need to know that a sync is always a separate PR.

The sections "Rules" to "Check the Result" are the procedure. The last section, "Record of Past Syncs", is history with dates.

## Table of Contents

- [Rules](#rules)
- [Prepare](#prepare)
- [Merge](#merge)
- [Check the Result](#check-the-result)
- [Record of Past Syncs](#record-of-past-syncs)

---

## Rules

- **Sync from a release tag.** Sync from the latest upstream release tag, not from upstream `staging`.
- **Do the sync first.** When upstream publishes a new release tag, a sync has priority over new features and bug fixes.
- **One sync, one PR.** A sync is a standalone pull request (PR) with a `sync:` title. It targets `staging`. Never mix feature or fix work into it. Make follow-up fixes in later PRs.
- **Use a merge commit.** Merge the sync PR with a merge commit. A squash or a rebase drops the upstream parent. Then the tag commit is not in `staging`'s history, and the next sync sees the same upstream changes again.
- **Keep upstream tags out of `origin`.** Never run `git push --tags`. See [docs/RELEASE-PROCESS.md](RELEASE-PROCESS.md).
- **Protect every divergence.** Each change to an upstream-origin file needs a `SillyBunny:` comment and an entry in the touch ledger. The touch ledger, [docs/UPSTREAM-TOUCH-LEDGER.md](UPSTREAM-TOUCH-LEDGER.md), is a table of every upstream file we changed. Conflicts must fall only in files that the ledger and its tests already protect.

---

## Prepare

1. Find the newest upstream release tag on [github.com/SillyTavern/SillyTavern/releases](https://github.com/SillyTavern/SillyTavern/releases).
2. Fetch the tag into `refs/remotes/upstream/`, and not into `refs/tags/`. Then `git push --tags` cannot push it by accident.

   ```
   ST_TAG=X.Y.Z
   git fetch origin
   git fetch --no-tags https://github.com/SillyTavern/SillyTavern.git \
     "refs/tags/$ST_TAG:refs/remotes/upstream/st-$ST_TAG"
   ```

3. Optional: if you add a git remote named `upstream`, stop it from fetching tags.

   ```
   git config remote.upstream.tagOpt --no-tags
   ```

4. Print the current merge base. It is the upstream commit that `staging` contains now.

   ```
   git merge-base origin/staging "refs/remotes/upstream/st-$ST_TAG"
   ```

5. Try the merge, and change no branch. Exit status 0 means that the merge is clean. A non-zero status means conflicts. The paths after the tree ID are the conflicted files.

   ```
   git merge-tree --write-tree --name-only origin/staging "refs/remotes/upstream/st-$ST_TAG"
   ```

   Do not add `--quiet`. With it, the command crashes (verified with git 2.53.0).
6. List the change set since the previous base. Use the merge base from step 4.

   ```
   PREV_BASE=$(git merge-base origin/staging "refs/remotes/upstream/st-$ST_TAG")
   git diff --stat "$PREV_BASE" "refs/remotes/upstream/st-$ST_TAG"
   ```

   Find the fork-sensitive files in the list. Check that the touch ledger and its tests protect each divergence in them.
7. Read the upstream changelog. Look for new dependencies and for changes to metadata or state formats.

---

## Merge

1. Create a branch from `staging`, and merge the tag into it with a merge commit.

   ```
   git switch -c sync/st-$ST_TAG origin/staging
   git merge "refs/remotes/upstream/st-$ST_TAG"
   ```

2. Resolve each conflict with care. Keep every `SillyBunny:` divergence, and check its ledger entry. Do not let an upstream change overwrite a custom UI change, a Bun-specific optimisation or a SillyBunny feature.
3. Remove a SillyBunny feature or patch, or migrate it to the upstream version, when upstream now implements it properly.
4. Check each new upstream UI element, such as a setting, menu or button. It must fit the fork's changed DOM structure.
5. Regenerate the list of upstream-origin files. It names the CSS, JavaScript and HTML files under `public/` that come from upstream. `tests/unit/ci/webkit-prefix-companions.test.js` skips these files.

   ```
   git ls-tree -r --name-only "refs/remotes/upstream/st-$ST_TAG" -- public \
     | grep -E '\.(css|js|html)$' | grep -v '^public/lib/' \
     | node -e 'const lines = require("node:fs").readFileSync(0, "utf8").trim().split(/\r?\n/); process.stdout.write(`${JSON.stringify(lines, null, 4)}\n`);' \
     > tests/support/fixtures/upstream-origin-public-files.json
   ```

   Then regenerate the upstream template fixture from `refs/remotes/upstream/release` in `tests/`, and commit it: `WRITE_UPSTREAM_TEMPLATE_FIXTURE=1 npm run test:unit -- upstream-template-compatibility`.

6. Upstream's test files have been moved and are now listed in `movedFrom` in `tests/support/fixtures/upstream-marker-baseline.json`. When git reports a modify/delete conflict on one of those upstream paths, apply upstream's change to the moved file and delete the old path. Place a new upstream test in `tests/unit/<area>/` or `tests/e2e/<area>/` and add it to `movedFrom`; a new file in `tests/frontend/` stays there. Then set the commit and the file list in `tests/support/fixtures/upstream-frontend-files.json` to the new tag.
7. If the tag is a new SillyTavern minor version, add an entry to `public/scripts/sillybunny-version-map.js` under the SillyBunny top-level version number (for example, `2` for v2.x, nested by the second number `0` for v2.0). Update `tests/unit/home/sillybunny-version-map.test.js` to match. The map tells extensions which SillyTavern version SillyBunny matches.
8. Update the ledger entries that your conflict work changed. Fill in "Validation" and "Last reviewed".
9. Commit the merge. In the message, say which side you kept for each conflicted file.
10. Open the PR into `staging` with a `sync:` title.

**Upstream agent files.** SillyTavern keeps agent instructions that SillyBunny does not ship as they are. Treat them in step 2 as follows:

- `.agents/skills/st-testing/`, `.agents/skills/st-ui-text/` and `.agents/skills/st-documentation/`: keep them deleted. Git reports a modify/delete conflict when upstream changes one; resolve it with `git rm`. Then read upstream's change, and update `sb-testing`, `sb-ui-text` or `sb-documentation` in `.agents/skills/` when the change applies to SillyBunny.
- `st-generation`, `st-macros`, `st-stscript`, `st-world-info` and `st-writing-extensions`: SillyBunny keeps them unchanged in `.agents/sillytavern-skills/`, so git applies upstream's changes to them as moved files. Edit nothing in them. Set the source tag and commit in `.agents/sillytavern-skills/README.md` to the new tag. Then compare upstream's change with the `sb-*` skill that names the file.
- A new upstream skill: decide with a maintainer whether SillyBunny keeps it in `.agents/sillytavern-skills/`, ports it to an `sb-*` skill, or drops it.
- `AGENTS.md` of SillyTavern: keep ours. Keep upstream's nested `AGENTS.md` files (`public/`, `src/`, `public/scripts/extensions/`) and `.claude/skills` deleted.

`tests/unit/ci/agent-skills.test.js` fails when a kept file differs from the commit that the README names, or when a dropped skill is back in `.agents/skills/`.

---

## Check the Result

1. Run `npm run lint` in the root and in `tests/`. In `tests/`, run `npm run test:unit`.
2. Run `npm run check:frontend-budgets`.
3. Start SillyBunny with `bun run start`, and then with `npm run start:node`. Both runtimes must work.
4. Run the end-to-end specs that your conflicts touched.
5. After the merge, run the command in "Prepare" step 4 again. It must print the tag commit.

These tests protect behaviour that a sync can break:

- `tests/unit/ci/webkit-prefix-companions.test.js` — the `-webkit-` companions in fork files.
- `tests/unit/home/sillybunny-version-map.test.js` — the version map.
- `tests/unit/connections/upstream-provider-parity.test.js` — provider requests.
- `tests/unit/chat/reasoning-effort-none.test.js` — the reasoning effort `none`.

[docs/lessons/provider-connections.md](lessons/provider-connections.md) and [docs/lessons/upstream-adapters-and-extensions.md](lessons/upstream-adapters-and-extensions.md) list known traps in a merge.

Each tagged SillyBunny release records the SillyTavern release that it is based on. See [docs/RELEASE-PROCESS.md](RELEASE-PROCESS.md).

---

## Record of Past Syncs

This section is history. You do not need it for the procedure. The facts in it are dated.

- **2026-06-11, PR #406 (`398e2087c`)** — we re-rooted SillyBunny's public history before the SillyTavern 1.18 migration, so older SillyBunny commits share no ancestry with upstream. This PR joined the histories with a merge commit at tag 1.18.0 (`51ad27fb86d39a3daca3adaa970375c9670c12df`). We ported the 1.18 code by hand.
- **2026-09-13, PR #843 (`1cb50e8b0`)** — the merge base moved to `c0a417b240c640037bab69529aa1e0c466c69397`, an upstream `staging` commit that tag 1.19.0 contains.
- **2026-11-09, PR #958 (`4df25e977`)** — a merge of upstream `staging` at `ad29cbda6`.
- **2026-11-23, PR #1017 (`b97b0a882`)** — a merge of tag 1.19.1 (`82b64a45c34facbc98ff4b9f33c067d3ccab6a17`) on the branch `sync/st-1.19.1`. The merge base moved from `ad29cbda6` to `82b64a45c`. In this merge, SillyBunny kept its own `package.json`, `package-lock.json` and `src/endpoints/` checks, and the deleted `.github/workflows/npm-publish.yml`. It took upstream's changes in `public/scripts/chats.js` and `src/charx.js`.
- **2026-12-22, PR #1195 (`aeaf9c252`)** — merges of tag 1.20.0 (`474801c4f8bb74425e8f62bbe4c81c52bf0bc5e4`) and tag 1.20.1 (`591f1ebe607ef8939317be695b4c6235b98ae4fc`) on the branch `sync/st-1.20.0`. The merge base moved from `82b64a45c` to `591f1ebe6`.
- **2026-12-29, PR #1257 (`5b153ec45`)** — a merge of tag 1.20.2 (`ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4`) on the branch `sync/st-1.20.2`. The merge base moved from `591f1ebe6` to `ee4bd4fd7`. The branch started at `release` (v2.0.0), so that the v2.0.1 hotfix can take the same commits.

As of 2026-12-29, the newest upstream release tag is 1.20.2, and `staging` contains it.
