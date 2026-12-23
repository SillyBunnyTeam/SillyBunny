# Provider connections and requests

**Read this when you change:** `public/script.js` (`cancelStatusCheck`, `startStatusLoading`, `stopStatusLoading`, `changeMainAPI`), `public/scripts/openai.js`, `public/scripts/textgen-settings.js`, `public/scripts/sillybunny-koboldcpp-models.js`, `public/scripts/sillybunny-connection-state.js`, `public/scripts/sillybunny-server-keys.js`, `public/scripts/sillybunny-request-errors.js`, `public/scripts/extensions/connection-manager/index.js`, `public/scripts/extensions/connection-manager/profile-server-credentials.js`, `public/scripts/extensions/connection-manager/profile-status-checks.js`, `src/util.js` (`forwardFetchResponse`), `src/endpoints/backends/**`, `src/server-main.js`, `src/outbound-keep-alive.js`, `src/request-proxy.js`, `src/private-request-filter.js`.

## Cancelling a status check ends the loading state

- **Rule:** `cancelStatusCheck()` aborts the check and sets `no_connection`, but it keeps the loading state. Code that calls it and starts no new check must end the state with `resultCheckStatus()` or `stopStatusLoading()`.
- **Why:** The Cancel button stays visible and every `.api_button` stays disabled, so the user cannot connect again.
- **Guard:** partial: `tests/unit/connections/openai-status-reconnect.test.js` (the Cancel click and a switch of `#main_api` end the loading state), `tests/e2e/home/home-offline-link.e2e.js` (Cancel on a pending check; a switch of the API during a held check), `tests/unit/connections/sillybunny-koboldcpp-models.test.js` (a model switch that ends on abort, in both modes); a new caller of `cancelStatusCheck()` is not found.

## Offline at boot is not offline

- **Rule:** A surface that reacts to "offline" reads `data-sb-connection` on `<html>` (`connecting`, `offline`, `online`) in CSS, not `online_status`. Every code path that starts a check ends the pending state, or leaves it to the check that replaces it.
- **Why:** `online_status` is `no_connection` from boot until the first check ends, so a panel shows "offline" too early, and a pending state that nothing ends hides the button for good.
- **Guard:** partial: `tests/unit/connections/sillybunny-connection-state.test.js` (state rule; no listener), `tests/e2e/home/home-offline-link.e2e.js` (held, failed and superseded checks) and `tests/unit/connections/textgen-status-check.test.js` (a canceled check). A superseded Kobold or Novel check clears the pending state early; no test covers it.

## Server state and the URL that reported it

- **Rule:** Record the URL with every piece of state that you read from a server (model list, loaded model, context size). Ignore the state when the URL changes, and load it again for the new URL.
- **Why:** After a URL change SillyBunny sends requests, and keys token counts, with what the old server reported.
- **Guard:** partial: `tests/unit/connections/sillybunny-koboldcpp-models.test.js` (`getKoboldCppChatState()` is null for another URL); no other provider is covered.

## Provider 401 is sent to the browser as 400

- **Rule:** A route that sends a provider's error status to the browser takes it from `getRelayedStatus()` in `src/util.js`, which maps 401 to 400 and sets `X-Upstream-Status: 401`. The browser reads the original status through `getFailureStatus()`.
- **Why:** A 401 resets the browser's Basic authentication. Without the header the toast cannot point the user at the API key.
- **Guard:** `tests/unit/connections/provider-status-relay-sites.test.js` (a computed status in `src/endpoints/` outside `getRelayedStatus()` fails), `tests/unit/server/util.test.js`, and the provider contract tests (`provider-contract-chat-completions`, `-text-completions`, `-anthropic`, `lower-risk-speech-contract`, `image-model-discovery`) assert 400 and the header for a 401, and the status kept for 403, 429 and 500. `tests/e2e/connections/request-errors.e2e.js` covers the toast.

## New failed-response sites show the provider message

- **Rule:** A client call site that shows a failed provider request passes its response to `showRequestError()` (`public/scripts/sillybunny-request-errors.js`). It does not show the HTTP reason phrase. The message goes into the DOM as text.
- **Why:** The bare reason phrase ("Bad Request") hides a bad key, a missing model and an outage behind one text.
- **Guard:** partial: `tests/unit/connections/sillybunny-request-errors.test.js` (message matrix, hints, text not markup), `tests/unit/connections/sillybunny-request-error-sites.test.js` (the Kobold, NovelAI, Horde and custom-request sites) and `tests/e2e/connections/request-errors.e2e.js` (Chat Completion and Text Completion). A new site is not found.

## Upstream conditions on reasoning effort

- **Rule:** When a merge brings an upstream condition on a reasoning effort, translate it. SillyTavern sends Min as `'none'`. SillyBunny sends Min as `'minimal'` and None as `'none'`. For example, `isToolCallingSupported()` in `public/scripts/tool-calling.js` opens tools on GPT-6 Sol and Luna for None, where upstream checks Min.
- **Why:** The same condition then selects another effort and changes which requests send tools or thinking.
- **Guard:** partial: `tests/unit/chat/reasoning-effort-none.test.js` covers the GPT-6 models only; a new upstream condition is not found.

## SillyBunny-only model-id checks

