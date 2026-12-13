---
description: Replies take a long time to start or to finish. How do I speed them up?
---

The speed of a reply depends on your model, the size of your prompt, the length of the reply, and how many agents you run. SillyBunny itself adds very little. Find out which part takes the time before you change anything.

## Possible Causes

- Your model is slow, or the service is busy.
- You turned **Streaming** off, so you only see the reply once your model finishes it.
- Your prompt or your reply is very long.
- Your agents send more requests before and after each reply.
- A reasoning model thinks before it writes.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**. Under **Generation Settings**, turn on **Streaming**. The reply then appears word by word, which feels much faster.
2. Lower **Max Response Length (tokens)** and **Context Size (tokens)**.
3. For a reasoning model, lower **Reasoning Effort**.
4. Open **Backend ▸ Agents**, then turn off any agents that you do not need. You can also give your agents a faster model.
5. Try a faster model.

To see how long each reply takes, turn on **Message Timer** in **Customize ▸ Appearance ▸ Visual Toggles**. It helps you measure whether a change made a difference.
