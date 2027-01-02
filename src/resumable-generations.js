import { Buffer } from 'node:buffer';
import express from 'express';

import { CONVERSATION_CHAT_KEY_PREFIX, parseConversationChatKey } from '../public/scripts/conversation-commit-plan.js';
import { GENERATION_COMMIT_HEADER, decodeCommitPlan, getCommitChatKey } from '../public/scripts/generation-commit-plan.js';
import { acknowledgeLostGenerations, forgetGeneration, getLostGenerations, getLostGenerationsByPrefix, recordGeneration } from './generation-journal.js';
import { parseGenerationReply } from './generation-reply-parser.js';
import { stripPreviewText } from '../public/scripts/sillybunny-conversation/conversation-summary.js';
import { getNewNotification, raiseNotification, withdrawNotification } from './sillybunny-notifications.js';

// Loaded on first commit: generation-commit.js reaches chats.js, which imports util.js, which imports this module.
const loadGenerationCommit = () => import('./generation-commit.js');

/**
 * SillyBunny: generation replies that outlive the client connection.
 *
 * A generation request tagged with the X-Generation-Id header is registered here. Everything the
 * handler writes to the Express response is also kept in memory, and the disconnect handling in
 * util.js / request-cancellation.js stops treating a vanished client as a reason to abort the
 * upstream request. The page can pick the reply back up from any byte offset (POST /resume) or
 * cancel it for real (POST /cancel). Phones that freeze background tabs are why this exists.
 *
 * A request may also carry a commit plan (X-Generation-Commit). Then the reply does not need the
 * page at all: if the page goes away (POST /detach) or never claims the finished reply (POST
 * /claim), the server writes it into the chat itself (generation-commit.js). A stop from that page
 * (POST /cancel) keeps the reply out of the chat, even when the upstream had already finished it.
 * Pages with a chat open follow its generations over GET /events, and generation-journal.js
 * remembers which replies are in flight so a restart can report the ones it lost. Conversation
 * mode follows every conversation chat of the user over one stream (`owner=conversations`).
 */

const RESUMABLE_GENERATION_HEADER = 'x-generation-id';
const GENERATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
/** A finished reply waits this long for the page to come back for it. */
const FINISHED_RETENTION_MS = 15 * 60 * 1000;
/** A reply still running this long after its last upstream request is cancelled, attached client or not. */
const MAX_LIFETIME_MS = 60 * 60 * 1000;
const MAX_GENERATIONS = 200;
/** One profile cannot hold more than this many replies, live or finished. */
const MAX_GENERATIONS_PER_PROFILE = 20;
const MAX_BUFFER_BYTES = 32 * 1024 * 1024;
/** Every buffered reply together stays under this; finished replies hand their bytes back first. */
const MAX_TOTAL_BUFFER_BYTES = 256 * 1024 * 1024;
/** A reply serves at most this many concurrent resume readers, queued or attached. */
const MAX_RESUME_CLIENTS = 8;
/** A resume reader that falls behind by more than this gets dropped instead of buffered into. */
const MAX_RESUME_BACKLOG_BYTES = 8 * 1024 * 1024;
const SWEEP_INTERVAL_MS = 60 * 1000;
/** A finished reply nobody claimed is written into its chat after this long, before retention drops it. */
const COMMIT_GRACE_MS = 10 * 60 * 1000;
/** Only main chat replies can be committed; anything else ignores a commit plan. */
const COMMITTABLE_PATHS = new Set([
    '/api/backends/chat-completions/generate',
    '/api/backends/text-completions/generate',
    '/api/backends/kobold/generate',
    '/api/novelai/generate',
]);
/** Commit states in which the reply can still be lost to a restart. */
const IN_FLIGHT_COMMIT_STATES = new Set(['running', 'waiting', 'committing']);
/** An idle event stream sends a comment this often, so proxies do not close it. */
const EVENTS_KEEPALIVE_MS = 25 * 1000;
/** How long a page of another account than the session's waits before it asks for events again. */
const OTHER_ACCOUNT_RETRY_MS = 15 * 1000;
/** Value of the `owner` query of GET /events that follows every conversation chat of the user. */
const CONVERSATIONS_EVENTS_OWNER = 'conversations';
/** The reasoning that some models write into the reply itself. The page takes it out when it opens the chat. */
const LEADING_REASONING = /^\s*<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/i;
const PREVIEW_SOURCE_LENGTH = 4000;

/** @type {Map<string, ResumableGeneration>} */
const generations = new Map();
/** @type {ReturnType<typeof setInterval>|null} */
let sweepTimer = null;
/** Every byte currently mirrored into the registry, across all profiles. */
let totalBufferedBytes = 0;

/**
 * @param {unknown} chunk Anything a handler may pass to response.write()
 * @param {unknown} encoding Optional string encoding
 * @returns {Buffer|null}
 */
function toBuffer(chunk, encoding) {
    if (chunk === undefined || chunk === null) {
        return null;
    }
    if (Buffer.isBuffer(chunk)) {
        return chunk;
    }
    if (typeof chunk === 'string') {
        return Buffer.from(chunk, typeof encoding === 'string' ? /** @type {BufferEncoding} */ (encoding) : 'utf8');
    }
    if (ArrayBuffer.isView(chunk)) {
        return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    }
    return null;
}

