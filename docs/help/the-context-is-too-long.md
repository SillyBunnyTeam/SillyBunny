---
description: An error says that my prompt exceeds the context size. How do I make it fit?
---

Each model can only read a limited number of tokens at once. This limit is its *context*. Everything that SillyBunny sends has to fit inside it: your preset, your character, your persona, World Info, and the chat history. When the fixed parts alone do not fit, SillyBunny or your service shows an error.

## Possible Causes

- **Mandatory prompts exceed the context size.** Your preset, character, and persona need more room than the context size that you set.
- **Pre-generation intercepts exceed the context size.** Your agents add too much text.
- The service refuses the request, because you set a context size that your model cannot handle.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**.
2. Under **Generation Settings**, set **Context Size (tokens)** to the context of your model. With **Text Completions**, look for **Context (tokens)** instead. The page of your model tells you its context.
3. If the error stays, make your prompt smaller:
    - Turn off prompts that you do not need in **Backend ▸ Editor**.
    - Turn off agents in **Backend ▸ Agents**.
    - Shorten your character card.
    - Lower **Context %** in the **Global Settings** of World Info.

> **Note:** A long chat does not cause this error by itself. When a chat outgrows the context, SillyBunny drops the oldest messages first, and your model forgets them. SillyBunny does not summarise them unless an extension, such as Summarize, does this for you.
