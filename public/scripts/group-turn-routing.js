/**
 * SillyBunny: lets one extension at a time plan which members answer ordinary user messages in the open group chat.
 * Extensions reach it as getContext().groupTurnRouting (version 1):
 *
 * - `acquire({ ownerId, groupId, chatId, plan, onEvent })` grants a lease on the open group chat, or null. The lease
 *   offers `isCurrent()`, `release(reason)` and `cancel(reason)`. It ends when its owner releases it, and is revoked
 *   (event `revoked`) when the open chat, group or reply strategy changes.
 * - Only ordinary user messages are routed. Forced speakers, the speaker bar pick, swipes, Continue, Regenerate,
 *   Impersonate, quiet and auto-mode generations never ask the owner. Routing comes before native name and
 *   whole-group addressing; the plan request reports what native addressing detected so the owner can honour it.
 * - Event order for a routed message: `turn-started`; the user message is shown and saved; `plan(request)` runs;
 *   `acknowledged`; then `reply-started` and `reply-completed` for each planned reply; `finished`. A turn whose user
 *   message was not saved ends `failed` without asking for a plan.
 * - `plan(request)` gets `{ requestId, turnId, groupId, chatId, chat, text, addressed }`. `chat` is the open chat and
 *   already ends with the saved send (the user message, or a system line for a bias-only send); `text` is the
 *   composer text. `addressed` is `{ avatar, wholeGroup }`: the enabled member native addressing would answer with
 *   ('' for none), and whether native would answer with every enabled member. Return `{ avatars, isCurrent? }` with
 *   unique enabled-member avatars in reply order (an empty list writes no replies), or null to let native routing
 *   answer. Invalid plans, and plans naming a member whose model can call tools, fall back to native routing
 *   (`finished` with status `declined`).
 *
 * The module also owns the group speaker bar, its speaker pick, and group greeting seeding through
 * `getGroupEnabledMembers()` and `createGroupSpeakerControls()`.
 */

/**
 * @typedef {object} GroupTurnRoutingScope
 * @property {string} groupId Open group
 * @property {string} chatId Open chat of that group
 * @property {number} strategy The group's reply strategy
 * @property {object[]} chat Messages of the open chat
 */

/**
 * @typedef {NonNullable<ReturnType<ReturnType<typeof createGroupTurnRouting>['startTurn']>>} GroupRoutedTurn
 */

const defaultReasons = {
    declined: 'Native routing answered this message.',
    cancelled: 'The turn was stopped.',
    failed: 'A planned reply was not saved.',
};

/**
 * Whether a routed member's reply made it into the chat.
 * @param {object[]} newMessages Messages added to the chat since the reply began
 * @param {string} avatar Member who was asked to reply
 * @param {boolean} aborted Whether Stop cut the reply short
 * @returns {'success'|'failed'|'cancelled'}
 */
export function getRoutedReplyStatus(newMessages, avatar, aborted) {
    if (aborted) return 'cancelled';
    return newMessages.some(message => !message.is_user && message.original_avatar === avatar) ? 'success' : 'failed';
}

/**
 * @param {object} options
 * @param {() => GroupTurnRoutingScope|null} options.getScope The open group chat, or null when none is open
 */