/**
 * @param {() => void | Promise<void>} hook Cancel hook
 */
function runCancelHook(hook) {
    try {
        const result = hook();
        if (result && typeof result.catch === 'function') {
            result.catch(error => console.warn('Error cancelling resumable generation:', error));
        }
    } catch (error) {
        console.warn('Error cancelling resumable generation:', error);
    }
}

/**
 * @typedef {object} ResumableSubscriber
 * @property {(chunk: Buffer) => void} onChunk Called for every byte range, replayed or live
 * @property {() => void} onEnd Called once the reply is complete
 * @property {() => void} [onFail] Called if the reply can no longer be served
 */

/**
 * @typedef {'running'|'waiting'|'committing'|'committed'|'claimed'|'failed'|'cancelled'} CommitState
 * running: generating; waiting: finished, commit scheduled; claimed: the page saved it itself;
 * cancelled: stopped, and never written by the server.
 */

/**
 * @typedef {object} GenerationCommit
 * @property {import('../public/scripts/generation-commit-plan.js').GenerationCommitPlan} plan Where the reply goes
 * @property {Parameters<typeof import('./generation-commit.js').commitGenerationReply>[0]} user Owner
 * @property {string} handle Owner's profile handle
 * @property {string} chatKey Chat the reply belongs to
 * @property {CommitState} state Lifecycle state
 * @property {boolean} detached The page that started it is gone
 * @property {boolean} commitPartial A stop request asked to keep what was generated
 * @property {boolean} acknowledged A page has shown the outcome
 * @property {string} reason Why it failed
 * @property {ReturnType<typeof setTimeout>|null} timer Grace timer
 * @property {Promise<void>|null} work The commit, once started
 * @property {import('./generation-commit.js').GenerationCommitUndo|null} undo How to take the commit back
 * @property {boolean} journaled Listed in the owner's generation journal
 * @property {string} notificationId The entry that tells the owner that the reply is in its chat, or empty
 */

export class ResumableGeneration {
    /**
     * @param {string} key Registry key
     * @param {string} [id] Client-chosen generation id
     */
    constructor(key, id = '') {
        this.key = key;
        this.id = id;
        this.lastRequestAt = Date.now();
        /** @type {number|null} */
        this.finishedAt = null;
        /** @type {number|null} */
        this.statusCode = null;
        this.statusMessage = '';
        /** @type {string|null} */
        this.contentType = null;
        this.cancelled = false;
        this.overflowed = false;
        /** @type {Buffer[]} */
        this.chunks = [];
        this.size = 0;
        /** @type {Set<() => void | Promise<void>>} */
        this.cancelHooks = new Set();
        /** @type {Set<ResumableSubscriber>} */
        this.subscribers = new Set();
        /** @type {{ resolve: () => void }[]} */
        this.headerWaiters = [];
        /** @type {GenerationCommit|null} */
        this.commit = null;
    }

    get done() {
        return this.finishedAt !== null;
    }

    /**
     * Restarts the lifetime limit, because one reply can take several upstream requests that together outlast it.
     * @param {number} [now] Current time
     */
    extendLifetime(now = Date.now()) {
        this.lastRequestAt = now;
    }

    /**
     * Whether the registry may drop this generation without losing anything.
     */
    get evictable() {
        return this.done && !(this.commit && (this.commit.state === 'waiting' || this.commit.state === 'committing'));
    }

    get headersReady() {
        return this.statusCode !== null;
    }

    /**
     * Remembers the status and content type from the first write so a replay can reproduce them.
     * @param {import('express').Response} response Express response being written
     */
    captureHeaders(response) {
        if (this.headersReady) {
            return;
        }
        this.statusCode = Number(response?.statusCode) || 200;
        this.statusMessage = String(response?.statusMessage ?? '');
        const contentType = response?.getHeader?.('content-type');
        this.contentType = contentType ? String(contentType) : null;
        this.releaseHeaderWaiters();
    }

    releaseHeaderWaiters() {
        for (const waiter of this.headerWaiters.splice(0)) {
            waiter.resolve();
        }
    }

    /**
     * Waits for the handler to start answering, with a handle for giving up when the waiting
     * client disappears - otherwise an abandoned pre-header resume would hold its resources
     * until the generation finishes on its own.
     * @returns {{ promise: Promise<void>, cancel: () => void }}
     */
    waitForHeaders() {
        if (this.headersReady || this.done) {
            return { promise: Promise.resolve(), cancel: () => undefined };
        }
        let resolve;
        const promise = new Promise(settle => {
            resolve = settle;
        });
        const waiter = { resolve: () => resolve() };
        this.headerWaiters.push(waiter);
        return {
            promise,
            cancel: () => {
                const index = this.headerWaiters.indexOf(waiter);
                if (index !== -1) {
                    this.headerWaiters.splice(index, 1);
                    resolve();
                }
            },
        };
    }

    /**
     * Gives the buffered reply bytes back to the global budget. Safe to call twice.
     */
    freeBuffers() {
        totalBufferedBytes -= this.size;
        this.chunks = [];
        this.size = 0;
    }

