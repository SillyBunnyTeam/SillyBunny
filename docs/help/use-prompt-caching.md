---
description: Turn on prompt caching to reduce the cost of long chats with Claude and other models
---

Prompt caching lets a provider reuse the start of your prompt. This reduces the cost of long chats. Only an admin sees the setting, and it applies only to **Chat Completions**.

## Before You Start

Make sure that the start of your prompt does not change between messages. A random macro or a lorebook entry before the chat history changes it. Then the cache does not help, and you pay more.

## Steps

1. Open **Backend ▸ Presets**.
2. Under **Prompt Caching**, turn on **Enable Prompt Caching**.
3. If you want a longer cache time, turn on **Extended Cache TTL**. The cache then stays for one hour, not five minutes.

SillyBunny saves the change immediately. It applies to your next message.

> **Note:** A provider charges more to write a cache than to read a prompt. Caching saves money only when you send many messages before the cache expires.

## If It Does Not Work

- Caching works with Claude models direct, through OpenRouter, NanoGPT and Electron Hub. It also works with Gemini models through OpenRouter.
- OpenAI models cache prompts by themselves. They do not need this setting.
- If a row is dimmed, an environment variable of the server sets its value.
