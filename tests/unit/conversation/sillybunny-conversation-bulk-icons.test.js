import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

// A Font Awesome class that the bundled stylesheet does not define draws nothing, and an icon-only button (the action bar on a
// phone) is then an empty button. This reads the icons that every file of Conversation Mode names and looks each one up in
// the stylesheet.
const MODE_DIRECTORY = fileURLToPath(new URL('../../../public/scripts/sillybunny-conversation/', import.meta.url));
const FONT_AWESOME = readFileSync(new URL('../../../public/css/fontawesome.min.css', import.meta.url), 'utf8');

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

function iconsNamedIn(source) {
    const names = new Set();
    for (const pattern of [/fa-solid fa-([a-z0-9-]+)/g, /\bicon\('([a-z0-9-]+)'\)/g, /createMenuItem\('[^']+',\s*'([a-z0-9-]+)'/g, /SELECT_ITEM = \['[^']+', '([a-z0-9-]+)'\]/g, /createIconButton\([^,]+,\s*'([a-z0-9-]+)'/g]) {
        for (const match of source.matchAll(pattern)) {
            names.add(match[1]);
        }
    }
    return [...names];
}

const named = listSources(MODE_DIRECTORY).map(file => ({ file: path.relative(MODE_DIRECTORY, file).split(path.sep).join('/'), names: iconsNamedIn(readFileSync(file, 'utf8')) }));

describe('Conversation Mode: the icons that a button or a menu item names are in the bundled font', () => {
    test('no file of the mode names an icon that the font lacks', () => {
        const missing = named.flatMap(({ file, names }) => names.filter(name => !FONT_AWESOME.includes(`.fa-${name}`)).map(name => `${file}: fa-${name}`));

        expect(missing).toEqual([]);
    });

    test('the scan reads the icons of the bulk actions and of the other files, so that a pattern that stops matching shows up here', () => {
        const bulk = ['details/pages/chats.js', 'details/pages/shared.js', 'details/bulk-selection.js', 'details/window.js'];

        for (const file of bulk) {
            expect(named.find(item => item.file === file)?.names.length).toBeGreaterThan(0);
        }
        expect(named.filter(item => !item.file.startsWith('details/') && item.names.length > 0).length).toBeGreaterThan(5);
        expect(named.length).toBeGreaterThan(80);
    });
});
