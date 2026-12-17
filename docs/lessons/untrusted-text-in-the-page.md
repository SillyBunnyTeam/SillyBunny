# Untrusted text in the page

**Read this when you change:** `public/scripts/**`, `public/script.js`, `public/scripts/utils.js`, `public/scripts/sillybunny-fonts.js`, `public/scripts/sillybunny-conversation/safe-url.js`.

## Untrusted text goes into the DOM as text

- **Rule:** Text from a model, a card, a provider, a Horde worker or an imported chat is untrusted. Set it with `textContent` or `createElement({ text })`, never with `innerHTML` or a string that jQuery parses.
- **Why:** A greeting such as `<img src=x onerror=…>` becomes an element and runs.
- **Guard:** `tests/unit/chat/chat-sidebar-preview-escape.test.js`, `tests/unit/connections/select2-model-templates.test.js`

## A model field in an HTML template is escaped

- **Rule:** A select2 template that builds an HTML string passes every interpolated field through `escapeHtml()` from `public/scripts/utils.js`, numbers too. Do not use `DOMPurify.sanitize()` for this: it keeps allowed markup and leaves `"` in an attribute. Reduce a Horde field with `plainText()` first, and link only an `http(s)` address.
- **Why:** A model ID or description breaks out of its attribute or loads an image.
- **Guard:** `tests/unit/connections/select2-model-templates.test.js`

## A toast or popup built from a template escapes each field

- **Rule:** A string that goes to `toastr` with `escapeHtml: false`, or to `callGenericPopup()` as HTML, passes every interpolated field through `escapeHtml()`: an STscript error message, line, column and hint hold script text. Search for each such call, not for one site.
- **Why:** toastr and the popup parse the string, so `<img onerror=…>` in a script line becomes an element.
- **Guard:** `tests/unit/server/security-client-hardening.test.js` (the parser, execution and chat-input sites)

## User text in a font stylesheet

- **Rule:** Pass every font family name that reaches CSS through `cssString()` in `public/scripts/sillybunny-fonts.js`, and build `--mainFontFamily` with `buildFontStack()`. `normalizeFonts()` drops a saved entry whose file is not `/user/files/sb-font-<12 hex>.<ext>`, so a hand-edited settings file cannot reach a stylesheet or a delete request.
- **Why:** A family name with a quote or a brace closes the string or the rule and injects CSS.
- **Guard:** partial: `tests/unit/settings/sillybunny-fonts.test.js` (`a hostile family cannot end its string…`, `anything that is not a list of well-formed entries is dropped`) covers this module only.

## Attachment URLs

- **Rule:** Pass an attachment or image URL from a chat record through `toSafeAttachmentUrl()` before it reaches `href` or `src`. Keep `safe-url.js` free of imports.
- **Why:** A record can hold `javascript:`, `vbscript:` or `data:` links. An import there breaks prompt tests that mock `constants.js`.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-details-logic.test.js` (the function and its callers in the details logic), `tests/unit/conversation/sillybunny-conversation-url-sinks.test.js` (every `src` and `href` of the mode is gated or listed), `tests/unit/conversation/sillybunny-conversation-focus-and-popovers.test.js` (the attachments and the picture in the timeline).

## Interpolated names in callGenericPopup strings

- **Rule:** Escape any user- or theme-supplied name with `escapeHtml()` from `public/scripts/utils.js` before interpolating it into a string passed to `callGenericPopup()`, because the popup renders string input as HTML.
- **Why:** An unescaped name with angle brackets or quotes injects markup into the confirmation dialog.
- **Guard:** partial: `tests/unit/settings/theme-custom-css-import.test.js` (covers the theme switch confirmation only; other callers are untested)