- **Rule:** When you rename a default model, update the SillyBunny-only id checks. `isThinkingModel` in `sendDeepSeekRequest()` (`src/endpoints/backends/chat-completions.js`) sends `reasoning_effort`, drops `logprobs` and keeps tool-call `reasoning_content` only for ids that match its pattern. Upstream has no such pattern.
- **Why:** An id that the pattern misses gets none of that, and the request breaks.
- **Guard:** partial: `tests/unit/connections/deepseek-reasoning-effort.test.js` (thinking models get `reasoning_effort`, others do not; the picker defaults must be thinking models); a rename of the default fails that test only until the test is edited.

## Outbound keep-alive reads the merged setting

- **Rule:** Build the global HTTP and HTTPS agents from `cliArgs.enableKeepAlive` (`src/server-main.js`), which merges the command line and config.yaml. Do not parse `process.argv` for the option. Give a pooled socket an idle timeout below 5 s (`src/outbound-keep-alive.js`).
- **Why:** A parse of `process.argv` misses `--enableKeepAlive false`, `--enable-keep-alive=false` and the config key. A chat completion that reuses a socket the peer just closed fails with `ECONNRESET` and is not retried.
- **Guard:** `tests/unit/server/outbound-keep-alive.test.js` (agent options: on only when asked, idle timeout under 5 s, a free socket closes), `tests/unit/server/server-main-outbound-keep-alive.test.js` (`server-main.js` passes `cliArgs.enableKeepAlive` to the global agents, the private request filter and the request proxy)

## ProxyAgent and agent-base pooling traps

- **Rule:** Never pass an idle `timeout` into `ProxyAgent` constructor options; call `configureProxyAgentKeepAlive()` on `ProxyAgent` (leaving the outer router uncapped) and `attachAgentBaseQueueDrain()` (`src/outbound-keep-alive.js`) on other capped `agent-base` agents.
- **Why:** `HttpsProxyAgent` drops constructor `timeout`, `SocksProxyAgent` kills active requests with it, cold `ProxyAgent` cache overwrites destroy active sockets, and `agent-base` deadlocks queued requests after delegating or connect failures.
- **Guard:** partial: `tests/unit/server/outbound-keep-alive.test.js` (HTTP, HTTPS CONNECT, SOCKS5, cold bursts, connect-error drain and `PrivateRequestAgent` integration); a new `ProxyAgent` or capped `agent-base` subclass is not checked.

## A Chat Completion source sets the context maximum

- **Rule:** Give every Chat Completion source a branch in `onModelChange()` or `applyConfigurableContextLimit()` (`public/scripts/openai.js`) that sets the maximum of `#openai_max_context`. A source with a fetched model list sets it after the list loads.
- **Why:** A source without a branch keeps the maximum of the previous source, or the 32767 of `public/index.html`, and the counter follows it.
- **Guard:** partial: `tests/unit/connections/openai-static-models.test.js` (Gemini Interactions after MiniMax); no test lists every source.

## A parameter-removing rule is scoped to its sources and yields to Send

- **Rule:** Scope SillyBunny's own exclusions to the affected sources or model families, including proxies that forward unsupported fields, and run them before `applySamplingParameterPolicy()` or read its decisions. Send the user's Additional Parameters unchanged: the server applies them last.
- **Why:** An exclusion that runs after the policy undoes Send, and editing a user list overrides the user's choice.
- **Guard:** partial: `tests/unit/connections/chat-completion-sampling-exclusions.test.js` (Claude penalties, 4.5 samplers, Send and Omit, user lists unchanged), `tests/unit/connections/provider-contract-chat-completions.test.js` (Custom and KoboldCpp exclusions). Send cannot change the server's base rules (GPT-6 dispatch guard, Kimi K3, LinkAPI Grok, native Claude and Gemini no-sampling).

## A request takes its server URL and its key together

- **Rule:** Read the server URL and the key ID of a request in one synchronous step. Code that sets the URL, the key and the request headers one by one holds the status checks until all are set (`holdStatusChecks()`, which also cancels the running check). A profile rollback restores them together.
- **Why:** An await, a status check or a partial rollback between them sends one server's credentials to another server.
- **Guard:** partial: `tests/e2e/connections/connection-profile-key-pairs.e2e.js` (switches, rollbacks, a switch during a held logit bias request); other request builders, and a generation that starts during a switch, are not checked.

## A request without a key ID gets the active key

- **Rule:** The servers of one source share one stored key. A request to a connection profile's server takes its URL, key ID and headers from `getRequestConnection()`, also when the profile records none. A switch to a server without a key makes the empty key active (`dropKey()`) and drops the headers that the profile does not record.
- **Why:** The new server gets the key or the token of the server used before.
- **Guard:** partial: `tests/e2e/connections/connection-profile-key-pairs.e2e.js`, `tests/unit/connections/connection-profile-server-credentials.test.js`; a new request builder is not found.

## The active key follows the server address

- **Rule:** Code that sets the server URL of a source triggers `input` on its field. Code that sets the URL and its key together calls `confirmServerKey()` afterwards. A function that builds a request for the live connection awaits `prepareConnection()` before it reads the URL.
- **Why:** The active key belongs to the server that the connection had before, until SillyBunny makes the key of the new server active, or none.
- **Guard:** partial: `tests/e2e/connections/server-change-keys.e2e.js`, `tests/unit/connections/sillybunny-server-keys.test.js`; new code that sets a URL or builds a request is not found.
