import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXTENSIONS = fileURLToPath(new URL('../../../public/scripts/extensions/', import.meta.url));

/**
 * What a bundled extension fixes over the page. Each one is a surface that the user opened, or a part of a layout. Progress and messages are
 * none of these: they go through `toastr`, `raiseNotice()` or `showRunningWork()`, which end with the work (#1287), and the notification
 * centre shows them (`docs/DIALOGS.md` § The Notification Centre).
 */
const FIXED_SURFACES = [
    'expressions/style.css: body.waifuMode #visual-novel-wrapper', // the sprites of Visual Novel mode
    'in-chat-agents/style.css: .ica--tpanel-handle', // the handle of the companion panel
    'quick-image-gen/style.css: .qig-palette-preset-menu', // a menu
    'quick-image-gen/style.css: .qig-popup', // dialogs
    'quick-image-gen/style.css: dialog.qig-native-review', // the review of a prompt
    'quick-reply/style.css: .ctx-blocker', // behind a context menu
    'quick-reply/style.css: dialog.popup.sb-dialog--window:where(.sb-qr-modal-editor-popup):not(#qr--modalEditor).sb-qr-modal-editor-executing.sb-qr-modal-editor-minimized', // the editor of a script that runs
];

/** The sheets of the bundled extensions, without libraries. A fixed style in code is not looked for, because most are hidden helpers that copy or measure. */
const sheets = readdirSync(EXTENSIONS, { recursive: true, encoding: 'utf8' })
    .map(file => file.split(path.sep).join('/'))
    .filter(file => file.endsWith('.css') && !/^third-party\/|(?:^|\/)(?:lib|node_modules)\/|\.min\./.test(file));

/** @returns {string[]} The selectors of a sheet whose rule is fixed to the window. */
function fixedSelectors(css) {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g);
    return [...rules].filter(([, , declarations]) => /(?:^|[;\s])position\s*:\s*fixed/.test(declarations)).map(([, selector]) => selector.replace(/\s+/g, ' ').trim());
}

describe('the surfaces that a bundled extension fixes over the page', () => {
    test('a rule is found in a sheet, also inside a query and beside a comment', () => {
        expect(fixedSelectors('.a { color: red; } /* .b { position: fixed; } */ @media (width < 1px) { .c,\n.d { top: 0; position:fixed } } .e { position: sticky; }')).toEqual(['.c, .d']);
    });

    test('are the known ones, so that no extension draws a status of its own there', () => {
        const found = sheets.flatMap(file => fixedSelectors(readFileSync(path.join(EXTENSIONS, file), 'utf8')).map(selector => `${file}: ${selector}`));
        expect([...new Set(found)].sort()).toEqual([...FIXED_SURFACES].sort());
    });
});
