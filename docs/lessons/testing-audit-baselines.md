# Testing: audit baselines, ratchets and parity rules

**Read this when you change:** `scripts/audit-design-rules.js`, `scripts/design-rule-baseline.json`, `scripts/update-parity-allowlist.js`, `tests/support/fixtures/parity-allowlist.json`, `tests/support/fixtures/axe-baseline.json`, `tests/support/fixtures/copy-baseline.json`, `tests/support/fixtures/settings-inventory.json`, `tests/support/helpers/settings-inventory-*.js`, `tests/support/helpers/parity/**`, `tests/support/helpers/libadwaita-audit.js`.

## Design-rule and parity baselines go down only

- **Rule:** Change them by script, never by hand. Design rules: `node scripts/audit-design-rules.js --update`, in the same commit as the CSS change (`--allow-increase` for a rise). Parity allow-list: `node scripts/update-parity-allowlist.js --lower` after an entry goes, or `--census <dir> --write` to record again (`--allow-increase` for a rise).
- **Why:** A count above its baseline fails, and so does one below it, so each file equals the tree.
- **Guard:** `tests/unit/ci/design-rule-ratchet.test.js` (counts above or below the baseline), `tests/unit/ci/parity-allowlist.test.js` (the ratchet only falls)

## Axe, copy and inventory baselines

- **Rule:** Refresh them with the audit spec: `SURFACE_AXE_UPDATE=1`, `SURFACE_COPY_UPDATE=1`, or `SB_INVENTORY_RECORD=1` with `audit/settings-inventory.e2e.js`. An axe or copy update adds nothing to the `sillybunny` section without `SURFACE_AXE_ALLOW_SILLYBUNNY=1` or `SURFACE_COPY_ALLOW_SILLYBUNNY=1`.
- **Why:** A new violation or string in a SillyBunny surface then fails until a person accepts it.
- **Guard:** partial: `tests/audit/surface-audit.e2e.js` and `tests/audit/settings-inventory.e2e.js` (opt-in); no unit test runs them.

## Parity rules that cite the design documents

- **Rule:** A canonical value in `tests/support/helpers/parity/` that cites `docs/DESIGN.md` changes when the document does. Record the allow-list again afterwards (`SB_PARITY_RECORD=1 SB_CENSUS_DIR=<dir> SURFACE_CHECKS=parity` with the audit config, then `node scripts/update-parity-allowlist.js --census <dir> --write --allow-increase`).
- **Why:** A stale canonical value reports the old design as the right one and the allow-list holds the wrong outliers.
- **Guard:** partial: `tests/unit/ci/parity-allowlist.test.js` (a registered entry cites `docs/DESIGN.md`, `docs/DESIGN.json` or a decision id); it does not compare values.

## Axe version

- **Rule:** Keep `@axe-core/playwright` at an exact version in `tests/package.json`. After a bump, run the axe check with `SURFACE_AXE_UPDATE=1` and read the diff.
- **Why:** A change of axe's rules moves the baseline with no change in the app.
- **Guard:** none: no test covers it.

## Identity of a settings control in the inventory

- **Rule:** `identityOf()` in `tests/support/helpers/settings-inventory-collect.js` names a control by its id, `name`, first `data-*` hook in name order, the `data-sb-editor-field` of its row, then its label. Moving a control into a field or onto `createRow()` can change it. Record the inventory again, and keep the new key free of a title.
- **Why:** The inventory fails for each control whose key changed, and a title-based key changes with the copy.
- **Guard:** partial: `tests/audit/settings-inventory.e2e.js` compares with `tests/support/fixtures/settings-inventory.json` (opt-in); nothing warns before the run.

## Axe records key on the selector path

- **Rule:** When you add a wrapper element to a list, edit the changed selector path of its record in `tests/support/fixtures/axe-baseline.json` in place.
- **Why:** A record is keyed by its selector path, and a new wrapper changes the path.
- **Guard:** `tests/audit/surface-audit.e2e.js` (fails on a record that no longer occurs and on a new one)

## Parity selectors that match by class substring

- **Rule:** An `own` alternative in `tests/support/helpers/parity/` that matches `[class*="x" i]` or a bare tag excludes the neighbours that share the substring (`subtitle`, `titles`, `.ds-entity-row *`, a sheet's Close button). A header or status title selector excludes `subtitle`.
- **Why:** The rule measures elements that are not the part it names, and the allow-list fills with false outliers that hide real ones.
- **Guard:** none: comments at `tests/support/helpers/parity/header.js` and `status.js` state it; `SB_PARITY_INJECT_CSS` proves a rule still fails on a real difference.

## A family's canonical value is not a rule for every member

- **Rule:** Before you clear a parity entry by changing a size, find the tests that hold the element's own pattern (`expectSwitchGeometry` in `tests/e2e/connections/sillybunny-backend-settings.e2e.js`). When the difference is right for that member, record a `registered` entry that cites the `docs/DESIGN.md` section.
- **Why:** A size that clears parity can break the member's own pattern: a switch row in a dialog is not a list-sidebar row.
- **Guard:** none: no test covers it.

## `LIBADWAITA_AUDIT_ALLOWLIST` entries name one element

- **Rule:** An entry in `LIBADWAITA_AUDIT_ALLOWLIST` (`tests/support/helpers/libadwaita-audit.js`) names the failing element and gives a reason. Do not exempt a whole settings tab root to hide one failure.
- **Why:** A page-level exemption hides every real failure on that page, so the settings family passes with specific failures inside it.
- **Guard:** none: no test covers it.

## Ratchets that compare with `HEAD`

- **Rule:** `tests/unit/ci/copy-baseline.test.js` and `tests/unit/ci/upstream-template-compatibility.test.js` read the committed file with `git show HEAD:<path>`, so they judge only the uncommitted change. List a dropped upstream class, id or key in `REMOVED_ON_PURPOSE` in the same change.
- **Why:** The copy test fails on a `sillybunny` record that the working tree adds, also one added with `SURFACE_COPY_ALLOW_SILLYBUNNY=1`, until it is committed.
- **Guard:** partial: `tests/unit/ci/copy-baseline.test.js` and `tests/unit/ci/upstream-template-compatibility.test.js` judge the diff only; nothing checks that a drop is listed with its change.
