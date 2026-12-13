---
description: What a model, a provider, a Source, a Backend Type and an API key are
---

SillyBunny sends your chat to a model and shows you the reply. The model runs on a cloud service or on your own computer. This topic explains the words that the connection settings use.

## How It Works

- **Model.** A model is the AI that writes the replies. Models differ in quality, speed, price and context size.
- **Provider.** A provider is the service that runs a model. SillyBunny calls the provider the **Source**.
- **Backend Type.** The backend type sets how SillyBunny sends the prompt. **Chat Completions** sends a list of messages. **Text Completions** sends one long text. **Other** holds NovelAI, AI Horde and KoboldAI Classic.
- **API key.** An API key is a secret text that identifies your account to a provider. The provider charges that account. A local server usually needs no key.

Both backend types can reach cloud services and local servers. For example, OpenRouter is a Source in both.

SillyBunny keeps your keys on its server. It does not put them in chats or in character cards.

The same model gives different replies with different presets and prompts. A model can also state false things with confidence.

## Where to Find It

Open **Backend ▸ Connections**. The **Backend** group holds **Backend Type** and **Source**. The **Connection** group holds the key and **Connect**.
