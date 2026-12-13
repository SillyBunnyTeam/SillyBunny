---
description: Replies are taking a long time to start or finish. How do I speed them up?
---

A model's reply speed depends on your model, your context size, the reply's length, and how many agents you run. Please note that SillyBunny itself adds its own content to the model prompt due to the nature of cards, lorebooks, and prompting. We suggest finding out which part takes the time before you change anything.

## Possible Causes

- Your model is slow, or the service is busy.
- You turned **Streaming** off, so you only see the reply once your model finishes it.
- Your prompt or your reply is very long.
- Your agents send more requests before and after each reply.
- A reasoning model thinks before it writes.
- Your context size is too large. Larger context sizes can significantly slow responses down if they are not cached into memory.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**. Under **Generation Settings**, turn on **Streaming**. The reply then appears word by word, which should feel much faster.
2. Lower **Max Response Length (tokens)** and **Context Size (tokens)**.
3. For a reasoning model, lower **Reasoning Effort**.
4. Open **Backend ▸ Agents**, then turn off any agents that you don't need. If you'd rather keep them, you can give your agents a faster model instead.
5. Try a faster model.
6. Enable Prompt Caching in **Backend ▸ Presets**; this helps models keep your prior context into memory when writing a new response.

If you'd like to see how long each reply takes, turn on **Message Timer** in **Customize ▸ Appearance ▸ Visual Toggles**. It can help you measure whether a change made a difference.
