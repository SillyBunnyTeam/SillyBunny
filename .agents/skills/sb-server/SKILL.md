---
name: sb-server
description: Change SillyBunny's server in src/ and server.js - API routes, middleware, accounts and sessions, secrets, file storage, uploads and imports, caches, locks and indexes, backups, remote requests, server plugins and the start-up code in src/server-main.js. Use when server code reads a request, a file, a path or a URL, and for a security fix. Not for provider requests (sb-generation), Conversation storage (sb-conversation), or launchers, the choice of runtime and updates (sb-installs).
---

# Server

Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [docs/PRODUCT.md § Program Structure](../../../docs/PRODUCT.md#program-structure) and [AGENTS.md § Repo map](../../../AGENTS.md#repo-map): the runtimes, the folders and the import order of `server.js`.
2. [docs/SECURITY.md § Scope](../../../docs/SECURITY.md#scope), [Trusted Input](../../../docs/SECURITY.md#trusted-input) and [Agent Guidance](../../../docs/SECURITY.md#agent-guidance).
3. [docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules): Bun and Node.js, existing formats, SillyBunny code in its own files, the `SillyBunny:` marker.
4. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then the file for your change:
   - [Server routes: input, paths, errors, limits and scans](../../../docs/lessons/route-input-errors-and-scans.md);
   - [Untrusted files, image bytes and URLs on the server](../../../docs/lessons/untrusted-files-and-urls.md);
   - [File caches, derived indexes and locks](../../../docs/lessons/file-caches-and-locks.md);
   - [Accounts, security boundaries and credentials](../../../docs/lessons/security-accounts-and-credentials.md);
   - [Chat saves, temporary chats and server-written replies](../../../docs/lessons/chat-saves-and-server-replies.md);
   - [Runtimes, launchers and Bun differences](../../../docs/lessons/runtimes-and-launchers.md).
5. The ledger entries for the files that you change: search [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md) for each path.
6. For a test: `sb-testing`, and [Testing: server routes, files, processes and platforms](../../../docs/lessons/testing-server-units-and-platforms.md).

## Steps

1. Find the route or the module, and its ledger entries (Read 5).
2. Put new logic in a SillyBunny module, and mark and record each change to an upstream-origin file (Read 3).
3. List each value that comes from a request, a file or a remote answer. Check how the code handles it against Read 2 and Read 4.
4. Test it (Read 6), and run `npm run check:server-types`.
5. Start the server in both runtimes, as [docs/CONTRIBUTING.md § Checks Before You Open It](../../../docs/CONTRIBUTING.md#checks-before-you-open-it) says.
6. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish).
