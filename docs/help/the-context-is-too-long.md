---
description: The prompt does not fit in the context of the model, and you see an error about the context size
---

Each model can read a limited number of tokens. This limit is its context. When your prompt is larger, SillyBunny or the service shows an error.

## Possible Causes

- **Mandatory prompts exceed the context size.** Your preset, character and persona are too large for the context size that you set.
- **Pre-generation intercepts exceed the context size.** Your agents add too much text.
- The service refuses the request, because the context size that you set is larger than the model permits.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**.
2. Under **Generation Settings**, set **Context Size (tokens)** to the context of your model. With **Text Completions**, the name is **Context (tokens)**.
3. If the error stays, make the prompt smaller:
    - Turn off prompts that you do not need in **Backend ▸ Editor**.
    - Turn off agents in **Backend ▸ Agents**.
    - Make the character card shorter.
    - Decrease **Context %** in the **Global Settings** of World Info.

> **Note:** When a chat is long, SillyBunny drops the oldest messages first. It does not make a summary of them unless an extension does this.
