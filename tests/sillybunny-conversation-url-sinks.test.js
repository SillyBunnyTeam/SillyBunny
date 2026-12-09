import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';

const conversationDirectory = fileURLToPath(new URL('../public/scripts/sillybunny-conversation/', import.meta.url));

// A value that comes from a message (`extra.image_url`, `extra.media[].url`, `extra.files[].url`) can be any string, and a
// `javascript:` or `data:text/html` address on a link or a picture runs or shows what an author wrote. Such a value reaches
// an element only through `toSafeAttachmentUrl()`. Every other assignment below takes an address that the page makes
// itself: a thumbnail route, a stylesheet, an object URL or a literal.
const OWN_ADDRESSES = new Set([
    'chrome.js|link.href = CONVERSATION_STYLESHEET_HREF',
    'details/avatar-upload.js|image.src = url',
    'details/bulk-actions.js|link.href = url',
    'details/styles.js|link.href = DETAILS_STYLESHEET.href',
    'media.js|fallbackImage.src = default_user_avatar',
    'media.js|image.src = getThumbnailUrl(\'avatar\', participant.avatar) || default_user_avatar',
    'notifications.js|image.src = sourceHref',
    'notifications.js|link.href = sourceHref',
    'notifications.js|link.href = canvas.toDataURL(\'image/png\')',
    'pickers.js|avatarEl.src = activeAvatar ? getThumbnailUrl(\'persona\', activeAvatar) : (default_user_avatar || \'\')',
    'reactions-ui.js|picture.src = getThumbnailUrl(\'avatar\', by)',
    'reply-events-browser.js|link.setAttribute(\'href\', \'javascript:void(0)\')',
    'timeline-render.js|image.src = avatarSrc',
    'timeline-render.js|image.src = getConversationMessageAvatar(message, avatar)',
]);

const SINK = /(?<target>\b[A-Za-z_$][\w$]*)\.(?<property>src|href|poster)\s*=(?!=)\s*(?<value>[^;\n]+);|(?<caller>\b[A-Za-z_$][\w$]*)\.setAttribute\(\s*'(?<attribute>src|href|poster|srcset)'\s*,\s*(?<argument>[^;\n]+)\);/g;

function listSources(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            // The emoji tables are data and hold no code.
            return entry.name === 'data' ? [] : listSources(file);
        }
        return entry.name.endsWith('.js') ? [file] : [];
    });
}

function findSinks(source) {
    const gated = new Set([...source.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*toSafeAttachmentUrl\(/g)].map(match => match[1]));
    return [...source.matchAll(SINK)].map(({ groups }) => ({
        text: groups.target ? `${groups.target}.${groups.property} = ${groups.value.trim()}` : `${groups.caller}.setAttribute('${groups.attribute}', ${groups.argument.trim()})`,
        isGated: Boolean(groups.target) && gated.has(groups.value.trim()),
    }));
}

describe('the elements of Conversation Mode that take an address', () => {
    const found = listSources(conversationDirectory).flatMap((file) => {
        const relative = path.relative(conversationDirectory, file).split(path.sep).join('/');
        return findSinks(readFileSync(file, 'utf8')).map(sink => ({ ...sink, key: `${relative}|${sink.text}` }));
    });

    test('take an address of a message only from toSafeAttachmentUrl(), and any other address from the list of what the page makes itself', () => {
        const unlisted = found.filter(sink => !sink.isGated && !OWN_ADDRESSES.has(sink.key)).map(sink => sink.key);

        expect(unlisted).toEqual([]);
    });

    test('keep that list free of assignments that no longer exist, so that a gone line cannot make room for an unsafe one', () => {
        const keys = new Set(found.map(sink => sink.key));

        expect([...OWN_ADDRESSES].filter(key => !keys.has(key))).toEqual([]);
    });

    test('include the sites that are gated, so that the scan cannot pass by finding nothing', () => {
        expect(found.filter(sink => sink.isGated).length).toBeGreaterThanOrEqual(6);
    });
});
