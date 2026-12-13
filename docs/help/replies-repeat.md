---
description: My model repeats the same words, sentences, or actions. How do I stop it?
---

A model can start to repeat itself in a long chat. It imitates what it sees in the chat history, so each repeat makes the next one more likely. This is why repetition gets worse over time, and why the best fix is to clean the history rather than to change a setting.

## Possible Causes

- Your chat history already holds repeated lines, and your model copies them.
- You set the penalties for repeated words too low.
- You set the temperature too low, so your model always picks the safest words.

## Troubleshooting Steps

1. Edit the last few messages and remove the repeated lines. This is the most effective step, so try it first.
2. Swipe or regenerate the last reply.
3. Open **Backend ▸ Sampling**.
4. Under **Penalties & Repetition**, raise **Frequency Penalty** or **Repetition Penalty** by a small amount. A large jump makes replies strange.
5. Under **Sampling**, raise **Temperature** by a small amount.

To let SillyBunny retry a bad reply automatically, open **Customize ▸ Messages**, then turn on **Auto-swipe**.

Vary your own messages, too. A model mirrors you, so short and similar messages invite short and similar replies.

For a guide to each setting, read [Geechan's guide to sampler settings](https://rentry.org/samplersettings).
