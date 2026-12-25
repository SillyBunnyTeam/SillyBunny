# Derived art files

**Read this when you change:** `assets-src/art/**`, `scripts/art/**`, `public/img/sillybunny/**`, `default/content/sillybunny-managed.json`, `public/scripts/sillybunny-home/art-sources.js`, `.github/workflows/art-derive.yml`.

## Shipped art comes from its masters

- **Rule:** Edit the master in `assets-src/art/master/`, then run `node scripts/art/cli.js derive --write`. Never edit a shipped picture, icon or motion file by hand. `prove` derives every output again and compares it byte for byte. Run `npm ci --prefix scripts/art` first.
- **Why:** A hand-edited file fails `prove` with `output-stale`, and a stale manifest hash with `manifest-stale`.
- **Guard:** `scripts/art/test/prove.test.js` (the shipped art is what its masters give, byte for byte; `output-stale` and `manifest-stale` are told apart), `scripts/art/test/check.test.js`; run by `.github/workflows/art-derive.yml`, which a path filter can skip.

## A changed card or sprite folder needs a new managed version

- **Rule:** After `derive --write` changes a card or an expression-pack folder, run `node scripts/art/cli.js bump --write`. It raises the version in `default/content/sillybunny-managed.json` and writes it into the card's `character_version`. `check` reports `managed-stale` until you do.
- **Why:** A card or sprite file that changes without a new version never reaches an install that holds the earlier one.
- **Guard:** `scripts/art/test/managed.test.js` (a changed card is reported as `managed-stale`), `scripts/art/test/pack.test.js` (the same for a sprites folder, and `bump --write` keeps the earlier hashes; `managed-unrelated`), `tests/unit/data/sillybunny-shipped-managed-content.test.js` (the manifest equals what the build script writes)

## Cache keys follow the files

- **Rule:** Let `node scripts/art/cli.js bump --write` give new keys to a group of art files that changed (`ART_VERSION` in `public/scripts/sillybunny-home/art-sources.js` and `public/scripts/sillybunny-splash.js`, and the `?v=` of the splash script in `public/index.html`). Do not edit them by hand.
- **Why:** `public/sw.js` serves `/img/` stale-while-revalidate by full URL, so a changed file under an old key never reaches a user who has the old one.
- **Guard:** `scripts/art/test/keys.test.js` (the keys of the checkout are current; a changed file moves its key and the `index.html` link)

## The loop script key is by hand

- **Rule:** Change `LOOP_SCRIPT_VERSION` in `public/scripts/sillybunny-splash.js` whenever `public/scripts/sillybunny-splash-loop.js` changes. The frames and the manifest take their key from `ART_VERSION`, not from it.
- **Why:** The loop script is injected, not named in `index.html`, so `bump` does not see it, and users keep the old script.
- **Guard:** `tests/unit/home/sillybunny-splash-loop.test.js` (a changed loop script with the same key fails; the key and the hash are in `tests/support/fixtures/splash-loop-script.json`)

## Measurements that the derive does not give

- **Rule:** The app holds art numbers by hand: `PIXEL_ART` and `HERO_CENTRE` (`public/scripts/sillybunny-home/art-sources.js`), `ART` (`sillybunny-splash.js`) and `cardFraming` (`sillybunny-home/assistant-registry.js`). When a picture is redrawn, update them, and measure `HERO_CENTRE`, the `chin` row and the card faces again.
- **Why:** An old size draws the new file stretched into the old box, and a stale centre or zoom leaves the hero or a card off balance.
- **Guard:** partial: `tests/unit/art/sillybunny-home-art-sources.test.js` (size and grid of each Home picture), `scripts/art/test/hero-centre.test.js` (`HERO_CENTRE` against the opacity of each hero picture), `tests/unit/home/sillybunny-splash.test.js` (splash size and manifest). The card faces have no guard.