    /**
     * @param {unknown} chunk Response bytes
     * @param {unknown} [encoding] String encoding
     */
    write(chunk, encoding) {
        if (this.done || this.overflowed) {
            return;
        }
        const buffer = toBuffer(chunk, encoding);
        if (!buffer?.length) {
            return;
        }
        if (this.size + buffer.length > MAX_BUFFER_BYTES ||
            (totalBufferedBytes + buffer.length > MAX_TOTAL_BUFFER_BYTES && !fitGlobalByteBudget(buffer.length))) {
            // ponytail: a text reply never gets here; if it does, forget it rather than eat the heap.
            this.overflowed = true;
            this.forceDiscard();
            return;
        }
        this.chunks.push(buffer);
        this.size += buffer.length;
        totalBufferedBytes += buffer.length;
        for (const subscriber of this.subscribers) {
            subscriber.onChunk(buffer);
        }
    }

    end() {
        if (this.done) {
            return;
        }
        this.finishedAt = Date.now();
        this.cancelHooks.clear();
        this.releaseHeaderWaiters();
        for (const subscriber of this.subscribers) {
            subscriber.onEnd();
        }
        this.subscribers.clear();
        this.settleCommit();
    }

    /**
     * @param {GenerationCommit['plan']} plan Where the reply goes
     * @param {GenerationCommit['user']} user Owner
     */
    attachCommitPlan(plan, user) {
        this.commit = {
            plan,
            user,
            handle: String(user?.profile?.handle ?? ''),
            chatKey: getCommitChatKey(plan.chat, plan.file),
            state: 'running',
            detached: false,
            commitPartial: false,
            acknowledged: false,
            reason: '',
            timer: null,
            work: null,
            undo: null,
            journaled: true,
            notificationId: '',
        };
        recordGeneration(user, this.id, plan);
        notifyChatWatchers(this.commit.handle, this.commit.chatKey);
    }

    /**
     * @param {CommitState} state New lifecycle state
     * @param {string} [reason] Why it failed
     */
    setCommitState(state, reason = '') {
        const commit = this.commit;
        if (!commit) {
            return;
        }
        commit.state = state;
        if (reason) {
            commit.reason = reason;
        }
        if (commit.journaled && !IN_FLIGHT_COMMIT_STATES.has(state)) {
            commit.journaled = false;
            forgetGeneration(commit.user, this.id);
        }
        notifyChatWatchers(commit.handle, commit.chatKey);
    }

    /**
     * Decides what happens to the reply once the handler is done writing it.
     */
    settleCommit() {
        const commit = this.commit;
        if (!commit || commit.state !== 'running') {
            return;
        }
        if (this.cancelled && !commit.commitPartial) {
            this.setCommitState('cancelled');
            return;
        }
        if (!(Number(this.statusCode) >= 200 && Number(this.statusCode) < 300)) {
            this.setCommitState('failed', this.statusCode === null ? 'no-reply' : `status-${this.statusCode}`);
            return;
        }
        this.setCommitState('waiting');
        if (commit.detached || commit.commitPartial) {
            setImmediate(() => this.runCommit());
            return;
        }
        commit.timer = setTimeout(() => this.runCommit(), COMMIT_GRACE_MS);
        commit.timer.unref?.();
    }

    /**
     * Writes the reply into its chat.
     * @returns {Promise<void>}
     */
    runCommit() {
        const commit = this.commit;
        if (!commit || commit.state !== 'waiting') {
            return commit?.work ?? Promise.resolve();
        }
        clearTimeout(commit.timer ?? undefined);
        commit.timer = null;
        this.setCommitState('committing');
        commit.work = (async () => {
            try {
                const reply = parseGenerationReply(Buffer.concat(this.chunks), this.contentType);
                if (!reply.text.trim() && !reply.reasoning.trim()) {
                    this.setCommitState('failed', reply.error ? 'error-reply' : 'empty-reply');
                    return;
                }
                const { commitGenerationReply } = await loadGenerationCommit();
                const result = await commitGenerationReply(commit.user, commit.plan, reply, {
                    id: this.id,
                    finishedAt: new Date(this.finishedAt ?? Date.now()),
                });
                if (result.committed) {
                    commit.undo = result.undo;
                    commit.notificationId = notifyReplyReady(commit, reply.text);
                    this.setCommitState('committed');
                } else {
                    this.setCommitState('failed', result.reason);
                }
            } catch (error) {
                console.warn('Could not commit a server-owned generation:', error);
                this.setCommitState('failed', 'error');
            } finally {
                if (commit.state === 'committed') {
                    console.info(`Committed generation ${this.id} into its chat (${commit.plan.kind})`);
                } else {
                    console.warn(`Did not commit generation ${this.id}: ${commit.reason}`);
                }
                if (generations.get(this.key) !== this) {
                    // A newer request with this id replaced it in the registry, so nothing can resume it.
                    this.freeBuffers();
                }
            }
        })();
        return commit.work;
    }

    /**
     * The page that started the generation is going away; commit as soon as the reply is done.
     */
    detach() {
        if (!this.commit) {
            return;
        }
        this.commit.detached = true;
        if (this.commit.state === 'waiting') {
            void this.runCommit();
        }
    }

