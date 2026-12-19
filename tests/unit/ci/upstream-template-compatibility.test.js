/** @jest-environment jsdom */
import { describe, expect, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const UPSTREAM_REF = 'refs/remotes/upstream/release';
const fixtureUrl = new URL('../../support/fixtures/upstream-template-attributes.json', import.meta.url);
const templates = [
    'public/scripts/templates/dataMaidCategory.html',
    'public/scripts/templates/dataMaidDialog.html',
    'public/scripts/extensions/regex/debugger.html',
];

// Classes that a template drops on purpose. Scan is a label-only button (DESIGN.md, Buttons, Content), so its cog icon and
// the classes of that icon are gone; no upstream code reads the icon. The scan wait draws the shared spinner, which
// data-maid-dialog.js builds, so the spinning glyph and its classes are gone too. Scan sits in the header bar as a raised
// button, and data-maid-dialog.js builds the warning banner, so the flat button class and the banner class are gone.
// A Data Maid category is an expander row of one boxed list: the drawer classes, its chevron glyphs, the group header
// classes and the row wrapper are gone, and the toggle is named by all its visible content, so its own label is gone. No
// upstream code reads the drawer of a category; the global drawer handler was the only reader.
const REMOVED_ON_PURPOSE = {
    'public/scripts/templates/dataMaidDialog.html': { classes: ['fa', 'fa-cog', 'fa-solid', 'fa-spinner', 'fa-spin', 'fa-3x', 'sb-header-icon-button', 'sb-banner'] },
    'public/scripts/templates/dataMaidCategory.html': {
        classes: [
            'inline-drawer', 'inline-drawer-toggle', 'inline-drawer-header', 'inline-drawer-icon', 'inline-drawer-content', 'up', 'down',
            'fa-circle-chevron-up', 'fa-circle-chevron-down', 'flex-container', 'sb-editor-section', 'sb-drawer-child-toggle',
            'ds-pref-group', 'ds-pref-group-header', 'ds-pref-group-heading', 'ds-pref-group-subtitle', 'dataMaidCategoryRows',
        ],
        i18n: ['[aria-label]Show or Hide Files', '[title]Show or Hide Files'],
    },
};

function templateAttributes(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const elements = [...template.content.querySelectorAll('*')];
    return {
        classes: new Set(elements.flatMap(element => [...element.classList])),
        ids: new Set(elements.map(element => element.id).filter(Boolean)),
        i18n: new Set(elements.flatMap(element => (element.getAttribute('data-i18n') ?? '').split(';').filter(Boolean))),
    };
}

function upstreamRefExists() {
    try {
        execFileSync('git', ['cat-file', '-e', `${UPSTREAM_REF}:${templates[0]}`], { cwd: repositoryRoot, stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

/** The classes, ids and translation keys of each template as upstream SillyTavern has them, read from the local upstream ref. */
function readUpstreamAttributes() {
    return Object.fromEntries(templates.map(path => {
        const html = execFileSync('git', ['show', `${UPSTREAM_REF}:${path}`], { cwd: repositoryRoot, encoding: 'utf8' });
        const attributes = templateAttributes(html);
        return [path, Object.fromEntries(Object.entries(attributes).map(([name, values]) => [name, [...values].sort()]))];
    }));
}

// A checkout in CI has no upstream ref, so the baseline is a fixture of what upstream has. The fixture is refreshed at each upstream sync.
test.each(templates)('%s retains every upstream class, id and i18n key', path => {
    const recorded = JSON.parse(readFileSync(fixtureUrl, 'utf8'))[path];
    const working = readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
    const current = templateAttributes(working);

    for (const attribute of ['classes', 'ids', 'i18n']) {
        const removed = REMOVED_ON_PURPOSE[path]?.[attribute] ?? [];
        expect([...current[attribute]]).toEqual(expect.arrayContaining(recorded[attribute].filter(value => !removed.includes(value))));
    }
});

const describeWhenUpstreamRefExists = upstreamRefExists() ? describe : describe.skip;
describeWhenUpstreamRefExists('with the local upstream ref', () => {
    test('the fixture holds what the ref has', () => {
        const upstream = readUpstreamAttributes();
        if (process.env.WRITE_UPSTREAM_TEMPLATE_FIXTURE) {
            writeFileSync(fixtureUrl, `${JSON.stringify(upstream, null, 4)}\n`);
        }
        expect(JSON.parse(readFileSync(fixtureUrl, 'utf8'))).toEqual(upstream);
    });
});
