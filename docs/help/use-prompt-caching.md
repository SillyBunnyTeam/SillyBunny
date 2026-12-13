---
description: Turn on prompt caching to lower the cost of long chats with Claude and other models
---

*Prompt caching* lets a provider reuse the start of your prompt, which lowers the cost of long chats. Only an admin can see the setting, and it only applies to **Chat Completions**.

## Before You Start

Make sure that the start of your prompt stays the same between messages. A random macro or a lorebook entry before the chat history will change it. The cache then does not help, and you will pay more instead of less.

## Steps

1. Open **Backend ▸ Presets**.
2. Under **Prompt Caching**, turn on **Enable Prompt Caching**.
3. If you would like a longer cache time, turn on **Extended Cache TTL**. The cache will then stay for one hour instead of five minutes.

SillyBunny saves the change immediately. It will apply from your next message.

> **Note:** A provider charges more to write a cache than to read a prompt. Caching only saves you money when you send many messages before the cache expires.

## Troubleshooting

- Caching works with Claude models directly, and through OpenRouter, NanoGPT, and Electron Hub. It also works with Gemini models through OpenRouter.
- OpenAI models cache prompts on their own. They do not require this setting.
- If a row is dimmed, an environment variable of the server sets its value.
