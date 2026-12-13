---
description: My model repeats the same words, sentences, or actions. How do I stop it?
---

A model can start to repeat itself in a long chat. It copies what it sees in the chat history, so each repeat makes the next one more likely.

## Possible Causes

- The penalties for repeated words are too low.
- The temperature is too low.
- Your chat history already has repeated lines, and your model copies them.

## Troubleshooting Steps

1. Edit the last few messages and remove the repeated lines. This is the most effective step, so try it first.
2. Swipe or regenerate the last reply.
3. Open **Backend ▸ Sampling**.
4. Under **Penalties & Repetition**, raise **Frequency Penalty** or **Repetition Penalty** by a small amount.
5. Under **Sampling**, raise **Temperature** by a small amount.

To let SillyBunny retry a bad reply automatically, open **Customize ▸ Messages**, then turn on **Auto-swipe**.

For a guide to each setting, read [Geechan's guide to sampler settings](https://rentry.org/samplersettings).