    /**
     * The page decided what happens to the reply, so the server must not write it. A commit that
     * already happened is taken back, unless something saved over it since or a page has shown it.
     * @param {'claimed'|'cancelled'} outcome The page saves the reply itself, or the user stopped it
     * @returns {Promise<CommitState|null>} State afterwards; `committed` means the server's copy stays in the chat
     */
    async takeBack(outcome) {
        const commit = this.commit;
        if (!commit) {
            return null;
        }
        if (commit.state === 'running' || commit.state === 'waiting') {
            clearTimeout(commit.timer ?? undefined);
            commit.timer = null;
            this.setCommitState(outcome);
            return commit.state;
        }
        if (commit.work) {
            await commit.work;
        }
        if (commit.state === 'committed' && commit.undo) {
            const undo = commit.undo;
            commit.undo = null;
            const reverted = await loadGenerationCommit()
                .then(({ revertGenerationCommit }) => revertGenerationCommit(commit.user, commit.plan, undo))
                .catch((error) => {
                    console.warn('Could not take back a server-owned generation commit:', error);
                    return false;
                });
            if (reverted) {
                withdrawNotification(commit.handle, 'reply-ready', commit.chatKey);
                console.info(`Took back the commit of generation ${this.id}; its page ${outcome === 'claimed' ? 'saves the reply itself' : 'stopped it'}`);
                this.setCommitState(outcome);
            }
        }
        return commit.state;
    }

    /**
     * The list of the account decides whether the reply is still news, not this generation: another tab can have shown it.
     * @returns {import('./sillybunny-notifications.js').ServerNotification|null}
     */
    getNewNotification() {
        return this.commit && getNewNotification(this.commit.user.profile, this.commit.notificationId);
    }

    /**
     * The page received the whole reply and saves it itself.
     * @returns {Promise<CommitState|null>} State after the claim; `committed` means the page must not save its copy
     */
    claim() {
        return this.takeBack('claimed');
    }

    /**
     * The user stopped the reply on the page that started it. Stops the upstream work, and keeps the
     * reply out of the chat even when the upstream had already finished it while the page was still
     * showing it: the page keeps what it showed.
     * @returns {Promise<CommitState|null>} State afterwards; `committed` means the server's copy stays in the chat
     */
    stop() {
        this.cancel();
        return this.takeBack('cancelled');
    }

    /**
     * Stops the upstream work and commits whatever was generated so far.
     */
    stopAndCommit() {
        if (!this.commit) {
            this.cancel();
            return;
        }
        this.commit.commitPartial = true;
        if (this.done) {
            if (this.commit.state === 'waiting') {
                void this.runCommit();
            }
            return;
        }
        this.cancel();
    }

    forceDiscard() {
        if (this.commit) {
            if (this.commit.state === 'running' || this.commit.state === 'waiting') {
                clearTimeout(this.commit.timer ?? undefined);
                this.setCommitState('cancelled');
            }
            this.commit.undo = null;
        }
        if (generations.get(this.key) === this) {
            generations.delete(this.key);
        }
        if (!this.done) {
            const subscribers = [...this.subscribers];
            this.subscribers.clear();
            for (const subscriber of subscribers) {
                subscriber.onFail?.();
            }
            this.cancel();
            this.end();
        } else {
            this.subscribers.clear();
        }
        this.freeBuffers();
    }

    /**
     * Registers work to run if the generation is cancelled.
     * @param {() => void | Promise<void>} hook Cancel hook
     * @returns {() => void} Unregister
     */
    onCancel(hook) {
        if (typeof hook !== 'function' || this.done) {
            return () => undefined;
        }
        if (this.cancelled) {
            runCancelHook(hook);
            return () => undefined;
        }
        this.cancelHooks.add(hook);
        return () => this.cancelHooks.delete(hook);
    }

    /**
     * Stops the upstream work. Safe to call more than once.
     * @returns {boolean} Whether there was anything left to cancel
     */
    cancel() {
        if (this.cancelled || this.done) {
            return false;
        }
        this.cancelled = true;
        const hooks = [...this.cancelHooks];
        this.cancelHooks.clear();
        for (const hook of hooks) {
            runCancelHook(hook);
        }
        return true;
    }

    /**
     * Replays everything from a byte offset, then forwards live chunks until the reply ends.
     * @param {number} offset Bytes the subscriber already has
     * @param {ResumableSubscriber} subscriber Sink
     * @returns {(() => void)|null} Unsubscribe, or null when too many readers are attached
     */
    subscribe(offset, subscriber) {
        if (this.subscribers.size >= MAX_RESUME_CLIENTS) {
            return null;
        }
        let skip = Math.max(0, Math.min(offset, this.size));
        for (const chunk of this.chunks) {
            if (skip >= chunk.length) {
                skip -= chunk.length;
                continue;
            }
            subscriber.onChunk(skip > 0 ? chunk.subarray(skip) : chunk);
            skip = 0;
        }
        if (this.done) {
            subscriber.onEnd();
            return () => undefined;
        }
        this.subscribers.add(subscriber);
        return () => this.subscribers.delete(subscriber);
    }
}