export function createGroupTurnRouting({ getScope }) {
    let lease = null;
    let turn = null;
    let turnCount = 0;

    function deliver(owner, event) {
        const { onEvent } = owner;
        try {
            onEvent(event);
        } catch (error) {
            console.warn(`Group turn routing owner ${owner.ownerId} failed to handle ${event.type}`, error);
        }
    }

    function getScopeChange(owner) {
        const scope = getScope();
        if (!scope) return 'The group chat was closed.';
        if (String(scope.groupId) !== String(owner.groupId)) return 'Another group was opened.';
        if (String(scope.chatId) !== String(owner.chatId)) return 'Another chat was opened.';
        if (scope.strategy !== owner.strategy) return 'The group reply strategy changed.';
        return '';
    }

    function endLease(owner, reason) {
        if (lease === owner) lease = null;
        if (turn?.owner === owner && !turn.cancelReason) turn.cancelReason = reason;
    }

    /**
     * Revokes the lease once the open chat, group or reply strategy no longer matches it.
     */
    function refresh() {
        const owner = lease;
        const reason = owner ? getScopeChange(owner) : '';
        if (reason) {
            endLease(owner, reason);
            deliver(owner, { type: 'revoked', reason });
        }
    }

    function acquire(options) {
        const { ownerId, groupId, chatId, plan, onEvent } = options ?? {};
        if (typeof ownerId !== 'string' || !ownerId || typeof plan !== 'function' || typeof onEvent !== 'function') {
            throw new TypeError('A routing lease needs an ownerId, a plan function and an onEvent function.');
        }

        refresh();
        const scope = getScope();
        if (lease || !scope || scope.chatId == null
            || String(groupId) !== String(scope.groupId) || String(chatId) !== String(scope.chatId)) {
            return null;
        }

        // The owner's own ids go back to it in each plan request, so it can compare them exactly.
        const owner = { ownerId, groupId, chatId, strategy: scope.strategy, plan, onEvent };
        lease = owner;
        return Object.freeze({
            isCurrent: () => lease === owner && !getScopeChange(owner),
            release: reason => endLease(owner, String(reason || 'The routing owner released the lease.')),
            cancel: reason => {
                if (turn?.owner === owner && !turn.cancelReason) {
                    turn.cancelReason = String(reason || 'The routing owner cancelled the turn.');
                }
            },
        });
    }

    /**
     * Starts a routed turn for an ordinary user message when a lease is current.
     * @param {object} options
     * @param {number|string} options.turnId Group generation id, also stored on the turn's replies
     * @param {string} options.text The user's message
     */
    function startTurn({ turnId, text }) {
        refresh();
        const owner = lease;
        if (!owner) return null;

        const requestId = `group-turn-${++turnCount}`;
        const current = { owner, cancelReason: '', isPlanCurrent: null, reply: '', finished: false };
        const send = (type, details = {}) => deliver(owner, { type, requestId, turnId, ...details });
        turn = current;

        function finish(status, reason = '') {
            if (current.finished) return;
            current.finished = true;
            if (turn === current) turn = null;
            if (current.reply) {
                send('reply-completed', { avatar: current.reply, status: status === 'success' ? 'failed' : status });
                current.reply = '';
            }
            const fallback = status === 'cancelled' ? current.cancelReason || defaultReasons.cancelled : defaultReasons[status];
            send('finished', { status, reason: String(reason || fallback || '') });
        }

        function stopIfEnded() {
            refresh();
            if (!current.cancelReason && current.isPlanCurrent) {
                let isPlanCurrent = false;
                try {
                    isPlanCurrent = current.isPlanCurrent() === true;
                } catch (error) {
                    console.warn(`Group turn routing owner ${owner.ownerId} failed to check its plan`, error);
                }
                if (!isPlanCurrent) current.cancelReason = 'The routing plan is no longer current.';
            }
            if (current.cancelReason) finish('cancelled');
            return current.finished;
        }

        /**
         * Asks the owner who answers. Null hands the message back to native routing.
         * @param {(avatar: string) => number} resolveMember Character id of an enabled group member, or -1
         * @param {{ avatar?: string, wholeGroup?: boolean }} [addressed] What native addressing detected
         * @returns {number[]|null} Character ids in reply order
         */
        function plan(resolveMember, addressed) {
            if (current.finished || current.isPlanCurrent || stopIfEnded()) return null;

            let result = null;
            try {
                result = owner.plan({
                    requestId, turnId, groupId: owner.groupId, chatId: owner.chatId, chat: getScope()?.chat, text,
                    addressed: { avatar: String(addressed?.avatar || ''), wholeGroup: Boolean(addressed?.wholeGroup) },
                });
            } catch (error) {
                console.warn(`Group turn routing owner ${owner.ownerId} failed to plan a turn`, error);
            }

            const avatars = Array.isArray(result?.avatars) ? result.avatars : null;
            const members = avatars?.map(avatar => typeof avatar === 'string' ? resolveMember(avatar) : -1);
            if (!members || members.includes(-1) || new Set(avatars).size !== avatars.length) {
                finish('declined');
                return null;
            }

            current.isPlanCurrent = typeof result.isCurrent === 'function' ? result.isCurrent : () => true;
            return members;
        }

        function acknowledge() {
            if (!current.finished && current.isPlanCurrent) send('acknowledged');
        }

        send('turn-started');
        return {
            plan,
            acknowledge,
            /**
             * Plans the turn once the host has shown the user message: checks the save, loads the members' cards,
             * asks the owner, checks the planned members' tool calling and acknowledges the message.
             * @param {object} options
             * @param {boolean} options.saved Whether the user message was saved
             * @param {() => Promise<unknown>} options.loadMembers Loads the group members' cards in full
             * @param {(avatar: string) => number} options.resolveMember Character id of an enabled group member, or -1
             * @param {{ avatar?: string, wholeGroup?: boolean }} options.addressed What native addressing detected
             * @param {(chId: number) => Promise<boolean>|boolean} options.canCallTools Whether a member's reply could call tools
             * @returns {Promise<number[]|null>} Character ids in reply order (empty when the message was not saved), or null for native routing
             */
            async prepare({ saved, loadMembers, resolveMember, addressed, canCallTools }) {
                if (!saved) {
                    finish('failed', 'Your message was not saved.');
                    return [];
                }

                // The owner plans against the loaded cards, so load them in full now rather than swap them in mid-turn.
                try {
                    await loadMembers();
                } catch (error) {
                    finish('failed', 'The group members could not be loaded.');
                    throw error;
                }

                const members = plan(resolveMember, addressed);
                if (!members) return null;

                // Tool calls add messages and generations that a routed turn cannot account for.
                for (const chId of members) {
                    if (await canCallTools(chId)) {
                        finish('declined', 'Routed replies need tool calling turned off.');
                        return null;
                    }
                }

                acknowledge();
                return members;
            },
            /**
             * @returns {boolean} False when the turn was cancelled, its lease ended or its plan went stale
             */
            startReply(avatar) {
                if (current.finished || !current.isPlanCurrent || stopIfEnded()) return false;
                current.reply = avatar;
                send('reply-started', { avatar });
                return true;
            },
            /**
             * @param {string} avatar
             * @param {'success'|'failed'|'cancelled'} status
             * @returns {boolean} Whether the turn goes on to the next reply
             */
            finishReply(avatar, status) {
                if (current.finished || current.reply !== avatar) return false;
                current.reply = '';
                send('reply-completed', { avatar, status });
                if (status !== 'success') finish(status);
                return !current.finished;
            },
            finish,
        };
    }

    return { api: Object.freeze({ version: 1, acquire }), startTurn, refresh };
}

