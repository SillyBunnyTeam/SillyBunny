---
description: Set up multi-user accounts for external hosting or account sharing
---

With *multi-user accounts*, each person logs in and gets separate characters, chats, and settings. This can be useful if you share one SillyBunny server with family or friends, or if you host SillyBunny on a different machine and want authentication protection. SillyBunny starts with accounts off for security and transparency reasons.

## Before You Start

We suggest backing up your data first, and reading the [SillyTavern Multi-User page](https://docs.sillytavern.app/administration/multi-user/). Please keep in mind that a password only gives basic privacy. The server also stores every chat as plain text by design, so whoever runs the server can read its contents. **Fully trust the service you use before enabling multi-user accounts and hosting SillyBunny externally.**

## Steps

1. Open **Customize ▸ Data & Security**, then select **config.yaml Editor**.
2. Change `enableUserAccounts: false` to `enableUserAccounts: true`.
3. Select **Save & Restart**.
4. Once the page loads again, open **Customize ▸ Data & Security**, then select **Admin Panel**.
5. Select **New User**. Type a name, a handle, and a password, then select **Create**.

To set your own password, select **Account**, then select **Change Password**. We recommend doing this first.

An admin can create accounts, turn them off, and reset their passwords in **Admin Panel**. Note that a normal user can't update SillyBunny, edit `config.yaml`, or install an extension for everyone.

## Troubleshooting

- If you forget a password, don't worry! Select **Forgot password?** on the login page. The server writes a recovery code in its console.
- Please note that only an admin can see **Admin Panel** and **config.yaml Editor**. The first account, `default-user`, is an admin.