/**
 * Tells the user of a Roleplay reply in a chat that no page has open. A Conversation reply shows as unread in its own list,
 * and a reply that the user stopped is no news.
 * @param {GenerationCommit} commit
 * @param {string} text
 * @returns {string} The id of the entry, or empty
 */
function notifyReplyReady({ plan, handle, chatKey, commitPartial }, text) {
    if (plan.chat.conversation || commitPartial || isChatOpen(handle, chatKey)) {
        return '';
    }
    const { avatar = '', group = '' } = plan.chat;
    const preview = stripPreviewText(text.replace(LEADING_REASONING, '').slice(0, PREVIEW_SOURCE_LENGTH));
    return raiseNotification(handle, 'reply-ready', { chat: plan.file, preview, avatar, group }, chatKey).id;
}

/**
 * Tries to absorb upcoming bytes by dropping finished replies, oldest first. Live generations are
 * never touched for the byte budget - losing a cached reply costs a resume, losing a live one
 * costs the model call.
 * @param {number} needed Bytes the caller wants to append
 * @returns {boolean} Whether the budget can take the bytes now
 */
function fitGlobalByteBudget(needed) {
    for (const generation of generations.values()) {
        if (totalBufferedBytes + needed <= MAX_TOTAL_BUFFER_BYTES) {
            return true;
        }
        if (generation.evictable) {
            generation.forceDiscard();
        }
    }
    return totalBufferedBytes + needed <= MAX_TOTAL_BUFFER_BYTES;
}

/**
 * @param {import('express').Request} request Express request
 * @returns {string} Profile handle the request is authenticated as
 */
function getProfileHandle(request) {
    return request?.user?.profile?.handle ?? '';
}

/**
 * @param {import('express').Request} request Express request
 * @param {string} id Client-chosen generation id
 * @returns {string}
 */
function getGenerationKey(request, id) {
    return `${getProfileHandle(request)}:${id}`;
}

/**
 * Makes room for a new registration. An over-cap profile gives up its own oldest entries,
 * finished ones first; globally only finished replies are fair game. Another profile's live
 * generation is never discarded to make room - that would let anyone cancel anyone else's
 * model call.
 * @param {string} handle Profile handle of the incoming registration
 * @returns {boolean} Whether a new registration fits the global cap
 */
function trimRegistry(handle) {
    const prefix = `${handle}:`;
    let owned = [...generations.entries()].filter(([key]) => key.startsWith(prefix));
    while (owned.length >= MAX_GENERATIONS_PER_PROFILE) {
        const victim = (owned.find(([, generation]) => generation.evictable) ?? owned.find(([, generation]) => !generation.done) ?? owned[0])[1];
        victim.forceDiscard();
        owned = owned.filter(([, generation]) => generation !== victim);
    }
    while (generations.size >= MAX_GENERATIONS) {
        const oldestFinished = [...generations.values()].find(generation => generation.evictable);
        if (!oldestFinished) {
            return false;
        }
        oldestFinished.forceDiscard();
    }
    return true;
}

/**
 * @param {number} [now] Current time
 */
function sweepGenerations(now = Date.now()) {
    for (const generation of generations.values()) {
        // A reply still waiting for its commit outlives retention; the grace timer is shorter, so
        // this only holds it through a slow commit.
        const expired = generation.done
            ? generation.evictable && now - generation.finishedAt > FINISHED_RETENTION_MS
            : now - generation.lastRequestAt > MAX_LIFETIME_MS;
        if (expired) {
            generation.forceDiscard();
        }
    }
    if (generations.size === 0 && sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
    }
}

/**
 * @param {string} handle Profile handle
 * @param {string} key Registry key
 * @returns {ResumableGeneration|null} The new generation, or null when the registry is full of
 * live replies and the request has to proceed without resume support
 */
function registerGeneration(handle, key) {
    // A flaky connection can make the browser replay a POST whose response never started. That
    // arrives as a second registration of the same id, and without this the superseded generation
    // would keep running upstream with nobody to read it - one client request, two model calls.
    const superseded = generations.get(key);
    if (superseded && !superseded.done) {
        console.info('Superseding an earlier resumable generation for the same id');
        superseded.forceDiscard();
    } else if (superseded?.evictable) {
        superseded.forceDiscard();
    } else if (superseded) {
        // A commit is in flight under this id; let it finish, unregistered.
        generations.delete(key);
    }

    if (!trimRegistry(handle)) {
        console.warn('Too many live resumable generations; serving this request without resume support');
        return null;
    }

    const generation = new ResumableGeneration(key, key.slice(handle.length + 1));
    generations.set(key, generation);
    if (!sweepTimer) {
        sweepTimer = setInterval(sweepGenerations, SWEEP_INTERVAL_MS);
        sweepTimer.unref?.();
    }
    return generation;
}

/**
 * The generation registered for this request, if the client asked for a resumable one.
 * @param {import('express').Request|null|undefined} request Express request
 * @returns {ResumableGeneration|null}
 */
export function getResumableGeneration(request) {
    return request?.resumableGeneration ?? null;
}

