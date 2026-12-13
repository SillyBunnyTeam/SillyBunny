---
description: A reply is empty, or stops in the middle of a sentence. How do I get full replies?
---

Your model may only write a set number of tokens for each reply. A reply that stops in the middle of a sentence has usually hit that limit. An empty reply usually comes from a reasoning model: it thinks before it writes, its thinking counts against the same limit, and it ran out before it reached the answer.

## Possible Causes

- The reply reached **Max Response Length (tokens)**.
- A reasoning model spent the whole limit on reasoning, and left no room for text. You see **The model finished reasoning but returned no reply text**.
- The service stopped the reply with an error.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**.
2. Under **Generation Settings**, raise **Max Response Length (tokens)**. With **Text Completions**, look for **Response (tokens)** instead.
3. For a reasoning model, lower **Reasoning Effort**, or raise the length limit well above what you want the reply to be.
4. To finish a reply that stopped, open **Chat Actions**, then select **Continue**. Your model picks up where it left off.

> **Note:** A higher limit leaves less room for your chat history, so do not raise it further than you need.

To continue short replies automatically, open **Customize ▸ Messages**, then turn on **Auto-Continue**.

If you only want to hide a half-finished last sentence, turn on **Trim Incomplete Sentences** in **Backend ▸ Formatting**.
