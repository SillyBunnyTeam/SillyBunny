# SillyTavern Skills

This folder holds six skills of upstream SillyTavern, unchanged:

- `st-generation/SKILL.md`
- `st-macros/SKILL.md`
- `st-stscript/SKILL.md`
- `st-ui-text/SKILL.md`
- `st-world-info/SKILL.md`
- `st-writing-extensions/SKILL.md`

Source: SillyTavern 1.20.0, tag commit `474801c4f8bb74425e8f62bbe4c81c52bf0bc5e4`, folder `.agents/skills/`. Tags 1.20.1 (`591f1ebe607ef8939317be695b4c6235b98ae4fc`) and 1.20.2 (`ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4`) do not change these files.

## Why We Keep Them

These skills describe SillyTavern code that SillyBunny shares: prompt building and providers, the macro engine, slash commands and STscript, World Info, and the extension API; the text skill also shows how SillyTavern words labels, tooltips and notifications. SillyBunny's documents do not describe these internals again. A SillyBunny skill in `.agents/skills/` names the SillyTavern skill to read for them.

This folder is not a skill folder, so agents do not discover these skills by their descriptions. Read one only when a SillyBunny skill names it.

## Priority

`docs/` and the SillyBunny skills in `.agents/skills/` take priority over these files. When a file here disagrees with them, follow `docs/` and the SillyBunny skill.

These files link to upstream files that SillyBunny does not ship: the root, `public/`, `src/` and `public/scripts/extensions/` `AGENTS.md` files of SillyTavern, and the skills `st-testing` and `st-documentation`. In SillyBunny, read `AGENTS.md`, `docs/`, and the skills `sb-testing`, `sb-ui-text` and `sb-documentation` instead. Paths such as `tests/<topic>.test.js` and `tests/frontend/<Topic>.e2e.js` are SillyTavern's test layout; `sb-testing` names ours.

## Upstream Syncs

An upstream sync updates these files unchanged: git applies upstream's edits to them as moved files. Do not edit them by hand. `tests/unit/ci/agent-skills.test.js` checks that each file is equal to the source commit above, when that commit is in the clone. A sync that changes the files also updates the source line above.
