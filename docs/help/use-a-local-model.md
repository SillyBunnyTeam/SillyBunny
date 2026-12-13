---
description: Connect to a model on your own computer, such as KoboldCpp, llama.cpp, or Ollama
---

You can run a model on your own computer and connect SillyBunny to it. A *local model* does not charge you for each request. Its speed and its size will depend on your memory and your graphics card.

## Before You Start

Install a model server, then start it with a model of your choice. SillyBunny does not install the server for you. Take note of the URL that the server shows.

## Steps

1. Open **Backend ▸ Connections**.
2. Set **Backend Type** to **Text Completions**.
3. Select **Source**, then select your server. For example, select **KoboldCpp**, **llama.cpp**, or **Ollama**.
4. Type the URL of your server. The box shows an example, such as `http://127.0.0.1:5001` for KoboldCpp.
5. Select **Connect**.
6. Open **Backend ▸ Presets**, then set **Context (tokens)** to the context size of your server.

> **Note:** A server that uses the OpenAI format will also work with **Chat Completions**. Select the Source **Custom (OpenAI-compatible)**, then type the URL.

## Troubleshooting

- Check that your server is running, and that the URL and the port are both correct.
- If SillyBunny runs in Docker, type `host.docker.internal` in the URL instead of `127.0.0.1`.
- If your replies have a broken format, select the Instruct Template and the Context Template that match your model.
