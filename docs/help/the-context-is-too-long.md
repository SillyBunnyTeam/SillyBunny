---
description: An error says that my prompt exceeds the context size. How do I make it fit?
---

Each model can only read a limited number of tokens. This limit is its *context*. When your prompt is larger than that, SillyBunny or your service will show an error.

## Possible Causes

- **Mandatory prompts exceed the context size.** Your preset, character, and persona are too large for the context size that you set.
- **Pre-generation intercepts exceed the context size.** Your agents add too much text.
- The service refuses the request, because the context size that you set is larger than your model allows.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**.
2. Under **Generation Settings**, set **Context Size (tokens)** to the context of your model. With **Text Completions**, the name is **Context (tokens)**.
3. If the error stays, make your prompt smaller:
    - Turn off prompts that you do not need in **Backend ▸ Editor**.
    - Turn off agents in **Backend ▸ Agents**.
    - Make your character card shorter.
    - Lower **Context %** in the **Global Settings** of World Info.

> **Note:** When a chat gets long, SillyBunny drops the oldest messages first. It will not summarise them unless an extension does this for you.
