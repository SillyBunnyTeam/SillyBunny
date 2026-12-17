# Label, copy and button-form checks

**Read this when you change:** `tests/support/helpers/capitalisation.js`, `tests/support/helpers/label-reader.js`, `tests/support/helpers/copy-judge.js`, `tests/support/helpers/copy-origin.js`, `tests/support/helpers/button-forms.js`, `scripts/copy-strings.js`, `tests/support/fixtures/label-capitalisation-allowlist.json`, `tests/support/fixtures/settings-inventory.json`, `public/scripts/sillybunny-settings-presentation.js`, `public/locales/*.json`, any visible label or caption string.

## The label checker reads labels by role

- **Rule:** `checkLabel(role, text)` in `tests/support/helpers/capitalisation.js` holds the rule; `label-reader.js` finds labels in source. A helper that takes its label by position needs an entry in `POSITIONAL_HELPERS`, keyed by its defining file. Each allowlist entry has one reason. Read by hand a title passed through a variable (`showRequestError({ title })`).
- **Why:** The reader skips an unlisted helper and a variable, so those labels are never checked.
- **Guard:** partial: `tests/unit/ci/sillybunny-label-capitalisation.test.js` (fails on a stale allowlist entry, and on a tab module that calls a group helper with no `POSITIONAL_HELPERS` entry; it cannot see other unlisted helpers or variables)

## A check box drawn as a switch row

- **Rule:** A check box that the settings pass draws as a switch row takes header capitalisation, though its markup says check label. After you change such a label, record the settings inventory again (`SB_INVENTORY_RECORD=1`).
- **Why:** The inventory holds the rendered switch names, and a markup edit alone is not seen until it is recorded.
- **Guard:** `tests/audit/settings-inventory.e2e.js` (`checkSection` compares each rendered section with the recorded fixture)

## Locale keys of upstream strings

- **Rule:** Never rename an upstream key. For a string that SillyBunny code writes and a locale translates, add the header-case key beside the old one in every locale that holds it, with the same value, and use the new key.
- **Why:** An upstream line keeps its sentence-case key, and a repeated key fails the locale test.
- **Guard:** partial: `tests/unit/ci/locale-validators.test.js` (`repeats no key beyond the baseline`); adding the new key to every locale is not tested

## Period rule and origin of a string

- **Rule:** The rendered check holds a one-sentence caption or subtitle to no period only when `copy-origin.js` classes it as `sillybunny`; upstream and unknown strings keep their period. Join sentences at run time from period-free parts.
- **Why:** A joined note whose first part ends in a period is judged as a one-sentence caption, and edited upstream strings count as upstream.
- **Guard:** `tests/unit/ci/copy-origin.test.js` (`a hole does not run past the end of a sentence…`); the joined-note case has no test

## Copy placeholder markers

- **Rule:** When a placeholder gets its real string, remove `data-sb-copy-placeholder` and `data-sb-copy-slot` from that site. Keep them on a part that is still open.
- **Why:** A stale marker still marks written text as unsupplied.
- **Guard:** partial: `tests/e2e/home/home-windows.e2e.js` (`expectSlots` fails when a found slot holds text other than the placeholder; `expectNoUnmarkedPlaceholder` fails on placeholder text without both attributes); only the sites those specs open

## Button forms and hidden transports

- **Rule:** A button shows an icon or a label, not both. Add each button you convert to `BUTTON_FORMS` in `tests/support/helpers/button-forms.js`. Before you convert a legacy button, check that it is shown: hidden transports (controls that a menu clicks) and templates keep their markup.
- **Why:** The test lists buttons by hand, so an unlisted button escapes it.
- **Guard:** partial: `tests/unit/ci/sillybunny-button-forms.test.js` (only the listed buttons)

## A `SillyBunny:` marker and the label reader

- **Rule:** Put the `SillyBunny:` marker at the end of the line of the changed string, after the label the reader checks, when the statement also holds upstream labels.
- **Why:** The reader counts every label in a marked statement as SillyBunny-written, so an upstream label beside it is judged by the rule.
- **Guard:** `tests/unit/ci/sillybunny-label-capitalisation.test.js` (`a marker from the line above an element or statement down to the label makes the label SillyBunny-written`)

## Rows and group headings without written captions

- **Rule:** Return null from `createRowSubtitle()` and omit the description line in `ensureDescription()` when a row or group has no caption or `title` text. Never inject fallback placeholder text when a heading or sampler card has none.
- **Why:** Fallback captions litter settings pages with placeholder text and break caption and sampling layout checks.
- **Guard:** `tests/unit/settings/sillybunny-settings-captions.test.js`, `tests/unit/extensions/sillybunny-extension-settings.test.js`, `tests/e2e/connections/sillybunny-backend-settings.e2e.js`
