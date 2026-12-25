/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

let menuOptions;
const openActionMenu = jest.fn(options => { menuOptions = options; });
const loadStylesheetAsync = jest.fn(() => Promise.resolve({}));

await jest.unstable_mockModule('../../../public/scripts/dynamic-styles.js', () => ({ loadStylesheetAsync }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({ openActionMenu, closeActionMenu: jest.fn(), positionPopover: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
}));

const {
    adaptAddSecretOptions,
    adaptRenameSecretOptions,
    buildSecretsViewer,
    createSecretKeyManagerAdapter,
    loadSecretKeyManagerStyles,
    resetSecretKeyManagerStylesForTests,
} = await import('../../../public/scripts/sillybunny-editor/adapters/secret-key-manager-dialog.js');

beforeEach(() => {
    document.body.replaceChildren();
    menuOptions = null;
    resetSecretKeyManagerStylesForTests();
    jest.clearAllMocks();
});

afterEach(() => {
    jest.restoreAllMocks();
});

function buildManagerTemplate({ name = 'OpenAI', key = 'api_key_openai' } = {}) {
    const root = document.createElement('div');
    root.className = 'secretKeyManager';
    root.innerHTML = `
        <div class="secretKeyManagerHeader">
            <div class="secretKeyManagerSubtitle">
                <div class="secretKeyManagerInfo">
                    <div class="flex-container"><div>API:</div><span>${name}</span></div>
                    <div class="flex-container"><div>Key:</div><code>${key}</code></div>
                </div>
                <div class="secretKeyManagerActions">
                    <button class="menu_button menu_button_icon" data-action="add-secret">
                        <i class="fa-solid fa-plus"></i>
                        <span>Add Secret</span>
                    </button>
                </div>
            </div>
        </div>
        <hr>
        <div class="secretKeyManagerList"></div>
        <div class="secretKeyManagerListEmpty"><span>No secrets saved.</span></div>
    `;
    return root;
}

function buildRowTemplate(secret) {
    const row = document.createElement('div');
    row.className = `secretKeyManagerItem${secret.active ? ' active' : ''}`;
    row.innerHTML = `
        <div class="secretKeyManagerItemInfo">
            <div class="secretKeyManagerItemHeader">
                <strong>${secret.label}</strong>
                <small>${secret.value}</small>
            </div>
            <div class="secretKeyManagerItemSubtitle">
                <strong>ID:</strong>
                <span class="secretKeyManagerItemId" data-action="copy-id" title="Copy ID">${secret.id}</span>
            </div>
        </div>
        <div class="secretKeyManagerItemActions">
            <div class="secretKeyManagerItemActionsRow">
                <button class="menu_button menu_button_icon${secret.active ? ' disabled' : ''}" data-action="rotate-secret" data-id="${secret.id}" title="Select"><i class="fa-fw fa-solid fa-check"></i></button>
                <button class="menu_button menu_button_icon" data-action="copy-secret" data-id="${secret.id}" title="Copy"><i class="fa-fw fa-solid fa-copy"></i></button>
            </div>
            <div class="secretKeyManagerItemActionsRow">
                <button class="menu_button menu_button_icon" data-action="rename-secret" data-id="${secret.id}" title="Rename"><i class="fa-fw fa-solid fa-pen-to-square"></i></button>
                <button class="menu_button menu_button_icon" data-action="delete-secret" data-id="${secret.id}" title="Delete"><i class="fa-fw fa-solid fa-trash"></i></button>
            </div>
        </div>
    `;
    return row;
}

function wrapInWindowPopup(contentNode) {
    const dlg = document.createElement('dialog');
    dlg.className = 'popup sb-dialog sb-dialog--window';
    const header = document.createElement('header');
    header.className = 'sb-dialog__header';
    const titles = document.createElement('div');
    titles.className = 'sb-dialog__titles';
    const heading = document.createElement('h2');
    heading.className = 'sb-dialog__title';
    heading.textContent = 'OpenAI';
    titles.append(heading);
    const controls = document.createElement('div');
    controls.className = 'popup-controls';
    const closeButton = document.createElement('button');
    closeButton.className = 'popup-button-close sb-dialog__close';
    header.append(titles, controls, closeButton);

    const body = document.createElement('div');
    body.className = 'popup-body';
    const content = document.createElement('div');
    content.className = 'popup-content';
    content.append(contentNode);
    body.append(content);
    dlg.append(header, body);
    document.body.append(dlg);
    return { dlg, header, titles, controls, content, closeButton };
}

describe('secret key manager deferred styles', () => {
    test('loads the entity list, editor shell, and secrets manager stylesheets', async () => {
        await loadSecretKeyManagerStyles();
        expect(loadStylesheetAsync).toHaveBeenCalledTimes(3);
        expect(loadStylesheetAsync.mock.calls.map(call => call[1].id)).toEqual([
            'deferred-entity-list-css',
            'deferred-editor-shell-css',
            'sillybunny-secrets-manager-css',
        ]);
    });

    test('resolves with a warning when a stylesheet fails to load', async () => {
        const error = new Error('sheet failed');
        loadStylesheetAsync.mockRejectedValueOnce(error);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        await expect(loadSecretKeyManagerStyles()).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Failed to load'), error);
    });
});

describe('createSecretKeyManagerAdapter', () => {
    test('fails fast when required template nodes are missing', () => {
        expect(() => createSecretKeyManagerAdapter(null, { key: 'api_key_openai', name: 'OpenAI' })).toThrow(TypeError);
        const empty = document.createElement('div');
        expect(() => createSecretKeyManagerAdapter(empty, { key: 'api_key_openai', name: 'OpenAI' })).toThrow(TypeError);
    });

    test('moves Add Secret into the header, shows the mono key subtitle, and removes legacy chrome', () => {
        const root = buildManagerTemplate({ name: 'Custom (OpenAI-compatible)', key: 'api_key_custom' });
        const adapter = createSecretKeyManagerAdapter(root, { key: 'api_key_custom', name: 'Custom (OpenAI-compatible)' });
        const popup = wrapInWindowPopup(root);
        const options = adapter.dialogOptions();

        const secrets = [{ id: 'sec-1', label: 'Primary', value: 'sk-...1111', active: true }];
        const row = buildRowTemplate(secrets[0]);
        adapter.decorateRow(row, secrets[0]);
        root.querySelector('.secretKeyManagerList').append(row);
        adapter.onRendered(secrets);

        options.onOpening(popup);

        expect(popup.dlg.classList.contains('sb-secrets-manager-window')).toBe(true);
        expect(popup.titles.querySelector('.sb-dialog__subtitle.is-monospace')?.textContent).toBe('api_key_custom');
        expect(root.querySelector('.secretKeyManagerHeader')).toBeNull();
        expect(root.querySelector(':scope > hr')).toBeNull();

        const addButton = popup.header.querySelector('.sb-dialog__header-end button[data-action="add-secret"]');
        expect(addButton).not.toBeNull();
        expect(addButton.type).toBe('button');
        expect(addButton.classList.contains('sb-dialog__icon-button')).toBe(true);
        expect(addButton.classList.contains('sb-header-icon-button')).toBe(false);
        expect(addButton.getAttribute('aria-label')).toBe('Add Secret');
        expect(addButton.querySelector('span')?.hidden).toBe(true);
        expect(popup.controls.parentElement).toBe(popup.header);
        expect(popup.header.querySelector('.sb-dialog__header-end .popup-controls')).toBeNull();

        const searchToggle = popup.header.querySelector('.sb-dialog__header-start .sb-secrets-search-toggle');
        expect(searchToggle).not.toBeNull();
        expect(searchToggle.classList.contains('sb-dialog__search-toggle')).toBe(true);
        expect(searchToggle.hidden).toBe(false);

        const searchInput = popup.dlg.querySelector('.sb-secrets-search input');
        expect(searchInput?.classList.contains('text_pole')).toBe(true);
        expect(searchInput?.classList.contains('sb-dialog__entry')).toBe(true);
        expect(searchInput?.classList.contains('sb-dialog__search-input')).toBe(true);
        expect(searchInput?.getAttribute('role')).toBe('searchbox');

        options.onClose();
    });

    test('keeps Back in header-start and chain Close in header-end when opened as a pushed page', () => {
        const root = buildManagerTemplate();
        const adapter = createSecretKeyManagerAdapter(root, { key: 'api_key_openai', name: 'OpenAI' });
        const popup = wrapInWindowPopup(root);
        popup.closeButton.classList.add('sb-dialog__back');
        const chainClose = document.createElement('button');
        chainClose.className = 'sb-dialog__close sb-dialog__chain-close';
        popup.header.append(chainClose);

        const options = adapter.dialogOptions();
        options.onOpening(popup);

        const headerStart = popup.header.querySelector(':scope > .sb-dialog__header-start');
        const headerEnd = popup.header.querySelector(':scope > .sb-dialog__header-end');
        expect(headerStart?.firstElementChild).toBe(popup.closeButton);
        expect(headerEnd?.contains(chainClose)).toBe(true);
        expect(headerEnd?.contains(popup.closeButton)).toBe(false);

        options.onClose();
    });

    test('decorates active and inactive rows with Active chip, inline Copy, ⋮ menu, and click-to-activate', () => {
        const root = buildManagerTemplate();
        const adapter = createSecretKeyManagerAdapter(root, { key: 'api_key_openai', name: 'OpenAI' });
        const popup = wrapInWindowPopup(root);

        const activeSecret = { id: 'sec-active', label: 'Production', value: 'sk-...prod', active: true };
        const inactiveSecret = { id: 'sec-other', label: 'Staging', value: 'sk-...stag', active: false };
        const activeRow = buildRowTemplate(activeSecret);
        const inactiveRow = buildRowTemplate(inactiveSecret);

        const clicks = [];
        for (const [name, row] of [['active', activeRow], ['inactive', inactiveRow]]) {
            for (const action of ['rotate-secret', 'copy-secret', 'copy-id', 'rename-secret', 'delete-secret']) {
                row.querySelector(`[data-action="${action}"]`).addEventListener('click', () => clicks.push(`${name}:${action}`));
            }
        }

        adapter.decorateRow(activeRow, activeSecret);
        adapter.decorateRow(inactiveRow, inactiveSecret);
        root.querySelector('.secretKeyManagerList').append(activeRow, inactiveRow);
        adapter.onRendered([activeSecret, inactiveSecret]);
        adapter.dialogOptions().onOpening(popup);

        // Active state: neutral selection, aria-current, and Success Green Active status chip.
        expect(activeRow.getAttribute('aria-current')).toBe('true');
        expect(activeRow.querySelector('.sb-secret-status-chip')?.textContent).toContain('Active');
        expect(inactiveRow.hasAttribute('aria-current')).toBe(false);
        expect(inactiveRow.querySelector('.sb-secret-status-chip')).toBeNull();

        // At most two visible trailing buttons per row (Copy + menu); legacy 2x2 actions container is hidden.
        expect(activeRow.querySelector('.secretKeyManagerItemActions').hidden).toBe(true);
        expect(activeRow.querySelectorAll('.sb-secret-row__suffix button')).toHaveLength(2);
        expect(inactiveRow.querySelectorAll('.sb-secret-row__suffix button')).toHaveLength(2);

        // Clicking an inactive row activates it; clicking an active row or Copy ID does not trigger rotate.
        activeRow.click();
        expect(clicks).toEqual([]);
        inactiveRow.querySelector('[data-action="copy-id"]').click();
        expect(clicks).toEqual(['inactive:copy-id']);
        inactiveRow.click();
        expect(clicks).toEqual(['inactive:copy-id', 'inactive:rotate-secret']);

        // Inline Copy button triggers copy-secret without triggering rotate.
        inactiveRow.querySelector('button[data-action="copy-secret"]').click();
        expect(clicks).toEqual(['inactive:copy-id', 'inactive:rotate-secret', 'inactive:copy-secret']);

        // Active row menu omits Select; inactive row menu includes Select, Copy, Copy ID, Rename, and separated red Delete.
        activeRow.querySelector('.sb-secret-row__menu').click();
        expect(menuOptions.sections.map(s => s.items.map(i => i.label))).toEqual([
            ['Copy', 'Copy ID', 'Rename'],
            ['Delete'],
        ]);
        expect(menuOptions.sections[1].items[0].danger).toBe(true);

        inactiveRow.querySelector('.sb-secret-row__menu').click();
        expect(menuOptions.sections.map(s => s.items.map(i => i.label))).toEqual([
            ['Select', 'Copy', 'Copy ID', 'Rename'],
            ['Delete'],
        ]);

        clicks.length = 0;
        menuOptions.sections.flatMap(s => s.items).forEach(item => item.onSelect());
        expect(clicks).toEqual([
            'inactive:rotate-secret',
            'inactive:copy-secret',
            'inactive:copy-id',
            'inactive:rename-secret',
            'inactive:delete-secret',
        ]);
    });

    test('menu labels read titles that a tooltip extension moved to data-sttt--title', () => {
        const root = buildManagerTemplate();
        const adapter = createSecretKeyManagerAdapter(root, { key: 'api_key_openai', name: 'OpenAI' });
        const popup = wrapInWindowPopup(root);
        const secret = { id: 'sec-moved', label: 'Moved', value: 'sk-...move', active: false };
        const row = buildRowTemplate(secret);
        for (const node of row.querySelectorAll('[title]')) {
            node.setAttribute('data-sttt--title', `${node.getAttribute('title')} (moved)`);
            node.removeAttribute('title');
        }

        adapter.decorateRow(row, secret);
        root.querySelector('.secretKeyManagerList').append(row);
        adapter.onRendered([secret]);
        adapter.dialogOptions().onOpening(popup);
        row.querySelector('.sb-secret-row__menu').click();

        expect(menuOptions.sections.map(s => s.items.map(i => i.label))).toEqual([
            ['Select (moved)', 'Copy (moved)', 'Copy ID (moved)', 'Rename (moved)'],
            ['Delete (moved)'],
        ]);
    });

    test('filters rows live via header search and restores on clear, and shows empty status page with Add action', () => {
        const root = buildManagerTemplate();
        const addClicks = jest.fn();
        root.querySelector('button[data-action="add-secret"]').addEventListener('click', addClicks);
        const adapter = createSecretKeyManagerAdapter(root, { key: 'api_key_openai', name: 'OpenAI' });
        const popup = wrapInWindowPopup(root);
        const options = adapter.dialogOptions();

        const secrets = [
            { id: 'alpha-id', label: 'Alpha Key', value: 'sk-...aaaa', active: true },
            { id: 'beta-id', label: 'Beta Key', value: 'sk-...bbbb', active: false },
        ];
        for (const secret of secrets) {
            const row = buildRowTemplate(secret);
            adapter.decorateRow(row, secret);
            root.querySelector('.secretKeyManagerList').append(row);
        }
        adapter.onRendered(secrets);
        options.onOpening(popup);

        popup.header.querySelector('.sb-secrets-search-toggle').click();
        const input = popup.dlg.querySelector('.sb-secrets-search input');
        input.value = 'beta';
        input.dispatchEvent(new Event('input', { bubbles: true }));

        const [alphaRow, betaRow] = root.querySelectorAll('.secretKeyManagerItem');
        expect(alphaRow.hidden).toBe(true);
        expect(betaRow.hidden).toBe(false);
        expect(root.querySelector('.sb-secrets-empty-search').hidden).toBe(true);

        input.value = 'nonexistent';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        expect(root.querySelector('.secretKeyManagerList').hidden).toBe(true);
        expect(root.querySelector('.sb-secrets-empty-search').hidden).toBe(false);

        // Empty list renders status page with primary Add Secret action and hides Search toggle.
        root.querySelector('.secretKeyManagerList').replaceChildren();
        adapter.onRendered([]);
        const emptyAction = root.querySelector('.secretKeyManagerListEmpty .sb-status-page__action');
        expect(emptyAction?.textContent).toBe('Add Secret');
        expect(emptyAction?.classList.contains('is-suggested')).toBe(true);
        expect(popup.header.querySelector('.sb-secrets-search-toggle').hidden).toBe(true);

        emptyAction.click();
        expect(addClicks).toHaveBeenCalledTimes(1);
        options.onClose();
    });
});

describe('Add Secret and Rename Secret sub-dialog adapters', () => {
    test('Add Secret puts both textarea.popup-input (masked with Reveal) and #newSecretLabel in floating entry rows', () => {
        const previousCss = window.CSS;
        window.CSS = { supports: (prop, val) => prop === '-webkit-text-security' && val === 'disc' };
        try {
            const dlg = document.createElement('dialog');
            const content = document.createElement('div');
            content.className = 'popup-content';
            const mainInput = document.createElement('textarea');
            mainInput.className = 'popup-input';
            const inputControls = document.createElement('div');
            inputControls.className = 'popup-inputs';
            const labelWrap = document.createElement('label');
            labelWrap.className = 'text_label';
            const labelSpan = document.createElement('span');
            labelSpan.textContent = 'Label (Optional)';
            const labelInput = document.createElement('input');
            labelInput.type = 'text';
            labelInput.id = 'newSecretLabel';
            labelWrap.append(labelSpan, labelInput);
            inputControls.append(labelWrap);
            dlg.append(content, mainInput, inputControls);
            document.body.append(dlg);

            const options = adaptAddSecretOptions({ mainLabel: 'Secret Value (Can Be Empty)' });
            expect(options.tier).toBe('dialog');
            expect(options.title).toBe('Add Secret');
            expect(options.okButton).toBe('Add');

            const popup = { dlg, content, mainInput, inputControls };
            options.onOpening(popup);

            const floatingRows = content.querySelectorAll('.ds-row-entry--floating');
            expect(floatingRows).toHaveLength(2);
            expect(floatingRows[0].querySelector('.ds-row-label').textContent).toBe('Secret Value (Can Be Empty)');
            expect(floatingRows[1].querySelector('.ds-row-label').textContent).toBe('Label (Optional)');
            expect(content.querySelector('textarea.popup-input')).toBe(mainInput);
            expect(mainInput.classList.contains('is-masked')).toBe(true);
            const reveal = content.querySelector('.ds-row-entry__reveal');
            expect(reveal).not.toBeNull();
            reveal.click();
            expect(mainInput.classList.contains('is-masked')).toBe(false);
            expect(content.querySelector('.ds-row-entry__caps-lock')).not.toBeNull();
            expect(content.querySelector('.ds-row-entry__status')).toBeNull();
            expect(content.querySelector('#newSecretLabel')).toBe(labelInput);
            expect(inputControls.style.display).toBe('none');

            options.onClose(popup);
        } finally {
            window.CSS = previousCss;
        }
    });

    test('Rename Secret wraps popup.mainInput in a labelled floating entry row with Rename verb', () => {
        const dlg = document.createElement('dialog');
        const content = document.createElement('div');
        content.className = 'popup-content';
        const heading = document.createElement('h2');
        heading.className = 'sb-dialog__heading';
        heading.textContent = 'Rename Secret';
        content.append(heading, document.createTextNode('Enter new label for the secret:'));
        const mainInput = document.createElement('textarea');
        mainInput.className = 'popup-input';
        mainInput.value = 'Old label';
        dlg.append(content, mainInput);
        document.body.append(dlg);

        const options = adaptRenameSecretOptions();
        expect(options.tier).toBe('alert');
        expect(options.okButton).toBe('Rename');

        const popup = { dlg, content, mainInput };
        options.onOpening(popup);

        expect(content.querySelector('.ds-row-entry--floating textarea.popup-input')).toBe(mainInput);
        const label = content.querySelector('.ds-row-entry__title');
        expect(label?.tagName).toBe('LABEL');
        expect(label?.htmlFor).toBe(mainInput.id);
        expect(mainInput.id).not.toBe('');
        expect(document.activeElement).toBe(mainInput);

        options.onClose(popup);
    });

    test('Add Secret skips auto-focus on touch while Rename Secret focuses and selects only with user activation', () => {
        const previousMatchMedia = window.matchMedia;
        const previousActivation = Object.getOwnPropertyDescriptor(navigator, 'userActivation');
        const setCoarseTouch = (isActive) => {
            window.matchMedia = query => ({ matches: query === '(pointer: coarse)' });
            Object.defineProperty(navigator, 'userActivation', {
                configurable: true,
                value: { isActive },
            });
        };

        try {
            setCoarseTouch(true);

            const addDlg = document.createElement('dialog');
            const addContent = document.createElement('div');
            addContent.className = 'popup-content';
            const addMain = document.createElement('textarea');
            addMain.className = 'popup-input';
            const inputControls = document.createElement('div');
            inputControls.className = 'popup-inputs';
            const labelWrap = document.createElement('label');
            labelWrap.className = 'text_label';
            const labelSpan = document.createElement('span');
            labelSpan.textContent = 'Label (Optional)';
            const labelInput = document.createElement('input');
            labelInput.type = 'text';
            labelInput.id = 'newSecretLabel';
            labelWrap.append(labelSpan, labelInput);
            inputControls.append(labelWrap);
            addDlg.append(addContent, addMain, inputControls);
            document.body.append(addDlg);

            const addOptions = adaptAddSecretOptions({ mainLabel: 'Secret Value' });
            const addPopup = { dlg: addDlg, content: addContent, mainInput: addMain, inputControls };
            addOptions.onOpening(addPopup);
            expect(document.activeElement).not.toBe(addMain);
            addOptions.onClose(addPopup);

            const buildRename = () => {
                const dlg = document.createElement('dialog');
                const content = document.createElement('div');
                content.className = 'popup-content';
                const mainInput = document.createElement('textarea');
                mainInput.className = 'popup-input';
                mainInput.value = 'Primary';
                dlg.append(content, mainInput);
                document.body.append(dlg);
                return { dlg, content, mainInput };
            };

            const activeRenamePopup = buildRename();
            const activeSelectSpy = jest.spyOn(activeRenamePopup.mainInput, 'select');
            const activeRenameOptions = adaptRenameSecretOptions();
            activeRenameOptions.onOpening(activeRenamePopup);
            expect(document.activeElement).toBe(activeRenamePopup.mainInput);
            expect(activeSelectSpy).toHaveBeenCalledTimes(1);
            activeRenameOptions.onClose(activeRenamePopup);

            setCoarseTouch(false);
            activeRenamePopup.mainInput.blur();
            const inactiveRenamePopup = buildRename();
            const inactiveSelectSpy = jest.spyOn(inactiveRenamePopup.mainInput, 'select');
            const inactiveRenameOptions = adaptRenameSecretOptions();
            inactiveRenameOptions.onOpening(inactiveRenamePopup);
            expect(document.activeElement).not.toBe(inactiveRenamePopup.mainInput);
            expect(inactiveSelectSpy).not.toHaveBeenCalled();
            inactiveRenameOptions.onClose(inactiveRenamePopup);
        } finally {
            window.matchMedia = previousMatchMedia;
            if (previousActivation) {
                Object.defineProperty(navigator, 'userActivation', previousActivation);
            } else {
                delete navigator.userActivation;
            }
        }
    });
});

describe('buildSecretsViewer', () => {
    test('renders boxed property rows with friendly names, monospace values, Copy actions, and Search without leaking values to attributes', () => {
        const copied = [];
        const sentinel = 'sk-super-secret-value-999';
        const viewer = buildSecretsViewer(
            { api_key_openai: sentinel, api_key_claude: 'sk-ant-123' },
            { api_key_openai: 'OpenAI', api_key_claude: 'Claude' },
            { onCopy: value => copied.push(value) },
        );
        const popup = wrapInWindowPopup(viewer.element);
        const options = viewer.dialogOptions('View Hidden API Keys');
        options.onOpening(popup);

        const rows = viewer.element.querySelectorAll('.sb-secrets-view-row');
        expect(rows).toHaveLength(2);
        expect(rows[0].querySelector('.sb-secrets-view-key__name').textContent).toBe('OpenAI');
        expect(rows[0].querySelector('.sb-secrets-view-key__id').textContent).toBe('api_key_openai');
        expect(rows[0].querySelector('.ds-row-property__value').textContent).toBe(sentinel);

        // Secret value never appears in any attribute.
        for (const node of viewer.element.querySelectorAll('*')) {
            for (const attr of node.attributes) {
                expect(attr.value).not.toContain(sentinel);
            }
        }

        rows[0].querySelector('.sb-secrets-copy-button').click();
        expect(copied).toEqual([sentinel]);

        // Search filters by provider name or key id only.
        const viewSearchToggle = popup.header.querySelector('.sb-secrets-view-search-toggle');
        expect(viewSearchToggle?.classList.contains('sb-dialog__search-toggle')).toBe(true);
        viewSearchToggle.click();
        const input = popup.dlg.querySelector('.sb-secrets-view-search input');
        expect(input?.classList.contains('text_pole')).toBe(true);
        expect(input?.classList.contains('sb-dialog__entry')).toBe(true);
        expect(input?.classList.contains('sb-dialog__search-input')).toBe(true);
        expect(input?.getAttribute('role')).toBe('searchbox');
        input.value = 'claude';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        expect(rows[0].hidden).toBe(true);
        expect(rows[1].hidden).toBe(false);

        options.onClose();
    });

    test('renders empty status page and omits search when no secrets exist', () => {
        const viewer = buildSecretsViewer({}, {}, { onCopy: jest.fn() });
        const popup = wrapInWindowPopup(viewer.element);
        const options = viewer.dialogOptions();
        options.onOpening(popup);

        expect(viewer.element.querySelector('.sb-status-page__title')?.textContent).toBe('No Secrets Saved');
        expect(popup.header.querySelector('.sb-secrets-view-search-toggle')).toBeNull();
        options.onClose();
    });
});
