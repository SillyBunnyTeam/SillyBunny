/*
 * SillyBunny: the picture of who or what a message is about (`MessageSource`), for a banner, an entry of the notification centre and the
 * card of the open chat. It loads with the first message that names a source.
 */

import { characters, getThumbnailUrl } from '../script.js';
import { getExtensionManifest } from './extensions.js';
import { getGroupAvatarElement, groups } from './group-chats.js';
import { getConversationGroupById } from './sillybunny-conversation/context.js';
import { conversationData } from './sillybunny-conversation/conversation-data-browser.js';

/** The icons of the settings pages, by `SHELL_TARGETS`. */
const PAGE_ICONS = {
    connections: 'fa-plug',
    presets: 'fa-sliders',
    'world-info': 'fa-book-atlas',
    personas: 'fa-face-smile',
    backgrounds: 'fa-panorama',
    extensions: 'fa-cubes',
    server: 'fa-server',
    'data-security': 'fa-database',
    'ui-theme': 'fa-palette',
};
/** The icons of the bundled extensions, by their folder, as on the Extensions page. Another extension has the icon of that page. */
const EXTENSION_ICONS = {
    caption: 'fa-closed-captioning',
    'connection-manager': 'fa-plug',
    expressions: 'fa-face-smile',
    gallery: 'fa-image',
    'guided-generations': 'fa-compass',
    'in-chat-agents': 'fa-robot',
    memory: 'fa-file-lines',
    'quick-image-gen': 'fa-images',
    'quick-reply': 'fa-bolt',
    regex: 'fa-asterisk',
    'stable-diffusion': 'fa-image',
    translate: 'fa-language',
    tts: 'fa-volume-high',
    vectors: 'fa-magnifying-glass',
};

/** @typedef {import('./sillybunny-toast-form.js').MessageSource} MessageSource */

function createIcon(name) {
    const icon = document.createElement('i');
    icon.className = `fa-solid ${name}`;
    return icon;
}

/** An image that cannot be loaded gives its place to a sign. */
function createImage(type, file) {
    const image = document.createElement('img');
    image.src = getThumbnailUrl(type, file);
    image.alt = '';
    image.decoding = 'async';
    image.draggable = false;
    image.addEventListener('error', () => image.replaceWith(createIcon('fa-user')), { once: true });
    return image;
}

/** A custom picture of the group, or the collage of its members. */
function createGroupPicture(group) {
    const picture = group && getGroupAvatarElement(group);
    picture?.removeAttribute('title');
    return picture ?? createIcon('fa-users');
}

/** @param {MessageSource} from @returns {Node} */
function draw(from) {
    if ('conversation' in from) {
        const group = getConversationGroupById(from.conversation, { personaId: null });
        const [avatar = from.avatar] = conversationData.get(from.conversation)?.characters ?? [];
        return group ? createGroupPicture(group) : draw({ avatar });
    }
    if ('avatar' in from) return characters.some(({ avatar }) => avatar === from.avatar) ? createImage('avatar', from.avatar) : createIcon('fa-user');
    if ('persona' in from) return createImage('persona', from.persona);
    if ('group' in from) return createGroupPicture(groups.find(({ id }) => String(id) === String(from.group)));
    if ('page' in from) return createIcon(PAGE_ICONS[from.page] ?? 'fa-gear');
    return createIcon(EXTENSION_ICONS[from.extension] ?? PAGE_ICONS.extensions);
}

/** @param {MessageSource} from @returns {HTMLElement} */
export function createPicture(from) {
    const picture = document.createElement('span');
    picture.className = 'sb-notification-picture';
    picture.setAttribute('aria-hidden', 'true');
    picture.append(draw(from));
    return picture;
}

/** What the user knows a third-party extension by, because all of them have one icon. @param {MessageSource|null|undefined} from */
export function getExtensionName(from) {
    if (!from || !('extension' in from) || !from.extension.startsWith('third-party/')) return '';
    return getExtensionManifest(from.extension)?.display_name ?? from.extension.replace('third-party/', '');
}
