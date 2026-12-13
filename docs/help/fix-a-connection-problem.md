---
description: A red error about my model shows. What does it mean, and how do I fix it?
---

A red notice will show when your model service refuses a request, or does not answer at all. The notice shows the message of the service, with a short hint.

## Possible Causes

| Error number | Cause |
|---|---|
| 401 or 403 | The service did not accept your API key |
| 404 | The address or the model is wrong |
| 429 | You sent too many requests, or you ran out of credits |
| 500 and higher | The service itself has a problem |

## Troubleshooting Steps

1. Open **Backend ▸ Connections**.
2. For 401 or 403, paste your API key again, then select **Connect**.
3. For 404, check that the address and the model are both correct. An address for **Custom (OpenAI-compatible)** often ends with `/v1`.
4. For 429, please wait a moment, then try again. Check your account with the service, too.
5. For 500 and higher, try again in a few minutes.
6. Select **Test Message** to try the connection. The status line will show **Valid** once it works.

To read the full message of the service, open **Customize ▸ Logs**.

> **Note:** **Test Message** sends a real request, so an online service can charge you for it.
