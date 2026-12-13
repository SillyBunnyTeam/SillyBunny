---
description: Change temperature and other sampling settings to change response variability and stability
---

*Sampling settings* control how your model picks its own word selection. To help explain this concept: a model does not simply choose the most likely word every time by default. Samplers decide how adventurous or predictable it gets. You can use them to make replies more creative and surprising, or more focused and predictable. Most presets come with sane values, so you only need this page when you want to fine-tune your model responses.

## Steps

1. Open **Backend ▸ Sampling**.
2. As an example: change **Temperature**. A value below 1 gives you more stable replies. A value above 1 gives you more varied replies, and a very high value produces nonsense.
3. Send a message to see the effect, noting any differences. Please note that models are inherently non-deterministic, and reply differences may be due to margin of error.
4. Be mindful and change one setting at a time. That way, you can more realistically know which setting causes an actual change.
5. If you'd like to see what each sampler does, click on the help button next to the relevant sampler.

The **Penalties & Repetition** group discourages your model from reusing the same words. Raise those values a little if your replies start to loop.

> **Note:** The sampling page only shows the settings of your backend type. **Text Completions** offers many more samplers than **Chat Completions**, because online services typically only accept a few samplers at a time. If you want more control over all samplers for **Chat Completions**, pick a backend that supports Additional Parameters, and use that to define your samplers instead. You're on your own here; specific backend sampling support is dependent on the API or program.

## Troubleshooting

- If a row shows **Unavailable**, your Source does not accept that setting.
- You will not find the reply length and the context size on this page. Look in **Backend ▸ Presets**, under **Generation Settings**.
- For a guide to common settings for roleplay, read [Geechan's guide to sampler settings](https://rentry.org/samplersettings).