/**
 * Mirrors every write to the generation, and keeps writes after the client is gone from throwing.
 * @param {import('express').Response} response Express response
 * @param {ResumableGeneration} generation Generation to mirror into
 */
function attachResponse(response, generation) {
    const write = response.write;
    const end = response.end;

    response.write = function (chunk, encoding, callback) {
        if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
        }
        generation.captureHeaders(this);
        generation.write(chunk, encoding);
        if (this.writableEnded) {
            if (typeof callback === 'function') {
                callback();
            }
            return false;
        }
        try {
            return write.call(this, chunk, encoding, callback);
        } catch (error) {
            console.warn('Resumable generation client write failed:', error?.message ?? error);
            return false;
        }
    };

    response.end = function (chunk, encoding, callback) {
        if (typeof chunk === 'function') {
            callback = chunk;
            chunk = undefined;
            encoding = undefined;
        } else if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
        }
        generation.captureHeaders(this);
        generation.write(chunk, encoding);
        if (this.writableEnded) {
            if (typeof callback === 'function') {
                callback();
            }
            return this;
        }
        generation.end();
        try {
            return end.call(this, chunk, encoding, callback);
        } catch (error) {
            console.warn('Resumable generation client end failed:', error?.message ?? error);
            return this;
        }
    };
}

/**
 * Registers a resumable generation when the request carries the X-Generation-Id header.
 * @param {import('express').Request} request Express request
 * @param {import('express').Response} response Express response
 * @param {import('express').NextFunction} next Next middleware
 */
export function resumableGenerationMiddleware(request, response, next) {
    const id = String(request.get?.(RESUMABLE_GENERATION_HEADER) ?? '');
    if (!GENERATION_ID_PATTERN.test(id)) {
        return next();
    }
    const generation = registerGeneration(getProfileHandle(request), getGenerationKey(request, id));
    if (!generation) {
        return next();
    }
    request.resumableGeneration = generation;
    const plan = request.method === 'POST' && COMMITTABLE_PATHS.has(request.path)
        ? decodeCommitPlan(request.get?.(GENERATION_COMMIT_HEADER))
        : null;
    if (plan && request.user?.directories) {
        generation.attachCommitPlan(plan, request.user);
    }
    attachResponse(response, generation);
    return next();
}

/**
 * @param {import('express').Request} request Express request
 * @returns {ResumableGeneration|null}
 */
function findGeneration(request) {
    const id = request.body?.id;
    if (typeof id !== 'string' || !GENERATION_ID_PATTERN.test(id)) {
        return null;
    }
    return generations.get(getGenerationKey(request, id)) ?? null;
}

/**
 * Runs `onGone` once, when a streamed response ends or its client goes away. Bun (checked with
 * 1.3.12 and 1.3.14) emits no 'close' on the response when the client disconnects; the socket's
 * 'close' fires on both runtimes.
 * @param {import('express').Request} request Express request
 * @param {import('express').Response} response Express response
 * @param {() => void} onGone Cleanup
 */
function whenClientGone(request, response, onGone) {
    const socket = request.socket;
    let isGone = false;
    const gone = () => {
        // Node emits the response's 'close' from inside the socket's, so removing the socket
        // listener here does not stop that emit from calling it too.
        if (isGone) {
            return;
        }
        isGone = true;
        response.off('close', gone);
        response.off('finish', gone);
        socket?.off?.('close', gone);
        onGone();
    };
    response.on('close', gone);
    response.on('finish', gone);
    socket?.on?.('close', gone);
}

export const router = express.Router();

router.post('/resume', async (request, response) => {
    const generation = findGeneration(request);
    if (!generation) {
        return response.sendStatus(404);
    }

    const offset = Number(request.body?.offset ?? 0);
    if (!Number.isInteger(offset) || offset < 0) {
        return response.sendStatus(400);
    }

    // Queued waiters become readers, so they count against the same limit; otherwise a full
    // queue would graduate into rejections after the headers finally arrive.
    if (!generation.headersReady && !generation.done &&
        generation.subscribers.size + generation.headerWaiters.length >= MAX_RESUME_CLIENTS) {
        return response.sendStatus(503);
    }

    const wait = generation.waitForHeaders();
    whenClientGone(request, response, () => wait.cancel());
    await wait.promise;

    if (response.destroyed || response.writableEnded) {
        return;
    }
    if (!generation.headersReady) {
        return response.sendStatus(410);
    }
    if (offset > generation.size) {
        return response.sendStatus(416);
    }
    if (generation.subscribers.size >= MAX_RESUME_CLIENTS) {
        return response.sendStatus(429);
    }

    response.status(200);
    response.setHeader('Cache-Control', 'no-store, no-transform');
    response.setHeader('X-Generation-Status', String(generation.statusCode));
    const statusText = generation.statusMessage.replace(/[^\x20-\x7E]/g, '').slice(0, 200);
    if (statusText) {
        response.setHeader('X-Generation-Status-Text', statusText);
    }
    if (generation.contentType) {
        response.setHeader('Content-Type', generation.contentType);
    }
    response.flushHeaders();

    let unsubscribe = () => undefined;
    unsubscribe = generation.subscribe(offset, {
        onChunk: chunk => {
            if (response.writableEnded || response.destroyed) {
                return;
            }
            response.write(chunk);
            if (response.writableLength > MAX_RESUME_BACKLOG_BYTES) {
                // This reader stopped draining; drop it instead of buffering the reply into RAM.
                unsubscribe();
                response.destroy();
            }
        },
        onEnd: () => {
            if (!response.writableEnded) {
                response.end();
            }
        },
        onFail: () => response.destroy(),
    });
    whenClientGone(request, response, unsubscribe);
});