const GROUP_SPEAKER_CONTROLS_HIDDEN_KEY = 'GroupSpeakerControlsHidden';

const defaultTemplateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);

/**
 * Returns an empty array when the group or its member list is missing.
 * @param {object|null|undefined} group Group record
 * @returns {string[]} Enabled member avatar ids
 */
export function getGroupEnabledMembers(group) {
    if (!group || !Array.isArray(group.members)) {
        return [];
    }

    return group.members.filter(member => !group.disabled_members?.includes(member));
}

/**
 * Owns the group speaker bar pick, bar visibility, typing indicator, click actions, and group greeting seeding.
 * Callers inject browser dependencies via getters and callbacks so upstream-origin files stay thin and tests run without globals.
 * @param {object} deps
 * @param {() => string|null|undefined} deps.getSelectedGroupId Active group id
 * @param {() => object|null|undefined} deps.getOpenGroup Active group record, or null when none is open
 * @param {() => object[]} deps.getCharacters Loaded characters array
 * @param {() => object[]} deps.getChat Open chat messages array
 * @param {() => number} deps.getChatGeneration Current chat load generation counter
 * @param {(avatarId: string) => string} deps.getThumbnailUrl Resolves an avatar thumbnail URL
 * @param {() => string} deps.getMessageTimeStamp Produces a message send timestamp
 * @param {(text: string) => string} deps.formatGreeting Applies AI-output regex formatting to greeting text
 * @param {(eventKey: 'GROUP_SPEAKER_SELECTION_CHANGED'|'CHARACTER_FIRST_MESSAGE_SELECTED'|'MESSAGE_RECEIVED'|'CHARACTER_MESSAGE_RENDERED', ...args: any[]) => any} deps.emitEvent Emits an app event by key
 * @param {() => { getItem: (key: string) => string|null, setItem: (key: string, value: string) => void }} deps.getStorage Returns persistent UI storage
 * @param {(groupId: string) => Promise<any>} deps.saveGroupChat Saves the open group chat
 * @param {() => Promise<any>} deps.printMessages Renders the open chat messages
 * @param {(chid: number) => any} deps.generateForMember Starts a forced-speaker reply for a character id
 * @param {(strings: TemplateStringsArray, ...values: any[]) => string} [deps.t] Localization template tag
 * @param {{ warning: (message: string) => any }} [deps.toastr] Toast notifier override; defaults to `globalThis.toastr`
 * @param {any} [deps.$] jQuery override; defaults to `globalThis.$`
 */
