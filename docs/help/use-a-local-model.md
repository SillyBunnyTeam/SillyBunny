---
description: Connect to a model that runs on your own computer, such as KoboldCpp, llama.cpp or Ollama
---

You can run a model on your own computer and connect SillyBunny to it. A local model has no fee for each request. Its speed and size depend on your memory and your graphics card.

## Before You Start

Install a model server and start it with a model. SillyBunny does not install the server for you. Write down the URL that the server shows.

## Steps

1. Open **Backend ▸ Connections**.
2. Set **Backend Type** to **Text Completions**.
3. Select **Source**, then select your server. For example, select **KoboldCpp**, **llama.cpp** or **Ollama**.
4. Type the URL of the server. The box shows an example, such as `http://127.0.0.1:5001` for KoboldCpp.
5. Select **Connect**.
6. Open **Backend ▸ Presets** and set **Context (tokens)** to the context size of the server.

> **Note:** A server that uses the OpenAI format also works with **Chat Completions**. Select the Source **Custom (OpenAI-compatible)** and type the URL.

## If It Does Not Work

- Make sure that the server runs and that the URL and the port are correct.
- If SillyBunny runs in Docker, type `host.docker.internal` in the URL as an alternative to `127.0.0.1`.
- If the replies have a wrong format, select the Instruct Template and the Context Template that match the model.
