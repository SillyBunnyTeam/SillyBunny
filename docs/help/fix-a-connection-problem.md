---
description: What a red error about a model request means, and how to correct it
---

A red notice shows when the model service refuses a request or does not answer. The notice shows the message of the service and a short hint.

## Possible Causes

| Error number | Cause |
|---|---|
| 401 or 403 | The service did not accept your API key |
| 404 | The address or the model is wrong |
| 429 | You sent too many requests, or you have no credits |
| 500 and higher | The service has a problem |

## Troubleshooting Steps

1. Open **Backend ▸ Connections**.
2. For 401 or 403, paste your API key again, then select **Connect**.
3. For 404, make sure that the address and the model are correct. An address for **Custom (OpenAI-compatible)** frequently ends with `/v1`.
4. For 429, wait, then try again. Look at your account with the service.
5. For 500 and higher, try again in some minutes.
6. Select **Test Message** to try the connection. The status line shows **Valid** when it works.

To read the full message of the service, open **Customize ▸ Logs**.

> **Note:** **Test Message** sends a real request. A hosted service can charge you for it.
