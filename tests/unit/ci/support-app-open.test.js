import { describe, expect, test } from '@jest/globals';
import { openPage } from '../../support/app/open.js';
import { createFakePage } from '../../support/util/fake-page.js';

/*
 * What a fake page can prove about `openPage()`: which ids it takes and what it says about the others. That the page is
 * built, that its opening animation has ended and that it has settled is proved in tests/e2e/ci/support-modules.e2e.js.
 */

/** Every `SillyBunnyShell.openTab(shell, tab)` of the specs and the registry that names a page of the shell. */
const PAGES_THAT_SPECS_OPEN = [
    'left:connections', 'left:sampling', 'left:prompting', 'left:editor', 'left:context', 'left:agents',
    'right:appearance', 'right:backgrounds', 'right:interface', 'right:bars', 'right:chat-style', 'right:messages', 'right:replies', 'right:characters-prompts', 'right:extensions', 'right:data-security', 'right:thumbnails', 'right:server', 'right:logs',
    'characters:characters', 'characters:groups', 'characters:editor', 'characters:world-info', 'characters:persona', 'characters:import',
];

/** Opens a page on a fake whose first wait fails, so that an id that resolves ends in this error and one that does not ends in the id's own. */
const openUntilFirstWait = id => openPage(createFakePage({ startupStates: [new Error('first wait reached')] }), id);

describe('openPage() ids', () => {
    test.each(PAGES_THAT_SPECS_OPEN)('takes %s', async (id) => {
        await expect(openUntilFirstWait(id)).rejects.toThrow('first wait reached');
    });

    test.each([
        ['an alias that the shell reads as the page last shown', 'left:api'],
        ['a tab that no shell has', 'right:unknown'],
        ['a page of the wrong shell', 'left:appearance'],
        ['a shell with no tab', 'right'],
        ['a bare tab name', 'appearance'],
        ['too many parts', 'left:connections:extra'],
        ['an empty id', ''],
        ['no id', undefined],
    ])('rejects %s and lists the known ids', async (_label, id) => {
        const page = createFakePage();

        await expect(openPage(page, id)).rejects.toThrow(/does not know the page .*known ids are left:connections, left:sampling, .*characters:import/);
        expect(page.calls).toEqual([]);
    });
});
