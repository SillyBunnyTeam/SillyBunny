---
name: sb-conversation
description: Change or debug SillyBunny's Conversation mode, the messenger-style chat mode - the conversation list, timeline, composer, Details window, group members, reactions, pins, automatic messages, background replies, and conversation storage and migration on the server. Use for public/scripts/sillybunny-conversation/ and src/conversation-*.js. Not for Roleplay chats.
---

# Conversation Mode

Conversation mode is SillyBunny's own code. Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [docs/PRODUCT.md § Program Structure](../../../docs/PRODUCT.md#program-structure) for the chat modes, and [the Help topic on chat modes](../../../docs/help/how-chat-modes-differ.md) for the behaviour that users see.
2. [docs/FEATURE-DESIGN-RULES.md § Conversation Mode](../../../docs/FEATURE-DESIGN-RULES.md#conversation-mode), and the patterns that it names in [docs/DESIGN.md](../../../docs/DESIGN.md#chat-transcript).
3. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then the file for the part that you change:
   - [Conversation data in the browser and background work](../../../docs/lessons/conversation-data-and-background-work.md);
   - [Conversation storage on the server](../../../docs/lessons/conversation-server-storage.md);
   - [Conversation list, timeline and composer](../../../docs/lessons/conversation-list-timeline-and-composer.md);
   - [Conversation details window](../../../docs/lessons/conversation-details-window.md);
   - [Chat saves, temporary chats and server-written replies](../../../docs/lessons/chat-saves-and-server-replies.md).
4. [docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules): existing IDs, state formats and migration paths.
5. For the interface: `sb-ui` and `sb-ui-text`. For server routes and files: `sb-server`. For prompts and model requests: `sb-generation`. For lorebooks: `sb-world-info`.
6. For a test: `sb-testing`, and [Testing Conversation mode](../../../docs/lessons/testing-conversation-mode.md).

## Steps

1. Find the part in `public/scripts/sillybunny-conversation/`, or in `src/` for storage, and its lesson file (Read 3).
2. Check the change against the design rules (Read 2) and the lessons (Read 3).
3. For a change to an upstream-origin file, add the marker and the ledger entry (Read 4).
4. Test it (Read 6).
5. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish).