router.post('/cancel', async (request, response) => {
    const generation = findGeneration(request);
    if (!generation) {
        return response.sendStatus(404);
    }
    if (request.body?.commitPartial === true) {
        generation.stopAndCommit();
    } else {
        await generation.stop();
    }
    return response.sendStatus(204);
});

router.post('/detach', (request, response) => {
    const generation = findGeneration(request);
    if (!generation) {
        return response.sendStatus(404);
    }
    generation.detach();
    return response.sendStatus(204);
});

router.post('/claim', async (request, response) => {
    const generation = findGeneration(request);
    if (!generation) {
        return response.sendStatus(404);
    }
    return response.send({ state: await generation.claim() });
});

/**
 * What became of one reply, for the page load that took the place of the one that asked for it. The page asks again while the
 * reply runs. It does not follow the chat by that, so the reply is still written as soon as it is done.
 */
router.post('/outcome', (request, response) => {
    const generation = findGeneration(request);
    if (!generation?.commit) {
        return response.sendStatus(404);
    }
    return response.send({ isRunning: IN_FLIGHT_COMMIT_STATES.has(generation.commit.state), notification: generation.getNewNotification() });
});

/**
 * @param {ChatWatcher} watcher Page following chats
 * @param {string} chatKey Chat of a generation
 * @returns {boolean} Whether the watcher follows that chat: its own chat, or any chat under its prefix
 */
function watcherMatches(watcher, chatKey) {
    return watcher.chatKeyPrefix ? chatKey.startsWith(watcher.chatKeyPrefix) : watcher.chatKey === chatKey;
}

/**
 * @param {ResumableGeneration} generation Generation with a commit plan
 * @param {GenerationCommit} commit Its commit
 * @returns {object} What a page learns about the generation; a conversation reply also names its conversation and chat
 */
function describePending(generation, commit) {
    const item = { id: generation.id, state: commit.state, kind: commit.plan.kind, reason: commit.reason, page: commit.plan.page };
    return commit.plan.chat.conversation ? { ...item, conversation: commit.plan.chat.conversation, chat: commit.plan.file } : item;
}

/**
 * @param {import('./generation-journal.js').JournalEntry} entry A reply that a restart lost
 * @returns {object} The entry, with the conversation and chat that a conversation reply was for
 */
function describeLost(entry) {
    return { ...entry, state: 'lost', reason: 'server-restart', ...parseConversationChatKey(entry.chatKey) };
}

/**
 * Generations a page following these chats should know about: still running, finished but not yet
 * shown, or lost to a server restart. A finished reply whose page no longer follows the chat is
 * committed now: that page is gone, or is a second tab that will learn it was too late when it claims.
 * @param {ChatWatcher} watcher Page following the chats
 * @returns {object[]}
 */
function collectPending(watcher) {
    const { handle, user, page } = watcher;
    const prefix = `${handle}:`;
    const pending = [];
    for (const [key, generation] of generations) {
        const commit = generation.commit;
        if (!key.startsWith(prefix) || !commit || !watcherMatches(watcher, commit.chatKey)
            || commit.state === 'claimed' || commit.state === 'cancelled'
            || (commit.acknowledged && !IN_FLIGHT_COMMIT_STATES.has(commit.state))) {
            continue;
        }
        if (commit.state === 'waiting' && commit.plan.page !== page && !isPageWatching(handle, commit.chatKey, commit.plan.page)) {
            void generation.runCommit();
        }
        pending.push(describePending(generation, commit));
    }
    const lost = watcher.chatKeyPrefix ? getLostGenerationsByPrefix(user, watcher.chatKeyPrefix) : getLostGenerations(user, watcher.chatKey);
    for (const entry of lost) {
        pending.push(describeLost(entry));
    }
    return pending;
}

/**
 * @typedef {object} ChatWatcher
 * @property {string} handle Profile handle
 * @property {any} user Profile
 * @property {string} chatKey Chat followed; empty for a watcher that follows by prefix
 * @property {string} chatKeyPrefix Every chat whose key starts with this is followed; empty for a watcher of one chat
 * @property {string} page Page load following it
 * @property {() => void} push Sends the current pending list
 * @property {boolean} scheduled A push is queued
 */

/** @type {Set<ChatWatcher>} */
const chatWatchers = new Set();

/**
 * Whether a page load still follows a chat; its reply is then left for it to claim.
 * @param {string} handle Profile handle
 * @param {string} chatKey Chat
 * @param {string} page Page load
 * @returns {boolean}
 */
function isPageWatching(handle, chatKey, page) {
    for (const watcher of chatWatchers) {
        if (watcher.handle === handle && watcherMatches(watcher, chatKey) && watcher.page === page) {
            return true;
        }
    }
    return false;
}

