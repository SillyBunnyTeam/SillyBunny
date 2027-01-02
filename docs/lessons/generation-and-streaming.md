# Generation events, response length and streaming

**Read this when you change:** `public/scripts/chat-render-lifecycle/scroll-state.js`, `public/script.js` (`generateRaw()`, `generateRawData()`, `TempResponseLength`, `Generate`, `swipe()`, `sendTextareaMessage()`, `reloadCurrentChatUnsafe()`), `public/scripts/chat-reload-guard.js`, `public/scripts/generation-response-length-overrides.js`, `public/scripts/extensions/in-chat-agents/agent-runner.js`, `public/scripts/PromptManager.js`, `public/scripts/sillybunny-conversation/response-length.js`, `public/scripts/sillybunny-conversation/generation.js`, `public/scripts/util/stream-fadein.js`, `public/scripts/group-chats.js`.

## Listeners of `GENERATION_STARTED` and dry runs

- **Rule:** A `GENERATION_STARTED` listener returns at once when its third argument (`isDryRun`) is true. A dry run changes no generation state.
- **Why:** Prompt Manager starts dry runs from its own timers after `CHAT_LOADED`. A listener that refreshes the generation UI then reaches `showSwipeButtons()`, which adds `.fade` to every rendered message just after a redisplay.
- **Guard:** partial: `tests/unit/extensions/in-chat-agents-generation-ui.test.js` (a dry-run start leaves the send-form state; a real start clears it; the in-chat-agents listener only), `tests/unit/chat/generation-started-dry-run.test.js` (every file that listens is listed; four listeners are checked), `tests/e2e/chat/chat-scroll-regressions.e2e.js` (no `.fade` after a dry run following a redisplay). Input History ignores the argument.

## A background request that changes the response length

- **Rule:** A call that sets a temporary response length (`amount_gen`, or `oai_settings.openai_max_tokens` for Chat Completion) takes an override with `TempResponseLength.save()` and removes its own override with `restore(override)` after it builds the request data or in `finally`. Do not hold one saved value.
- **Why:** With one saved value, two overlapping calls save the first call's temporary length as the preset. The next settings save stores it, and later requests use it.
- **Guard:** `tests/unit/chat/story-mode-temp-response-length.test.js` (raw and quiet calls that nest, interleave or start together, on each API, and the forced restore, Stop and mixed APIs), `tests/unit/chat/generation-response-length-overrides.test.js` (the override list)

## A raw request names its own length

- **Rule:** Send every Conversation request through `generateConversationRaw()`, which asks `getActiveApiResponseLength()` for the length. A scoped profile takes `getProfileResponseLength()` instead. A request that wants all it can get names `responseLengthCeiling`, which the preset lowers.
- **Why:** With response auto-adjust off, AI Horde refuses an explicit length above the workers' caps. A profile request with no length sends `max_tokens: undefined`, which overrides the preset.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-response-length.test.js` (Horde lengths, other APIs, scoped profile), `tests/unit/conversation/sillybunny-conversation-core-generation-regressions.test.js` (reply names no length), `tests/unit/chat/story-mode-request-controls.test.js` (raw Horde request, with the lengths that other callers pass).

## A settled block is reused only while it equals the whole-message format

- **Rule:** A stream reuses a formatted settled block only while the result equals `messageFormatting` of the whole text. A new step in `messageFormatting` that reads text outside one block must make `getStreamingBlockFormatSignature()` return `null`, and every input of that step goes into the signature.
- **Why:** Otherwise a stream tick shows markup that the final format of the same text lacks.
- **Guard:** partial: `tests/unit/chat/streaming-block-format.test.js` covers each current step and a random comparison of every tick; a new step is not covered until it adds a case.

## The chunk that auto-continue reads

