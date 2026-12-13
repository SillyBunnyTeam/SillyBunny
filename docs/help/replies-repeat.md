---
description: My model keeps repeating the same words, sentences, or actions. How do I stop it?
---

A model can start to repeat itself in a long chat. To understand this, it's helpful to know how a model works. Large language models use what it sees in its context (chat history) as a continuation for its next reply, so repetitive content can make the next reply more repetitive in turn as it learns from this behaviour. This can quickly cascade depending on the model - repetition tends to get worse over time, and it's why we suggest cleaning the history before you change a setting.

## Possible Causes

- Your chat history already holds repeated lines, and your model copies them.
- You don't have any repetition penalties set. Note that not every model supports these.
- You set the temperature too low, so your model always picks the safest words.

## Troubleshooting Steps

1. Edit the last few messages and remove the repeated lines. This is typically the most effective step, so please try it first.
2. Swipe or regenerate the last reply.
3. Open **Backend ▸ Sampling**.
4. Under **Penalties & Repetition**, raise **Frequency Penalty** or **Repetition Penalty** by a small amount. Be mindful that a large jump can make replies strange, and that not all backends support this.
5. Under **Sampling**, raise **Temperature** by a small amount.

If you'd like SillyBunny to retry a bad reply automatically, open **Customize ▸ Messages**, then turn on **Auto-swipe**.

As a tip: vary your own messages, too. A model mirrors you, so short and similar messages tend to invite short and similar replies.

For a guide to common settings for roleplay, read [Geechan's guide to sampler settings](https://rentry.org/samplersettings).
