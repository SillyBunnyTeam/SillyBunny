---
description: A reply is empty, or stops in the middle of a sentence. How do I get full replies?
---

Your model may only write a set number of tokens for each reply. If you notice a reply that stops in the middle of a sentence, it has most likely hit that limit. An empty reply typically comes from a reasoning model. Because reasoning models think before they reply, its thinking counts against the same limit, so it can run out before it is able to write the actual response.

## Possible Causes

- The reply reached **Max Response Length (tokens)**.
- A reasoning model spent the whole limit on reasoning, and left no room for text. You see **The model finished reasoning but returned no reply text**.
- The service stopped the reply with an error.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**.
2. Under **Generation Settings**, raise **Max Response Length (tokens)**. With **Text Completions**, look for **Response (tokens)** instead.
3. For a reasoning model, lower **Reasoning Effort**, or raise the length limit well above what you want the reply to be.
4. If you'd like to finish a reply that stopped, open **Chat Actions**, then select **Continue**. Your model should pick up where it left off.

> **Note:** Be mindful that a higher limit has the potential to leave less room for your chat history, so don't raise it further than you need.

If you'd like SillyBunny to continue short replies automatically, open **Customize ▸ Messages**, then turn on **Auto-Continue**.

If you only want to hide a half-finished last sentence, turn on **Trim Incomplete Sentences** in **Backend ▸ Formatting**.
