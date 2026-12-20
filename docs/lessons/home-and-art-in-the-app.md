# Home page and art in the app

**Read this when you change:** `public/scripts/sillybunny-home/**`, `public/css/sillybunny-home.css`, `public/scripts/sillybunny-splash.js`, `public/scripts/sillybunny-splash-loop.js`, `public/scripts/sillybunny-login-art.js`, `public/scripts/login.js`, `scripts/check-frontend-budgets.js`.

## Whole-pixel height above pixel art

- **Rule:** A block above pixel art keeps a whole-pixel height. The Home header rounds the version line up with `round(up, …, 1px)` in `--sb-home-version-line`.
- **Why:** A fractional offset above the hero draws its art pixels in blocks of uneven size.
- **Guard:** `tests/e2e/art/art-pixel-evenness.e2e.js` (`the day hero stays even with the version below the title`, scales 1.1 to 2; Chromium and WebKit, so the fallback of a browser without `round()` is not covered)

## A Home render does not wait for the server

- **Rule:** A render that runs on every pin, rename or pointer change does not await the server. Wait for a first answer only briefly, reuse the last answer, refresh in the background, and re-mount only when the offers that the cards show change (`createManagedStatus()`, `describeOffers`).
- **Why:** A slow or hung status route freezes Home on every action.
- **Guard:** `tests/e2e/home/managed-updates.e2e.js` (slow, hung and failing status), `tests/unit/home/sillybunny-home-managed-status.test.js`

## Small avatar boxes ask for the small thumbnail

- **Rule:** A picture in a small box (a Home card, a Recent Chats row) uses `getMobileThumbnailUrl()` at every viewport. A cache refresh that matches pictures by the `img[src^="/thumbnail?type=avatar&file=…"]` prefix (`refreshCharacterAvatarCache()`) must give each picture a new source on the same preset.
- **Why:** The desktop preset sends the full-size file to a 128 px box, and an Update or Restore then puts it back.
- **Guard:** partial: `tests/e2e/home/home-assistants.e2e.js`, `tests/e2e/home/managed-updates.e2e.js` (Home cards and Recent Chats rows only)

## Layer edge bias in layered art motion

- **Rule:** Change `LAYER_EDGE_BIAS_CSS_PX` (`public/scripts/sillybunny-home/pixel-art.js`) only with the layered cases of `tests/e2e/art/art-pixel-evenness.e2e.js` run in Chromium and in WebKit. No committed WebKit config lists that spec, so use a temporary config.
- **Why:** The working range is narrow, and a value that passes in Chromium can leave layer edges one device pixel off in WebKit.
- **Guard:** partial: `tests/e2e/art/art-pixel-evenness.e2e.js` (it can launch WebKit through a `webkit` project, but no committed config lists the spec, so CI runs it in Chromium only)

## The login art loads by dynamic import

- **Rule:** `public/scripts/login.js` loads `sillybunny-login-art.js` with a dynamic `import()` and a `catch`, never a static import. The art module catches its own failures too.
- **Why:** A static import puts the module and the Home modules it imports on the path of the login form, so a 404 or a throw in the first draw leaves the form dead.
- **Guard:** `tests/unit/server/login-page.test.js` (accounts list and password field work when the art throws or does not load)

## A window with art opens at its settled width

- **Rule:** Widen a window for its content (`writeDialogAside()`) in the task that opens it, never from a frame callback. A layout inside that follows the width a frame later listens for `DIALOG_ASIDE_EVENT`.
- **Why:** A write after the first frame paints the plain width first. A page that slides has a frozen width, so the art reads no gain and picks the banner.
- **Guard:** `tests/e2e/art/art-panels.e2e.js` and `tests/e2e/settings/settings-content-clamp.e2e.js` (`opens at the width it settles at`, through `tests/support/helpers/window-first-frame.js`)

## An image has a box before its file loads

- **Rule:** Give an image that code measures before its file loads an `aspect-ratio` style (`createGreetingImage()` in `public/scripts/sillybunny-home/greeting-art.js`). Width and height attributes are not enough.
- **Why:** WebKit takes no height from the attributes until the file loads, so a fit that reads the overflow of the chat at once leaves the picture out and never runs again.
- **Guard:** `tests/e2e/art/greeting-art.e2e.js` (`is fitted again when the tray opens, and keeps its size while the keyboard is up`, in WebKit)

## A fit that reads text follows the text

- **Rule:** A fit that sizes an element from the height of text runs again when that text changes size. Watch the text with a `ResizeObserver` (`greetingTextObserver` in `public/scripts/sillybunny-home/greeting-art.js`). Do not use the `loadingdone` event of `document.fonts`: WebKit never fires it.
- **Why:** A face that loads after the fit, such as the italic face, wraps the text onto another line, and the chat then overflows by that line.
- **Guard:** partial: `tests/unit/art/sillybunny-greeting-art.test.js` (`is fitted again when the text of the greeting changes height`), `tests/e2e/art/greeting-art.e2e.js` (`is shown whole as it was, with nothing held`, on a phone); another fit is not checked.