/**
 * @param {string} handle Profile handle
 * @param {string} chatKey Chat
 * @returns {boolean} Whether any page has the chat on screen
 */
function isChatOpen(handle, chatKey) {
    return [...chatWatchers].some(watcher => watcher.handle === handle && watcher.chatKey === chatKey);
}

/**
 * Tells every page following a chat that its generations changed. Changes in one tick share a push.
 * @param {string} handle Profile handle
 * @param {string} chatKey Chat
 */
function notifyChatWatchers(handle, chatKey) {
    for (const watcher of chatWatchers) {
        if (watcher.handle === handle && watcherMatches(watcher, chatKey) && !watcher.scheduled) {
            watcher.scheduled = true;
            setImmediate(() => {
                watcher.scheduled = false;
                if (!chatWatchers.has(watcher)) {
                    return;
                }
                watcher.push();
            });
        }
    }
}

/**
 * Server-sent events with the chat's pending generations: once on connect, then on every change.
 * EventSource reconnects on its own, so a page also hears about replies lost to a restart.
 * With `owner=conversations` the stream follows every conversation chat of the user instead of one
 * chat; each item then names its `conversation` and `chat`.
 * The tabs of a browser share one session, so `account` names the account that the page was loaded for. An old tab of another
 * account hears nothing and does not count as a page that shows the chat. It asks again, because its own account can come back.
 */
router.get('/events', (request, response) => {
    const owner = request.query.owner;
    if (owner !== undefined && owner !== CONVERSATIONS_EVENTS_OWNER) {
        return response.sendStatus(400);
    }
    /** @type {Pick<ChatWatcher, 'chatKey' | 'chatKeyPrefix'>} */
    let followed = { chatKey: '', chatKeyPrefix: CONVERSATION_CHAT_KEY_PREFIX };
    if (owner === undefined) {
        const avatar = typeof request.query.avatar === 'string' ? request.query.avatar : '';
        const group = typeof request.query.group === 'string' ? request.query.group : '';
        const file = typeof request.query.file === 'string' ? request.query.file : '';
        if (!file || (!avatar && !group)) {
            return response.sendStatus(400);
        }
        followed = { chatKey: getCommitChatKey(group ? { group } : { avatar }, file), chatKeyPrefix: '' };
    }
    /** @type {ChatWatcher} */
    const watcher = {
        handle: getProfileHandle(request),
        user: request.user,
        ...followed,
        page: typeof request.query.page === 'string' ? request.query.page : '',
        push: () => {
            if (response.writableEnded || response.destroyed) {
                return;
            }
            response.write(`data: ${JSON.stringify({ pending: collectPending(watcher) })}\n\n`);
        },
        scheduled: false,
    };
    response.status(200).set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
    });
    if (request.query.account && request.query.account !== watcher.handle) {
        return response.end(`retry: ${OTHER_ACCOUNT_RETRY_MS}\n\n`);
    }
    response.flushHeaders();
    chatWatchers.add(watcher);
    if (watcher.chatKey) {
        withdrawNotification(watcher.handle, 'reply-ready', watcher.chatKey);
    }
    watcher.push();
    const keepAlive = setInterval(() => response.write(': keep-alive\n\n'), EVENTS_KEEPALIVE_MS);
    keepAlive.unref?.();
    whenClientGone(request, response, () => {
        clearInterval(keepAlive);
        chatWatchers.delete(watcher);
        // Replies this page left unclaimed can now be committed by the pages still watching. A
        // prefix is also a key that every watcher of that prefix follows.
        notifyChatWatchers(watcher.handle, watcher.chatKeyPrefix || watcher.chatKey);
    });
});

router.post('/acknowledge', (request, response) => {
    const ids = Array.isArray(request.body?.ids) ? request.body.ids.slice(0, MAX_GENERATIONS) : [];
    const valid = ids.filter(id => typeof id === 'string' && GENERATION_ID_PATTERN.test(id));
    for (const id of valid) {
        const generation = generations.get(getGenerationKey(request, id));
        if (generation?.commit) {
            generation.commit.acknowledged = true;
            // A written reply a page has shown stays in the chat, and that page has usually saved over
            // it, so the copy of the whole chat kept to take the commit back is dropped.
            generation.commit.undo = null;
        }
    }
    acknowledgeLostGenerations(request.user, valid);
    return response.sendStatus(204);
});

export const testExports = {
    COMMIT_GRACE_MS,
    FINISHED_RETENTION_MS,
    MAX_LIFETIME_MS,
    MAX_GENERATIONS,
    MAX_GENERATIONS_PER_PROFILE,
    MAX_BUFFER_BYTES,
    MAX_TOTAL_BUFFER_BYTES,
    MAX_RESUME_CLIENTS,
    generations,
    sweepGenerations,
    whenClientGone,
    get totalBufferedBytes() {
        return totalBufferedBytes;
    },
    /**
     * Test seam for simulating a loaded byte budget without allocating hundreds of megabytes.
     * @param {number} value Absolute byte total to pretend is currently buffered
     */
    setTotalBufferedBytes(value) {
        totalBufferedBytes = value;
    },
};
