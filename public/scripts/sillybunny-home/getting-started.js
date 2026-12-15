import { t } from '../i18n.js';

/** The account storage key that keeps the progress of Getting Started. */
export const GETTING_STARTED_STORAGE_KEY = 'WelcomePage_GettingStarted';

const STEP_STATUSES = Object.freeze(['done', 'skipped']);
const HIDDEN_REASONS = Object.freeze(['auto', 'account']);
const CHARACTER_VARIANTS = Object.freeze(['reisen', 'tewi', 'other']);

/**
 * @typedef {'done' | 'skipped' | null} StepStatus
 * @typedef {'reisen' | 'tewi' | 'other'} CharacterVariant
 * @typedef {object} GettingStartedSnapshot
 * @property {boolean} hidden
 * @property {'auto' | 'account' | null} hiddenBy Why the tile is hidden: Hide Getting Started on a finished list, or
 *   the default of an account that existed before Getting Started. Only the first one ends when a step is open again.
 * @property {Record<string, StepStatus>} steps
 * @property {CharacterVariant | null} characterVariant The kind of card that finished the character step, which
 *   picks the line of its done row.
 */

/**
 * @param {readonly string[]} stepIds
 * @param {boolean} existingAccount
 * @returns {GettingStartedSnapshot}
 */
function createDefaults(stepIds, existingAccount) {
    return {
        hidden: existingAccount,
        hiddenBy: existingAccount ? 'account' : null,
        steps: Object.fromEntries(stepIds.map(id => [id, null])),
        characterVariant: null,
    };
}

/**
 * @param {string | null | undefined} raw
 * @returns {Record<string, unknown> | null} The parsed object, or null for anything that is not one.
 */
