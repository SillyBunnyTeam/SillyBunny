---
description: Replies take a long time to start or to finish. How do I speed them up?
---

The speed of a reply depends on your model, the size of your prompt, the length of the reply, and how many agents you run. Please note that SillyBunny itself adds very little. We suggest finding out which part takes the time before you change anything.

## Possible Causes

- Your model is slow, or the service is busy.
- You turned **Streaming** off, so you only see the reply once your model finishes it.
- Your prompt or your reply is very long.
- Your agents send more requests before and after each reply.
- A reasoning model thinks before it writes.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**. Under **Generation Settings**, turn on **Streaming**. The reply then appears word by word, which should feel much faster.
2. Lower **Max Response Length (tokens)** and **Context Size (tokens)**.
3. For a reasoning model, lower **Reasoning Effort**.
4. Open **Backend ▸ Agents**, then turn off any agents that you don't need. If you'd rather keep them, you can give your agents a faster model instead.
5. Try a faster model.

If you'd like to see how long each reply takes, turn on **Message Timer** in **Customize ▸ Appearance ▸ Visual Toggles**. It can help you measure whether a change made a difference.