- **Rule:** `Generate()` returns `messageChunk` as only the text that the model added, also for a continuation. `shouldAutoContinue()` reads it, in a solo chat and in the group loop of `public/scripts/group-chats.js`. A chunk of 5 characters or fewer ends the loop.
- **Why:** A chunk that holds the earlier text too never looks empty, so auto-continue asks again until the user stops it.
- **Guard:** partial: `tests/unit/chat/story-mode-request-controls.test.js` (a continuation that adds nothing ends the loop, one that adds text asks again, for seven API and stream paths). The group loop has no test.

## Track active generation with one token, not isGenerating() or a counter

- **Rule:** Gate generation busy state with one active token cleared on `GENERATION_ENDED`, `GENERATION_STOPPED`, `GROUP_WRAPPER_FINISHED` and `params?.signal`'s `abort` event (plus `isGenerating()` fallback), ignoring dry runs and auxiliary starts instead of using a refcount.
- **Why:** `isGenerating()` is `false` during interceptors, aborted generations emit no end event, and nested starts emit only one end event.
- **Guard:** partial: `tests/unit/connections/connection-profile-kept-notices.test.js` and `tests/unit/dialogs/sillybunny-running-work-sources.test.js` cover their own helper; other callers can still read `isGenerating()` or `body[data-generating]`, which an agent clears.

## A run waits for commands and listeners

- **Rule:** `Generate()` waits for a typed command and for each listener of its events. Code that they can reach stops the run only while `writesReply` is true, as the chat reload does (`resolveReloadDuringReply()`), and never waits for the end of a run that waits. Stop ends every run.
- **Why:** The two wait for each other until a timeout, and the reply or the step of the command is dropped.
- **Guard:** partial: `tests/e2e/chat/quick-reply-reload.e2e.js`, `tests/e2e/chat/typed-reload-commands.e2e.js` (e2e), `tests/unit/chat/reload-current-chat-data-preservation.test.js` (the reload and Stop). A new wait has no test.

## `CHAT_CHANGED` while a reply goes on

- **Rule:** A `CHAT_CHANGED` listener that ends work for a reply, or clears what is set for its prompt, returns at once when `isReplyKeptByReload()` is true.
- **Why:** A reload that a Quick Reply asks for announces the same chat with the same message objects. A listener that ends its work there ends the reply, or changes its prompt.
- **Guard:** partial: `tests/unit/extensions/in-chat-agents-runner.test.js`, `tests/e2e/chat/quick-reply-reload.e2e.js` (the in-chat agents; e2e). A new listener has no test.

## Send shows before the run has ended

- **Rule:** A complete reply shows Send again, but the promise of `Generate()` or `swipe()` settles later, after the listeners and the chat save. A guard on Send that waits for such a promise, a mutex around it or `swipeState` lets a press in between go out or holds it (`createHeldSend()`).
- **Why:** On a slow connection the save of a long chat takes seconds, and Send shows but does nothing.
- **Guard:** partial: `tests/e2e/chat/send-after-reply.e2e.js` (a swipe, a normal reply, a group round); a new guard has no test.

## A scroll flag that two files write

- **Rule:** The scroll guard in `public/scripts/chat-render-lifecycle/scroll-state.js` owns every chat scroll flag, upstream's `scrollLock` among them. Other code calls its methods and never reads or writes a flag.
- **Why:** Two files that wrote the same flag changed each other's timing, and no search showed every writer.
- **Guard:** partial: `tests/unit/chat/chat-render-lifecycle-scroll-guard-behaviour.test.js` covers the guard through its methods with a fake clock. No test prevents another file from adding a second scroll flag.

## Listeners that share scroll flags

- **Rule:** `attach()` of the scroll guard binds the chat and shell listeners in one fixed order, and `onChatScroll()` runs first in the scroll handler. Add a listener there, not in `script.js`, and extend the order test.
- **Why:** The handlers read and write the same flags, so a changed order changes what a scroll event does.
- **Guard:** `tests/unit/chat/chat-render-lifecycle-wheel-routing.test.js` (the order and options of every listener, with the rollout on and off), `tests/unit/chat/chat-render-lifecycle-scroll-guard-behaviour.test.js` (`onChatScroll()` first)
