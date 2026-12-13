---
description: Change token counting, stopping strings, text cleanup and how reasoning shows
---

The **Formatting** tab controls how SillyBunny counts tokens, where a reply stops, and how it cleans the text of a reply.

## Steps

1. Open **Backend ▸ Formatting**.
2. Change a setting. The table below shows the groups.

| Group | What it holds |
|---|---|
| **Tokenizer & Padding** | How SillyBunny counts tokens. This group does not show with **Chat Completions**. |
| **Stopping Strings** | Text that stops a reply, such as **Custom Stopping Strings** |
| **Reply Prefix** | **Start Reply With**, the text that each reply starts with |
| **Text Cleanup** | **Collapse Consecutive Newlines**, **Trim Incomplete Sentences** |
| **Reasoning** | How SillyBunny finds and shows the reasoning of a model |
| **Add to Prompts** | How much reasoning SillyBunny sends back to the model |
| **Rendering** | How messages show in the chat |

For more, read the [SillyTavern Advanced Formatting page](https://docs.sillytavern.app/usage/core-concepts/advancedformatting/).

## If It Does Not Work

- **Trim Incomplete Sentences** cannot repair a reply that stopped at the length limit. Increase the reply length.
- Token counts are estimates when the tokenizer does not match the model.
