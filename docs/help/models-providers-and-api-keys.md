---
description: Learn what models, providers, Sources, Backend Types, and API keys mean
---

Before you can receive a reply, SillyBunny sends your chat's context to a model, then shows you the reply that it writes. As SillyBunny is just a frontend, the model itself runs elsewhere: on an online service, or on your own computer. The connection settings use a handful of terms for this, and they can look confusing at first. Don't worry! This topic explains each one, so that you know exactly what you're choosing.

## How It Works

- **Model.** A *model* is the AI that writes your replies. Models differ in quality, speed, price, and context size, which is how much text they can read at once. Some models can also reason before they answer, use tools, or read and understand images and other media (multimodal models).
- **Provider.** A *provider* is the service or backend that runs a model for you. SillyBunny calls your provider the **Source**.
- **Backend Type.** The *backend type* decides how SillyBunny sends your prompt. **Chat Completions** sends a list of messages, each marked with who wrote it. Pretty much all online services default to Chat Completions. **Text Completions** sends one long block of text, and is easily modifiable, but requires significantly more setup on your part to match the template to the model. **Other** holds NovelAI, AI Horde, and KoboldAI Classic.
- **API key.** An *API key* is a secret text that identifies your account to a provider. The provider charges that account for your requests, so please treat your key like a password. A local server typically doesn't require one - instead all you usually need to do is provide the backend's API URL.

Please note that neither backend type belongs to online services or to local servers alone. For instance, you can reach a local server through **Chat Completions**, and OpenRouter is a Source in both types. If you're not sure which to use, **Chat Completions** is the simpler choice.

SillyBunny stores your keys on its own server, in a file that's separate from your chats. It never puts them in your chats or in your character cards, so you can share those safely.

Keep in mind that the same model can write very differently with a different preset or a different prompt. If your replies disappoint you, try a new preset before you blame the model. Remember, too, that a model can state false things with full confidence! Always double-check the output and do not trust it blindly.

## Where to Find It

Open **Backend ▸ Connections**. You'll find **Backend Type** and **Source** in the **Backend** group, and your key and **Connect** in the **Connection** group.
