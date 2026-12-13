---
description: Change temperature and other sampling settings to make replies more varied or more stable
---

Sampling settings control how the model chooses each word. They make replies more varied or more stable.

## Steps

1. Open **Backend ▸ Sampling**.
2. Change **Temperature**. A value below 1 gives more stable replies. A value above 1 gives more varied replies.
3. Send a message to see the effect.
4. Change one setting at a time. Then you know which setting caused a change.

> **Note:** The page shows only the settings of your backend type. **Text Completions** has more settings than **Chat Completions**.

## If It Does Not Work

- If a row shows **Unavailable**, your Source does not accept that setting.
- The reply length and the context size are not on this page. Find them in **Backend ▸ Presets**, under **Generation Settings**.
- For a guide to each setting, read [Geechan's guide to sampler settings](https://rentry.org/samplersettings).
