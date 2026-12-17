# Prompt assembly, macros and prompt caching

**Read this when you change:** `public/script.js`, `public/scripts/openai.js`, `public/scripts/PromptManager.js`, `public/scripts/world-info.js`, `public/scripts/tokenizers.js`, `src/endpoints/tokenizers.js`, `src/prompt-caching.js`, `src/prompt-converters.js`, `src/endpoints/backends/chat-completions.js`, `tests/support/fixtures/golden-prompts/`, `public/scripts/macros/**`, `public/scripts/slash-commands/**`, `public/scripts/slash-commands.js`.

## Prompt sections that change without an error

- **Rule:** A change in the prompt-building files can reorder, duplicate or drop a prompt section. When the request body should change, run `SILLYBUNNY_TEST_SERVERS=1 UPDATE_GOLDEN_PROMPTS=1 npm run test:e2e -- golden-prompts.e2e.js` in `tests/` with no base-URL variable set. Read `git diff tests/support/fixtures/golden-prompts/`, then run `npm run test:unit -- golden-prompts.test.js`.
- **Why:** The change raises no error. The fixture diff is what shows which section moved.
- **Guard:** `tests/e2e/chat/golden-prompts.e2e.js` (each scenario compares its request body with its fixture through `assertGoldenPrompt()`), `tests/unit/chat/golden-prompts.test.js` (no write unless asked, a readable diff on mismatch; section order in the fixtures)

## Cache markers go on every request

- **Rule:** Add cache markers to every request type. `cacheScope: 'none'` is the only opt-out (`isCachingDisabled`). `cacheScope` otherwise serves only the local single-slot caches.
- **Why:** A provider cache needs a breakpoint to read an entry. A rule that marks main turns only removes every marker from quiet requests, Conversation mode replies, summaries and agents.
- **Guard:** `tests/unit/connections/prompt-caching.test.js` (native Claude, OpenRouter Claude, NanoGPT and Electron Hub get the same markers on quiet, auxiliary and `conversation-mode` requests as on a main turn; none for `cacheScope: 'none'`; the Gemini marker on a quiet request)

## Cache marker budget

- **Rule:** Code that adds cache markers to a Claude request counts the markers that the request already has (`countCacheControlMarkers`) and stops at `MAX_ANTHROPIC_CACHE_BREAKPOINTS` (4). It places no `5m` marker before a `1h` marker, and it removes no existing marker.
- **Why:** Anthropic rejects a fifth breakpoint and a 5-minute entry before a 1-hour entry.
- **Guard:** partial: `tests/unit/connections/prompt-caching.test.js` (seeded property test, with existing markers: native Claude, and OpenRouter Claude through `applyOpenAiStyleClaudeCaching`, which NanoGPT and Electron Hub also call; cap of four, TTL order; an existing tool marker counts); an existing marker stays, unchanged

## Provider cache keys

- **Rule:** Build a provider routing key (`session_id`, `prompt_cache_key`, `x-grok-conv-id`) with `deriveSessionCacheKey()` from the namespace, the user handle and `chat_id`. Send it only when the request has `chat_id`, the scope is not `none`, and no reverse proxy is set (OpenRouter's `session_id` ignores the proxy).
- **Why:** The plain chat ID would send the chat name to the provider. Without the user handle, two users with one chat ID share a key.
- **Guard:** partial: `tests/unit/connections/prompt-caching.test.js` (xAI, Mistral, Azure: stable per chat and user, no chat ID sent, absent without `chat_id`, behind a proxy, for `none`; OpenRouter, OpenAI, Responses); OpenRouter sends its `session_id` behind a proxy

## Catalogue refresh must not stall generation

- **Rule:** `src/prompt-caching.js` serves the stale OpenRouter model catalogue when its time to live ends and refreshes it in the background. Never await a catalogue fetch on the `/generate` path.
- **Why:** An awaited fetch adds the catalogue's latency, or its outage, to every first token.
- **Guard:** partial: `tests/unit/connections/prompt-caching.test.js` (a stale copy keeps serving during an outage); no test asserts that a generate request does not wait at expiry.

## Trims in the macro engine

- **Rule:** A step that trims text after macros resolve (an `{{if}}` branch, scoped content, a variable shorthand value, `{{trim}}`) runs while the markers from `markWhitespaceMacroResult()` are still in the text. It calls `stripWhitespaceMarkers()` after the trim. `MacroEngine.evaluate()` removes the markers before it returns, except with `keepWhitespaceMarkers: true`. Only the `core:` post-processors see them.
- **Why:** A trim of resolved text removes the whitespace that `{{newline}}`, `{{space}}` or `{{noop}}` asked for.
- **Guard:** `tests/unit/chat/sillybunny-macro-whitespace.test.js` (real engine: `{{if}}` and `{{else}}` branches, scoped content, shorthand values, `{{trim}}`, `{{noop}}`; other post-processors see no markers), `tests/e2e/chat/sillybunny-macro-whitespace.e2e.js` (the same cases through the real page engine)

## Parser errors carry the script text

- **Rule:** Build every `SlashCommandParserError` with the message, the whole script text and the index: `new SlashCommandParserError(message, this.text, index)`.
- **Why:** The error handler of `executeSlashCommandsWithOptions()` reads `.line`, `.column` and `.hint` from the error. Without the text it throws a `TypeError`, and the user sees no parser error.
- **Guard:** `tests/unit/chat/slash-command-parser-errors.test.js` (every construction in the page passes the text, read from the syntax tree), `tests/e2e/chat/stscript-parser-errors.e2e.js` (error type, message and index of the fixed cases; the error toast title is `SlashCommandParserError`; `.hint` reads the text)

## Estimated token counts never enter the stored cache

- **Rule:** A fallback or error reply in `src/endpoints/tokenizers.js` marks its count with `estimated`. A client path in `public/scripts/tokenizers.js` checks `parseServerTokenCount()` and that flag before `setCachedTokenCount()`, or stores through `storeTokenCount()`. An estimate stays only in the in-memory memo, never in IndexedDB.
- **Why:** A guess saved as exact serves the wrong count after the tokenizer recovers. Without the memo, an unavailable tokenizer gets a request for each text on every count.
- **Guard:** partial: `tests/unit/connections/tokenizer-estimated-cache.test.js`, `tests/unit/connections/tokenizers-lazy-loading-and-count-batch.test.js` (existing routes and client paths; not new routes or call sites, live `/remote/*` routes, or `saveTokenCache()`)
