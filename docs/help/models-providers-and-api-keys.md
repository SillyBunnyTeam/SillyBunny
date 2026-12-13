---
description: Learn what models, providers, Sources, Backend Types, and API keys are
---

SillyBunny sends your chat to a model, then shows you the reply. The model itself runs somewhere else: on an online service, or on your own computer. This topic explains the terms that you will see in the connection settings.

## How It Works

- **Model.** A *model* is the AI that writes your replies. Models differ in quality, speed, price, and context size.
- **Provider.** A *provider* is the service that runs a model for you. SillyBunny calls the provider your **Source**.
- **Backend Type.** The *backend type* decides how SillyBunny sends the prompt. **Chat Completions** sends a list of messages. **Text Completions** sends one long text. **Other** holds NovelAI, AI Horde, and KoboldAI Classic.
- **API key.** An *API key* is a secret text that identifies your account to a provider. The provider will charge that account for your requests. A local server usually does not require a key.

Both backend types can reach online services and local servers. For example, OpenRouter is a Source in both.

SillyBunny keeps your keys on its own server. It will never put them in your chats or your character cards.

The same model can give very different replies with different presets and prompts. Remember that a model can also state false things with full confidence.

## Where to Find It

Open **Backend ▸ Connections**. You will find **Backend Type** and **Source** in the **Backend** group, and your key and **Connect** in the **Connection** group.
