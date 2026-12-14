/**
 * The assistants that SillyBunny ships, in one list that Home, the Welcome Screen code, Getting Started and Bundled
 * Extras all read.
 *
 * Reisen and Tewi come from the server: it seeds their cards, and the browser only looks for them, so a missing card
 * stays missing until the server puts it back.
 *
 * @typedef {object} AssistantEntry
 * @property {string} id
 * @property {string} name The name that Home and Bundled Extras show.
 * @property {boolean} [home] Whether Home always lists the assistant, even before her card exists.
 * @property {string} [art] Name of the art on Home, and its size key.
 * @property {string} avatarStorageKey Account storage key of the avatar that the user chose for this assistant.
 * @property {string} identityStorageKey Account storage key of the avatar that this assistant's card has now.
 * @property {string} deletedStorageKey Account storage key that marks the card as deleted by the user.
 * @property {string} defaultAvatar The avatar file of the card as it is first named.
 * @property {string} fileName The name of the card file, without the extension.
 * @property {GreetingArt} [greetingArt] The picture that Roleplay chats show above the main greeting of the card.
 * @property {CardFraming} [cardFraming] How Home zooms the card's picture, so that the faces of the assistants have one size and one height in the box.
 */

/**
 * @typedef {object} CardFraming
 * @property {number} zoom The scale of the picture inside the art box, which clips it.
 * @property {string} origin The `transform-origin` of the zoom, which keeps the face in the box.
 */

/**
 * A picture that is only shown, never part of a card or a chat file, so the model never sees it.
 *
 * @typedef {object} GreetingArt
 * @property {string} src The bundled file, served from this origin, with one file pixel per art pixel.
 * @property {string} src2x The same picture with every art pixel drawn as 2 by 2 file pixels.
 * @property {number} width The width of the picture in art pixels.
 * @property {number} height The height of the picture in art pixels.
 */

/** The account storage key of the Welcome Page Assistant, which is the default assistant unless the user chose another. */
export const ASSISTANT_POINTER_KEY = 'assistant';

/** @type {readonly AssistantEntry[]} */
export const ASSISTANTS = Object.freeze([
    {
        id: 'reisen',
        name: 'Reisen',
        home: true,
        art: 'row-reisen',
        avatarStorageKey: ASSISTANT_POINTER_KEY,
        identityStorageKey: 'bundledAssistantReisenIdentityAvatar',
        deletedStorageKey: 'bundledAssistantReisenDeleted',
        defaultAvatar: 'default_AssistantReisen.png',
        fileName: 'default_AssistantReisen',
        cardFraming: Object.freeze({ zoom: 1.25, origin: '50% 31%' }),
        greetingArt: {
            src: '/img/sillybunny/greeting-reisen.webp',
            src2x: '/img/sillybunny/greeting-reisen@2x.webp',
            width: 768,
            height: 512,
        },
    },
    {
        id: 'tewi',
        name: 'Tewi',
        home: true,
        art: 'row-tewi',
        avatarStorageKey: 'bundledAssistantTewiAvatar',
        identityStorageKey: 'bundledAssistantTewiIdentityAvatar',
        deletedStorageKey: 'bundledAssistantTewiDeleted',
        defaultAvatar: 'default_AssistantTewi.png',
        fileName: 'default_AssistantTewi',
        cardFraming: Object.freeze({ zoom: 1.22, origin: '50% 22%' }),
        greetingArt: {
            src: '/img/sillybunny/greeting-tewi.webp',
            src2x: '/img/sillybunny/greeting-tewi@2x.webp',
            width: 768,
            height: 512,
        },
    },
].map(assistant => Object.freeze(assistant)));

/**
 * @param {string} id
 * @returns {AssistantEntry}
 * @throws {Error} When the registry does not list the assistant.
 */
export function getAssistant(id) {
    const assistant = ASSISTANTS.find(candidate => candidate.id === id);
    if (!assistant) {
        throw new Error(`The assistant registry has no assistant "${id}".`);
    }
    return assistant;
}