function parseObject(raw) {
    if (typeof raw !== 'string') {
        return null;
    }
    try {
        const value = JSON.parse(raw);
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

/**
 * Reads the stored value. A value that is missing, damaged or only partly valid never throws: each part that is not
 * valid takes the default of the account. A fresh install starts shown. An account that existed before Getting
 * Started (no value, and the first run is over) starts hidden until the user chooses Show Getting Started.
 * @param {object} options
 * @param {string | null | undefined} options.raw What the account storage holds.
 * @param {readonly string[]} options.stepIds
 * @param {boolean} options.firstRun Whether this boot is the first run of a fresh install.
 * @returns {{ snapshot: GettingStartedSnapshot, isNew: boolean }} `isNew` tells that nothing usable was stored, so
 *   the caller has to write the defaults, or a fresh install would look like an old account on the next boot.
 */
export function loadGettingStartedSnapshot({ raw, stepIds, firstRun }) {
    const defaults = createDefaults(stepIds, !firstRun);
    const stored = parseObject(raw);
    if (!stored) {
        return { snapshot: defaults, isNew: true };
    }

    const storedSteps = stored.steps !== null && typeof stored.steps === 'object' ? /** @type {Record<string, unknown>} */ (stored.steps) : {};
    const steps = Object.fromEntries(stepIds.map(id => [id, STEP_STATUSES.includes(/** @type {string} */ (storedSteps[id])) ? storedSteps[id] : null]));
    const hidden = typeof stored.hidden === 'boolean' ? stored.hidden : defaults.hidden;
    const hiddenBy = hidden
        ? (HIDDEN_REASONS.includes(/** @type {string} */ (stored.hiddenBy)) ? stored.hiddenBy : 'account')
        : null;
    const characterVariant = steps.character === 'done' && CHARACTER_VARIANTS.includes(/** @type {string} */ (stored.characterVariant))
        ? stored.characterVariant
        : null;

    return { snapshot: /** @type {GettingStartedSnapshot} */ ({ hidden, hiddenBy, steps, characterVariant }), isNew: false };
}

/**
 * @param {GettingStartedSnapshot} snapshot
 * @returns {string}
 */
export function serializeGettingStartedSnapshot(snapshot) {
    const value = { hidden: snapshot.hidden, steps: snapshot.steps };
    if (snapshot.hiddenBy) {
        value.hiddenBy = snapshot.hiddenBy;
    }
    if (snapshot.characterVariant) {
        value.characterVariant = snapshot.characterVariant;
    }
    return JSON.stringify(value);
}

/**
 * @typedef {object} GettingStartedStep
 * @property {'connect' | 'preset' | 'character' | 'chat'} id
 * @property {string} title
 * @property {boolean} optional
 * @property {() => string} getBody The description of the step while it is open or skipped.
 * @property {() => string} [getDoneLine] The line of the step once it is done. Step 3 has none: its line follows the
 *   kind of card that finished it, which `getStepLine` picks.
 * @property {import('./shell-targets.js').SHELL_TARGETS[number]} target What Show Me opens.
 * @property {string} helpTopic Id of the Help topic that Learn More opens.
 */

/** @returns {GettingStartedStep[]} */
export function getGettingStartedSteps() {
    return [
        {
            id: 'connect',
            title: t`Connect a Model`,
            optional: false,
            getBody: () => t`A model is the AI that writes the replies. You'll need a key from a provider, or a model running on your own computer. I'll mark this off once you've established a connection.`,
            getDoneLine: () => t`We're connected! Your model is ready to write replies whenever you are.`,
            target: 'connections',
            helpTopic: 'connect-to-a-model',
        },
        {
            id: 'preset',
            title: t`Set Up a Preset`,
            optional: true,
            getBody: () => t`A preset shapes how replies are written: their length, writing style, and rules. Of course, you can skip this and stick to the defaults if you'd like - we've provided a few to get you started!`,
            getDoneLine: () => t`Good choice! Your replies follow this preset now, and you can switch any time.`,
            target: 'presets',
            helpTopic: 'choose-a-preset',
        },
        {
            id: 'character',
            title: t`Get a Character Card`,
            optional: false,
            getBody: () => t`A character card holds a character's personality and their written scenario. Feel free to import a card you like, or open a chat with a character you already have, like Tewi or me!`,
            target: 'characters',
            helpTopic: 'add-a-character',
        },
        {
            id: 'chat',
            title: t`Start Chatting`,
            optional: false,
            getBody: () => t`Well done! Now you can send your first message! Roleplay is the traditional way to interact with your character, following their greeting and scenario. Conversation is a direct, messenger-style chat.`,
            getDoneLine: () => t`Your first message is sent! I can't wait to see where your chats go.`,
            target: 'mode-menu',
            helpTopic: 'start-a-chat',
        },
    ];
}

/**
 * One translatable string, so a language can reorder the numbers.
 * @param {number} resolved
 * @param {number} total
 */
export function formatProgress(resolved, total) {
    return t`${resolved} of ${total}`;
}

/**
 * Reisen's art in the Getting Started window: the done pose once every step is resolved, done or skipped.
 * @param {number} resolved
 * @param {number} total
 * @returns {'gs-reisen' | 'gs-reisen-done'}
 */
export function getIntroArtName(resolved, total) {
    return total > 0 && resolved === total ? 'gs-reisen-done' : 'gs-reisen';
}

/**
 * Reisen's line in the Getting Started window: the done line once every step is resolved, done or skipped.
 * @param {number} resolved
 * @param {number} total
 * @returns {string}
 */
export function getIntroLine(resolved, total) {
    return total > 0 && resolved === total
        ? t`You did it! Everything's set up. Start a chat whenever you're ready, and come find me in your Home screen if anything puzzles you.`
        : t`Just follow these four small steps, and you'll be ready for your first chat! I'll show you where everything is.`;
}

/**
 * The line under a step in the Getting Started window: the done line once the step is done, and its description
 * while it is open or skipped. A finished step 3 has three done lines, which follow the kind of card that finished it.
 * @param {GettingStartedStep} step
 * @param {Pick<ReturnType<typeof createGettingStartedState>, 'isDone' | 'getCharacterVariant'>} state
 * @returns {string}
 */
export function getStepLine(step, state) {
    if (!state.isDone(step.id)) {
        return step.getBody();
    }
    if (step.id !== 'character') {
        return step.getDoneLine?.() ?? step.getBody();
    }
    switch (state.getCharacterVariant()) {
        case 'reisen': return t`You picked me? I'll do my very best to help you!`;
        case 'tewi': return t`Gege~ Of course you picked me. Better luck next time, Udonge!`;
        default: return t`Ooh, a good pick! We hope you two get along well.`;
    }
}

/**
 * The state behind the Getting Started tile, the window and the What's Next row. Home reads the state only
 * through this interface. Without `save` it lives in memory only; with it every change is written once.
 *
 * Each step is open, skipped or done, and done is never overwritten: a skipped step that gets its signal becomes
 * done, and Skip does nothing to a done step. Once every step is resolved the state is finished, and it stays shown
 * until the user chooses `hideFinished`. That hide is remembered as `'auto'`, so a step that becomes open again (a
 * step that a later version adds, or one that is un-skipped) brings the tile back. A tile that an existing account
 * starts without stays hidden until `setHidden(false)`, which is what Show Getting Started does.
 * @param {readonly string[]} stepIds
 * @param {object} [options]
 * @param {GettingStartedSnapshot} [options.snapshot] The stored value to start from.
 * @param {(snapshot: GettingStartedSnapshot) => void} [options.save]
 */
export function createGettingStartedState(stepIds, { snapshot, save } = {}) {
    const known = new Set(stepIds);
    /** @type {Map<string, StepStatus>} */
    const statuses = new Map(stepIds.map(id => [id, snapshot?.steps?.[id] ?? null]));
    const listeners = new Set();
    let hidden = snapshot?.hidden ?? false;
    /** @type {'auto' | 'account' | null} */
    let hiddenBy = snapshot?.hiddenBy ?? null;
    /** @type {CharacterVariant | null} */
    let characterVariant = snapshot?.characterVariant ?? null;

    function requireKnown(id) {
        if (!known.has(id)) {
            throw new Error(`Unknown Getting Started step: ${id}`);
        }
    }

    const isDone = (id) => {
        requireKnown(id);
        return statuses.get(id) === 'done';
    };

    function getResolvedCount() {
        return [...known].filter(id => statuses.get(id) !== null).length;
    }

    function getSnapshot() {
        return {
            hidden,
            hiddenBy,
            steps: Object.fromEntries(stepIds.map(id => [id, statuses.get(id) ?? null])),
            characterVariant,
        };
    }

    const isFinished = () => known.size > 0 && getResolvedCount() === known.size;

    /** Shows the tile again when a step is open and the tile was hidden by Hide Getting Started. */
    function followResolvedCount() {
        if (!isFinished() && hidden && hiddenBy === 'auto') {
            hidden = false;
            hiddenBy = null;
        }
    }

    /** One change is one write and one notification, however many of the fields it moved. */
    function commit() {
        save?.(getSnapshot());
        listeners.forEach(listener => listener());
    }

    // A value that was stored as finished and hidden has an open step when a later version adds a step.
    followResolvedCount();

    return {
        getTotal: () => known.size,
        isDone,
        isSkipped(id) {
            requireKnown(id);
            return statuses.get(id) === 'skipped';
        },
        /**
         * Marks a step done, because the app saw what the step asks for. A skipped step becomes done as well.
         * @param {string} id
         * @param {{ variant?: string }} [details] The kind of card, for the character step.
         * @returns {boolean} Whether the step was not done before.
         */
        markDone(id, { variant } = {}) {
            requireKnown(id);
            if (statuses.get(id) === 'done') {
                return false;
            }
            statuses.set(id, 'done');
            if (id === 'character') {
                characterVariant = CHARACTER_VARIANTS.includes(/** @type {any} */ (variant)) ? /** @type {any} */ (variant) : 'other';
            }
            followResolvedCount();
            commit();
            return true;
        },
        setSkipped(id, isSkipped) {
            requireKnown(id);
            const status = statuses.get(id);
            if (status === 'done' || (status === 'skipped') === Boolean(isSkipped)) {
                return;
            }
            statuses.set(id, isSkipped ? 'skipped' : null);
            followResolvedCount();
            commit();
        },
        getResolvedCount,
        /** Whether every step is done or skipped. */
        isFinished,
        getCharacterVariant: () => characterVariant,
        isHidden: () => hidden,
        /**
         * Hides the finished tile, which is what Hide Getting Started does. Nothing happens while a step is open, or
         * when the tile is hidden already.
         * @returns {boolean} Whether the tile was hidden by this call.
         */
        hideFinished() {
            if (!isFinished() || hidden) {
                return false;
            }
            hidden = true;
            hiddenBy = 'auto';
            commit();
            return true;
        },
        setHidden(isHidden) {
            if (hidden === Boolean(isHidden)) {
                return;
            }
            hidden = Boolean(isHidden);
            hiddenBy = hidden ? 'account' : null;
            commit();
        },
        getSnapshot,
        /** Writes the current value, for one that was never stored. */
        persist() {
            save?.(getSnapshot());
        },
        /** @param {() => void} listener @returns {() => void} Stops the listener. */
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

/** @type {ReturnType<typeof createGettingStartedState> | null} */
let sharedState = null;

/**
 * Home renders its panel again after many actions. One state for the page's lifetime keeps the progress
 * across those renders. The boot code installs the stored state before Home first renders; a state that nothing
 * installed lives in memory only.
 */
export function getSharedGettingStartedState() {
    sharedState ??= createGettingStartedState(getGettingStartedSteps().map(step => step.id));
    return sharedState;
}

/**
 * @param {ReturnType<typeof createGettingStartedState>} state The stored state for this account.
 */
export function setSharedGettingStartedState(state) {
    sharedState = state;
}
