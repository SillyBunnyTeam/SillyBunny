---
description: An error says that my prompt exceeds the context size. How do I make it fit?
---

Each model can only read a limited number of tokens at once. This limit is its *context*. Eerything that SillyBunny sends has to fit inside this context window. That means your preset, your character, your persona, World Info, and the chat history. If the fixed parts alone don't fit, SillyBunny or your service can show an error or cut off older content automatically.

## Possible Causes

- **Mandatory prompts exceed the context size.** Your preset, character, and persona need more room than the context size that you set.
- **Pre-generation intercepts exceed the context size.** Your agents add too much text.
- The service refuses the request, because you set a context size that your model can't handle.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**.
2. Under **Generation Settings**, set **Context Size (tokens)** to your model's context. With **Text Completions**, look for **Context (tokens)** instead. If you're not sure of the value, your model's page should tell you.
3. If the error stays, try making your prompt smaller:
    - Turn off prompts that you don't need in **Backend ▸ Editor**.
    - Turn off agents in **Backend ▸ Agents**.
    - Shorten your character card.
    - Lower **Context %** in World Info's **Global Settings**.

> **Note:** Please note that a long chat doesn't cause this error by itself. When a chat outgrows the context, SillyBunny drops the oldest messages first, and your model forgets them. SillyBunny currently doesn't automatically summarise and manage context them unless an extension, such as Summarize, does this for you. Automatic context handling is planned in future updates.