export function createGroupSpeakerControls(deps) {
    const {
        getSelectedGroupId,
        getOpenGroup,
        getCharacters,
        getChat,
        getChatGeneration,
        getThumbnailUrl,
        getMessageTimeStamp,
        formatGreeting,
        emitEvent,
        getStorage,
        saveGroupChat,
        printMessages,
        generateForMember,
    } = deps;
    const t = deps.t ?? defaultTemplateTag;
    const getJQuery = () => deps.$ ?? globalThis.$;
    const getToastr = () => deps.toastr ?? globalThis.toastr;

    let selectedAvatar = '';
    let initialized = false;
    let activeTypingName = '';
    let avatarRenderKey = '';
    let addingSelectedGreeting = false;

    function getCharacterId(avatarId) {
        return getCharacters().findIndex(character => character.avatar === avatarId);
    }

    function changeSelection(avatar) {
        if (selectedAvatar === avatar) {
            return;
        }

        selectedAvatar = avatar;
        emitEvent('GROUP_SPEAKER_SELECTION_CHANGED', avatar);
    }

    function isHidden() {
        return getStorage().getItem(GROUP_SPEAKER_CONTROLS_HIDDEN_KEY) === 'true';
    }

    function setHidden(hidden) {
        getStorage().setItem(GROUP_SPEAKER_CONTROLS_HIDDEN_KEY, String(Boolean(hidden)));
        update();
    }

    function clearSelection(expectedAvatar) {
        if (expectedAvatar !== undefined && selectedAvatar !== expectedAvatar) {
            return;
        }

        // Unhighlight before emitting because a listener of the change event may pick the next speaker synchronously.
        const $ = getJQuery();
        if ($) {
            $('#group_speaker_controls .group_speaker_avatar').removeClass('selected').attr('aria-pressed', 'false');
        }
        changeSelection('');
    }

    function setTyping(characterName = '') {
        const nextTypingName = String(characterName || '');
        activeTypingName = nextTypingName;
        const $ = getJQuery();
        if (!$) {
            return;
        }

        const indicator = $('#group_typing_indicator');
        if (!indicator.length) {
            return;
        }

        indicator.text(activeTypingName ? `${activeTypingName} is typing...` : '');
        indicator.toggleClass('displayNone', !activeTypingName);
        $('#group_speaker_controls').toggleClass('is-typing', Boolean(activeTypingName));
    }

    function update() {
        const $ = getJQuery();
        const container = $?.('#group_speaker_controls');
        if (!container?.length) {
            return;
        }

        const group = getOpenGroup();
        const members = getGroupEnabledMembers(group);
        const isAvailable = Boolean(group) && members.length > 0;
        const hidden = isHidden();
        container.toggleClass('displayNone', !isAvailable || hidden);
        // The wand entry mounts after this runs, so toggle a body class instead. Key it on the hidden flag alone so the restore entry stays reachable.
        if (typeof document !== 'undefined' && document.body) {
            document.body.classList.toggle('groupSpeakerControlsHidden', hidden);
        }
        if (!isAvailable) {
            clearSelection();
            setTyping('');
            avatarRenderKey = '';
            return;
        }

        // Drop a pick from another group or a muted member because that member can no longer answer here.
        if (selectedAvatar && !members.includes(selectedAvatar)) {
            changeSelection('');
        }
        // Re-read after clearing because a listener of the change event may have picked another member.
        const currentSelected = selectedAvatar;

        const nextRenderKey = JSON.stringify({
            groupId: group.id,
            members,
        });
        if (nextRenderKey !== avatarRenderKey) {
            avatarRenderKey = nextRenderKey;
            const avatarList = container.find('.group_speaker_list').empty();
            const characters = getCharacters();
            for (const avatarId of members) {
                const character = characters.find(x => x.avatar === avatarId);
                if (!character) {
                    continue;
                }

                const item = $('<button type="button" class="group_speaker_avatar"></button>');
                item.attr('title', `${character.name}: Speak Next / Now`);
                item.attr('data-avatar', avatarId);
                item.toggleClass('selected', avatarId === currentSelected);
                // Mirror selection in aria-pressed so assistive technology does not depend on visual styling alone.
                item.attr('aria-pressed', String(avatarId === currentSelected));
                item.append($('<img alt="">').attr({
                    src: getThumbnailUrl(avatarId),
                    loading: 'lazy',
                    decoding: 'async',
                }));
                item.append($('<span></span>').text(character.name));
                avatarList.append(item);
            }
        }

        container.find('.group_speaker_avatar').each(function () {
            const avatarId = String($(this).data('avatar') || '');
            $(this).toggleClass('selected', avatarId === currentSelected);
            $(this).attr('aria-pressed', String(avatarId === currentSelected));
        });
    }

    function setSelectedAvatar(avatarId) {
        if (typeof avatarId !== 'string') {
            return false;
        }

        if (avatarId && (!getGroupEnabledMembers(getOpenGroup()).includes(avatarId) || getCharacterId(avatarId) === -1)) {
            return false;
        }

        changeSelection(avatarId);
        update();
        return true;
    }

    function getSelectedChid(group) {
        if (!selectedAvatar) {
            return -1;
        }

        if (!getGroupEnabledMembers(group).includes(selectedAvatar)) {
            changeSelection('');
            return -1;
        }

        return getCharacterId(selectedAvatar);
    }

    function buildGreetingMessage(avatarId) {
        const character = getCharacters()[getCharacterId(avatarId)];
        if (!character) {
            return null;
        }

        const firstMes = character.first_mes || '';
        const alternateGreetings = character.data?.alternate_greetings;
        const message = {
            name: character.name,
            is_user: false,
            is_system: false,
            force_avatar: getThumbnailUrl(character.avatar),
            original_avatar: character.avatar,
            send_date: getMessageTimeStamp(),
            mes: formatGreeting(firstMes),
            extra: {},
        };

        if (Array.isArray(alternateGreetings) && alternateGreetings.length > 0) {
            const swipes = [message.mes, ...(alternateGreetings.map(greeting => formatGreeting(greeting)))];

            if (!message.mes) {
                swipes.shift();
                message.mes = swipes[0];
            }

            message.swipe_id = 0;
            message.swipes = swipes;
            message.swipe_info = swipes.map(() => ({
                send_date: message.send_date,
                gen_started: void 0,
                gen_finished: void 0,
                extra: {},
            }));
        }

        return message;
    }

    async function applyFirstMessageSelectedEvent(message, avatarId) {
        const eventArgs = { input: message.mes, output: '', character: getCharacters()[getCharacterId(avatarId)] };
        await emitEvent('CHARACTER_FIRST_MESSAGE_SELECTED', eventArgs);
        if (eventArgs.output) {
            // Run the AI-output regex pass here so extension-supplied greetings get the same formatting as card greetings.
            const output = formatGreeting(eventArgs.output);
            message.mes = output;
            if (Array.isArray(message.swipes)) {
                message.swipes[0] = output;
            }
        }
    }

    /**
     * Captures the open group and chat generation so a greeting held open by an extension is dropped when the user switches chats.
     * @returns {() => boolean}
     */
    function captureGreetingTarget() {
        const groupId = getSelectedGroupId();
        const generation = getChatGeneration();
        return () => getSelectedGroupId() === groupId && getChatGeneration() === generation;
    }

    async function getGreetingMember(group, preferredAvatar = '', isTargetOpen = () => true) {
        const members = getGroupEnabledMembers(group);
        const orderedMembers = members.includes(preferredAvatar)
            ? [preferredAvatar, ...members.filter(avatarId => avatarId !== preferredAvatar)]
            : members;

        for (const avatarId of orderedMembers) {
            if (!isTargetOpen()) {
                return null;
            }
            const message = buildGreetingMessage(avatarId);
            if (!message) {
                continue;
            }
            await applyFirstMessageSelectedEvent(message, avatarId);
            if (!isTargetOpen()) {
                return null;
            }
            if (message.mes) {
                return { avatarId, message };
            }
        }

        return null;
    }

    async function emitGreetingMessageEvents(messageId) {
        await emitEvent('MESSAGE_RECEIVED', messageId, 'first_message');
        await emitEvent('CHARACTER_MESSAGE_RENDERED', messageId, 'first_message');
    }

    /**
     * Picks and appends the opening greeting of a fresh group chat, preferring the selected speaker.
     * Returns `aborted: true` when the open group or chat generation changed while an extension held the event.
     * @param {object} group Open group
     * @returns {Promise<{ aborted: boolean, messageId: number, emitEvents: () => Promise<void> }>}
     */
    async function seedFreshGreeting(group) {
        const isTargetOpen = captureGreetingTarget();
        const greeting = await getGreetingMember(group, selectedAvatar, isTargetOpen);
        if (!isTargetOpen()) {
            return { aborted: true, messageId: -1, emitEvents: async () => {} };
        }
        if (!greeting) {
            return { aborted: false, messageId: -1, emitEvents: async () => {} };
        }

        const chat = getChat();
        const messageId = chat.length;
        chat.push(greeting.message);
        return {
            aborted: false,
            messageId,
            emitEvents: () => emitGreetingMessageEvents(messageId),
        };
    }

    async function addSelectedGreeting() {
        if (addingSelectedGreeting) {
            return;
        }

        const toastr = getToastr();
        const groupId = getSelectedGroupId();
        const speakerAvatar = selectedAvatar;
        if (!groupId || !speakerAvatar) {
            toastr?.warning(t`Pick a group member first`);
            return;
        }

        const group = getOpenGroup();
        if (!getGroupEnabledMembers(group).includes(speakerAvatar)) {
            changeSelection('');
            update();
            toastr?.warning(t`Pick a group member first`);
            return;
        }

        addingSelectedGreeting = true;
        try {
            const isTargetOpen = captureGreetingTarget();
            const message = buildGreetingMessage(speakerAvatar);
            if (message) {
                await applyFirstMessageSelectedEvent(message, speakerAvatar);
            }
            if (!isTargetOpen()) {
                return;
            }
            if (!message?.mes) {
                toastr?.warning(t`Selected group member has no greeting`);
                return;
            }

            const chat = getChat();
            const messageId = chat.length;
            chat.push(message);
            await saveGroupChat(groupId);
            await printMessages();
            await emitGreetingMessageEvents(messageId);
        } finally {
            addingSelectedGreeting = false;
        }
    }

    function init() {
        if (initialized) {
            return;
        }

        const $ = getJQuery();
        if (!$) {
            return;
        }

        initialized = true;
        const container = $('#group_speaker_controls');
        container.on('click', '.group_speaker_avatar', async function (event) {
            const avatarId = String($(this).data('avatar') || '');
            const alreadySelected = selectedAvatar === avatarId;
            changeSelection(alreadySelected ? '' : avatarId);
            update();

            if (event.shiftKey && getSelectedGroupId()) {
                const chid = getCharacterId(avatarId);
                if (chid !== -1) {
                    generateForMember(chid);
                }
            }
        });

        container.on('click', '#group_speaker_now', async function () {
            const toastr = getToastr();
            if (!getSelectedGroupId() || !selectedAvatar) {
                toastr?.warning(t`Pick a group member first`);
                return;
            }

            const chid = getCharacterId(selectedAvatar);
            if (chid !== -1) {
                generateForMember(chid);
            }
        });

        container.on('click', '#group_add_greeting', addSelectedGreeting);
        container.on('click', '#group_speaker_hide', () => setHidden(true));
        $(document).on('click', '#wand_group_speaker_controls', () => setHidden(false));
    }

    return {
        init,
        update,
        getSelectedAvatar: () => selectedAvatar,
        setSelectedAvatar,
        getSelectedChid,
        clearSelection,
        setTyping,
        seedFreshGreeting,
    };
}
