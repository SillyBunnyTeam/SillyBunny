---
description: Change temperature and other sampling settings to make replies more varied or more stable
---

*Sampling settings* control how your model picks each word. A model does not simply choose the most likely word every time. The samplers decide how adventurous it gets. You can use them to make replies more creative and surprising, or more focused and predictable. Most presets come with good values, so you only need this page when you want to fine-tune.

## Steps

1. Open **Backend ▸ Sampling**.
2. Change **Temperature**. A value below 1 gives you more stable replies. A value above 1 gives you more varied replies, and a very high value produces nonsense.
3. Send a message to see the effect.
4. Change one setting at a time. That way, you know which setting caused a change.

The **Penalties & Repetition** group discourages your model from reusing the same words. Raise those values a little if your replies start to loop.

> **Note:** The page only shows the settings of your backend type. **Text Completions** offers many more samplers than **Chat Completions**, because online services accept only a few.

## Troubleshooting

- If a row shows **Unavailable**, your Source does not accept that setting.
- You will not find the reply length and the context size on this page. Look in **Backend ▸ Presets**, under **Generation Settings**.
- For a guide to each setting, read [Geechan's guide to sampler settings](https://rentry.org/samplersettings).