/** @returns {AssistantEntry[]} The assistants that Home lists, in order. */
export function getHomeAssistants() {
    return ASSISTANTS.filter(assistant => assistant.home === true);
}

/**
 * @param {string} id
 * @returns {readonly string[]} The avatar files that count as the assistant's card.
 */
export function getAssistantAvatars(id) {
    return Object.freeze([getAssistant(id).defaultAvatar]);
}

/** The account storage key that records that the pointer was moved to Reisen. */
export const ASSISTANT_POINTER_MIGRATED_KEY = 'WelcomePage_AssistantPointerMigrated';

/**
 * Moves the Welcome Page Assistant of an account to Reisen, once. Whatever it named is replaced, because it named the
 * Bunny Guide, which earlier versions used as the stand-in for Reisen, or a card of the user, chosen without Reisen
 * among the options. After that the pointer is the account's to change.
 *
 * It waits for Reisen's card: pointing at a card that does not exist would make the pointer stale, and the next start
 * would find the account already migrated.
 * @param {object} options
 * @param {{ getItem: (key: string) => string | null, setItem: (key: string, value: string) => void }} options.storage Account storage.
 * @param {(assistant: AssistantEntry) => string | null | undefined} options.findAvatar
 *   The avatar that the card of the assistant has in the library, or nothing when the library has no such card.
 * @returns {'already-done' | 'waiting' | 'migrated'}
 */
export function migrateAssistantPointer({ storage, findAvatar }) {
    if (storage.getItem(ASSISTANT_POINTER_MIGRATED_KEY) !== null) {
        return 'already-done';
    }
    const avatar = findAvatar(getAssistant('reisen'));
    if (!avatar) {
        return 'waiting';
    }
    // The pointer comes first: a start that stops between the two writes repeats the migration instead of skipping it.
    storage.setItem(ASSISTANT_POINTER_KEY, avatar);
    storage.setItem(ASSISTANT_POINTER_MIGRATED_KEY, 'true');
    return 'migrated';
}

/**
 * The avatar files of the cards that count as SillyBunny's own: the default content (`default/content/index.json`
 * lists Seraphina). Having one of them in the library says nothing about the user having gotten a card of their own.
 *
 * Two more cards stay here as literals, although SillyBunny does not ship them: the Bunny Guide and Nahida. The library
 * of a user who has them still holds their cards, and these must not count as a card of that user's own.
 */
export const BUNDLED_CARD_AVATARS = Object.freeze([
    'default_Seraphina.png',
    'default_SillyBunnyGuide.png',
    'default_AssistantNahida.png',
]);

/**
 * The avatar files of the two bundled assistants, Reisen and Tewi, from the assistant registry. They count as bundled
 * cards, and a chat with one of them picks the matching line for the done row of step 3.
 * @type {Readonly<{ reisen: readonly string[], tewi: readonly string[] }>}
 */
export const ASSISTANT_AVATARS = Object.freeze({ reisen: getAssistantAvatars('reisen'), tewi: getAssistantAvatars('tewi') });

/**
 * @param {string | null | undefined} avatar
 * @param {typeof ASSISTANT_AVATARS} [assistants]
 */
export function isBundledCard(avatar, assistants = ASSISTANT_AVATARS) {
    if (!avatar) {
        return false;
    }
    return BUNDLED_CARD_AVATARS.includes(avatar) || assistants.reisen.includes(avatar) || assistants.tewi.includes(avatar);
}

/**
 * The kind of card that finished the character step.
 * @param {string | null | undefined} avatar
 * @param {typeof ASSISTANT_AVATARS} [assistants]
 * @returns {import('./getting-started.js').CharacterVariant}
 */
export function pickCharacterVariant(avatar, assistants = ASSISTANT_AVATARS) {
    if (avatar && assistants.reisen.includes(avatar)) {
        return 'reisen';
    }
    if (avatar && assistants.tewi.includes(avatar)) {
        return 'tewi';
    }
    return 'other';
}
