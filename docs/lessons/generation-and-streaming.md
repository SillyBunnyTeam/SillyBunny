# Generation events, response length and streaming

**Read this when you change:** `public/script.js` (`generateRaw()`, `generateRawData()`, `TempResponseLength`, `Generate`), `public/scripts/generation-response-length-overrides.js`, `public/scripts/extensions/in-chat-agents/agent-runner.js`, `public/scripts/PromptManager.js`, `public/scripts/sillybunny-conversation/response-length.js`, `public/scripts/sillybunny-conversation/generation.js`, `public/scripts/util/stream-fadein.js`, `public/scripts/group-chats.js`.

## Listeners of `GENERATION_STARTED` and dry runs

- **Rule:** A `GENERATION_STARTED` listener returns at once when its third argument (`isDryRun`) is true. A dry run changes no generation state.
- **Why:** Prompt Manager starts dry runs from its own timers after `CHAT_LOADED`. A listener that refreshes the generation UI then reaches `showSwipeButtons()`, which adds `.fade` to every rendered message just after a redisplay.
- **Guard:** partial: `tests/in-chat-agents-generation-ui-wiring.test.js` (a dry-run start leaves the send-form state; a real start clears it; the in-chat-agents listener only), `tests/unit/generation-started-dry-run.test.js` (every file that listens is listed; four listeners are checked), `tests/chat-scroll-regressions.e2e.js` (no `.fade` after a dry run following a redisplay). Input History ignores the argument.

## A background request that changes the response length

- **Rule:** A call that sets a temporary response length (`amount_gen`, or `oai_settings.openai_max_tokens` for Chat Completion) takes an override with `TempResponseLength.save()` and removes its own override with `restore(override)` after it builds the request data or in `finally`. Do not hold one saved value.
- **Why:** With one saved value, two overlapping calls save the first call's temporary length as the preset. The next settings save stores it, and later requests use it.
- **Guard:** `tests/story-mode-temp-response-length.test.js` (raw and quiet calls that nest, interleave or start together, on each API, and the forced restore, Stop and mixed APIs), `tests/generation-response-length-overrides.test.js` (the override list)

## A raw request names its own length

- **Rule:** Send every Conversation request through `generateConversationRaw()`, which asks `getActiveApiResponseLength()` for the length. A scoped profile takes `getProfileResponseLength()`: its preset (`openai_max_tokens` or `genamt`), then the active connection.
- **Why:** `generateRawData()` lowers the length to the workers' caps only when response auto-adjust is on, so with it off AI Horde refuses an explicit length above them. A profile request with no length sends `max_tokens: undefined`, which overrides the preset.
- **Guard:** partial: `tests/sillybunny-conversation-response-length.test.js` (Horde lengths, other APIs, scoped profile), `tests/sillybunny-conversation-core-generation-regressions.test.js` (reply names no length), `tests/story-mode-request-controls.test.js` (raw Horde request, with the lengths that other callers pass).

## A settled block is reused only while it equals the whole-message format

- **Rule:** A stream reuses a formatted settled block only while the result equals `messageFormatting` of the whole text. A new step in `messageFormatting` that reads text outside one block must make `getStreamingBlockFormatSignature()` return `null`, and every input of that step goes into the signature.
- **Why:** Otherwise a stream tick shows markup that the final format of the same text lacks.
- **Guard:** partial: `tests/unit/streaming-block-format.test.js` covers each current step and a random comparison of every tick; a new step is not covered until it adds a case.

## The chunk that auto-continue reads

- **Rule:** `Generate()` returns `messageChunk` as only the text that the model added, also for a continuation. `shouldAutoContinue()` reads it, in a solo chat and in the group loop of `public/scripts/group-chats.js`. A chunk of 5 characters or fewer ends the loop.
- **Why:** A chunk that holds the earlier text too never looks empty, so auto-continue asks again until the user stops it.
- **Guard:** partial: `tests/story-mode-request-controls.test.js` (a continuation that adds nothing ends the loop, one that adds text asks again, for seven API and stream paths). The group loop has no test.

## Track active generation with one token, not isGenerating() or a counter

- **Rule:** Gate generation busy state with one active token cleared on `GENERATION_ENDED`, `GENERATION_STOPPED`, `GROUP_WRAPPER_FINISHED` and `params?.signal`'s `abort` event (plus `isGenerating()` fallback), ignoring dry runs and auxiliary starts instead of using a refcount.
- **Why:** `isGenerating()` is `false` during interceptors, aborted generations emit no end event, and nested starts emit only one end event.
- **Guard:** partial: `tests/unit/connection-profile-kept-notices.test.js` covers the notice helper only; other callers can still read `isGenerating()` or add counters.
