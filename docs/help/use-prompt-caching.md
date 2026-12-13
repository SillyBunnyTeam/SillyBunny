---
description: Turn on prompt caching to lower the cost of long chats with Claude and other models
---

*Prompt caching* lets a provider remember the start of your prompt between messages. The provider then charges much less for the part that it remembers, which lowers the cost of long chats considerably. Only an admin can see the setting, and it only applies to **Chat Completions**.

## Before You Start

Caching only works when the start of your prompt stays the same from one message to the next. A random macro, or a lorebook entry that lands before the chat history, changes the prompt. The provider then cannot reuse anything, and you pay the higher price for writing a cache without the saving. Check your preset before you turn this on.

## Steps

1. Open **Backend ▸ Presets**.
2. Under **Prompt Caching**, turn on **Enable Prompt Caching**.
3. If you would like a longer cache time, turn on **Extended Cache TTL**. The provider then keeps the cache for one hour instead of five minutes. This helps if you pause between messages, but it costs more to write.

SillyBunny saves the change immediately, and it applies from your next message.

> **Note:** A provider charges more to write a cache than to read a normal prompt. Caching only saves you money when you send several messages before the cache expires.

## Troubleshooting

- Caching works with Claude models directly, and through OpenRouter, NanoGPT, and Electron Hub. It also works with Gemini models through OpenRouter.
- OpenAI models cache prompts on their own. They do not require this setting.
- If you cannot change a row, an environment variable of the server sets its value.
