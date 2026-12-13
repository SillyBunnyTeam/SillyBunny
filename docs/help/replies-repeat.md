---
description: The model repeats the same words, sentences or actions in its replies
---

A model can start to repeat itself in a long chat. It copies what it sees in the chat history, so each repeat makes the next one more likely.

## Possible Causes

- The penalties for repeated words are too low.
- The temperature is too low.
- The chat history already has repeated lines, and the model copies them.

## Troubleshooting Steps

1. Edit the last messages and remove the repeated lines. This is the most effective step.
2. Swipe or regenerate the last reply.
3. Open **Backend ▸ Sampling**.
4. Under **Penalties & Repetition**, increase **Frequency Penalty** or **Repetition Penalty** a small amount.
5. Under **Sampling**, increase **Temperature** a small amount.

To let SillyBunny retry a bad reply automatically, open **Customize ▸ Messages** and turn on **Auto-swipe**.

For a guide to each setting, read [Geechan's guide to sampler settings](https://rentry.org/samplersettings).
