---
description: Cache your chat's context to make long chats cheaper and faster with supported models
---

*Context caching* lets your model service remember your prompt's unchanged start between messages. Frontends (including SillyBunny) usually send your whole context with every request, and the majority of the context can end up the same as the last request. Without a cache, your model is forced to read all of it again, and you pay for the model reading the entire stack. With a cache, your service only processes the new part at full price, which can make long chats considerably cheaper and faster! SillyBunny calls this feature **Prompt Caching**, and you may also see it under that name elsewhere.

## Before You Start

Keep in mind that different services handle caching in different ways:

| Service | How caching works |
|---|---|
| Claude models | They only cache where a request asks them to. **Enable Prompt Caching** adds those requests for you. |
| OpenAI and Gemini models | They typically cache on their own. You don't need to turn anything on. |
| Local backends, such as KoboldCpp and llama.cpp | They typically keep your context in memory on their own. Their caching depends on the backend's own settings, not on SillyBunny. |

Be mindful that a cache only helps while your prompt's start stays exactly the same from one message to the next. A single changed word near the top makes your service read everything after it again. Even worse, you then pay extra to write a new cache that you never get to use. Before you turn caching on, we suggest checking your setup for anything that changes your prompt's start:

- A random macro in your preset or your character card
- A lorebook entry that lands before the chat history
- An agent that changes your prompt before each reply
- An edit to an older message, or a switch to a different preset or character
- A full context. When your chat outgrows your context size, SillyBunny drops the oldest messages, which shifts everything after them.

Please note that only an admin account can see these settings, and that online services typically only apply these to **Chat Completions** endpoints.

## Steps

1. Open **Backend ▸ Presets**.
2. Under **Prompt Caching**, turn on **Enable Prompt Caching**.
3. If you'd like to choose where Claude's cache ends, set **Caching at Depth**. A depth of 0 caches up to your newest message, and should suit most chats. A higher depth ends the cache earlier in your chat, which can help if your newest messages often change.
4. If you'd like a longer cache lifetime, turn on **Extended Cache TTL**. Claude then keeps your cache for one hour instead of five minutes. This can be useful if you take your time between messages, but keep in mind that the longer cache costs more to write.

SillyBunny saves each change immediately, and it applies from your next message. You don't need to restart anything.

> **Note:** A service charges more to write a cache than to read a normal prompt, and much less to read from a cache afterwards. Caching will only save you money if you send several messages before your cache expires. Prices also change over time, so please check your service's own pricing page.

If you'd like to confirm that your cache works, check your service's usage page after a few messages. Most services list cached tokens separately from normal ones.

## Troubleshooting

- **Enable Prompt Caching** works with Claude models directly, and through OpenRouter, NanoGPT, and Electron Hub. It also works with Gemini models through OpenRouter.
- Please note that Claude models through the **Custom (OpenAI-compatible)** Source don't get a cache from this setting.
- If your costs go up after you turn caching on, something likely changes your prompt's start with every message. Go through the list under **Before You Start** again.
- If your cache expires between messages, you likely pause for longer than its lifetime. Try **Extended Cache TTL**.
- If you can't change a row, a server environment variable sets its value.
