---
description: A red error about my model shows. What does it mean, and how do I fix it?
---

A red notice shows when your model service refuses a request, or does not answer at all. The notice carries the message of the service, with a short hint from us about what to do. Most of these errors come from the service and not from SillyBunny, and the number in the message tells you which kind you have.

## Possible Causes

| Error number | Cause |
|---|---|
| 401 or 403 | The service did not accept your API key. You may have mistyped it, it may have expired, or your account may lack permission for the model. |
| 404 | The service could not find the address or the model. |
| 429 | You sent too many requests in a short time, or you ran out of credits. |
| 500 and higher | The service itself has a problem. You did nothing wrong. |

## Troubleshooting Steps

1. Open **Backend ▸ Connections**.
2. For 401 or 403, paste your API key again, then select **Connect**.
3. For 404, check that the address and the model are both correct. An address for **Custom (OpenAI-compatible)** often ends with `/v1`.
4. For 429, please wait a moment, then try again. Check your balance with the service, too.
5. For 500 and higher, try again in a few minutes. If you use OpenRouter, try a different model in the meantime.
6. Select **Test Message** to try the connection. The status line shows **Valid** once it works.

To read the full message of the service, open **Customize ▸ Logs**. The full message often names the exact problem.

> **Note:** **Test Message** sends a real request, so an online service can charge you for it.
