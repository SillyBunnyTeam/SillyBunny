import { getRequestHeaders, name1, refreshCsrfToken, setUserName } from '../script.js';
import { fetchWithCsrfRetry } from './csrf-token-refresh.js';
import { t } from './i18n.js';
import { getUserAvatar, persona_description_positions, user_avatar } from './personas.js';
import { power_user } from './power-user.js';
import { eventSource, event_types } from './events.js';
import { HOME_DESTINATIONS, getDestinationLook } from './sillybunny-home/tiles-view.js';
import { formatProgress, getSharedGettingStartedState } from './sillybunny-home/getting-started.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { getWelcomeStartup } from './sillybunny-home/welcome-boot.js';
import { createArtIntro } from './sillybunny-home/art-intro.js';
import { openBundledExtras, openFromHomeTile, openGettingStarted, openHelp } from './sillybunny-home/windows.js';
import { openAlert, openDialog } from './sillybunny-editor/dialog.js';
import { createEntryRow, createPrefGroup, createRow, createSwitchRow } from './sillybunny-editor/rows.js';
import { createSelectRow } from './sillybunny-editor/select-row.js';
import { createSpinner } from './sillybunny-editor/status-page.js';
import { createSillyTavernImport } from './sillybunny-welcome-import.js';
import { DEFAULT_USER_NAME, isUntouchedDefaultPersona, savePersonaName } from './sillybunny-welcome-persona.js';
import { ensureWindowStyles } from './sillybunny-window-styles.js';
import { pickImportFolder, picksImportFolder } from './sillybunny-android-folders.js';
import { isAdmin } from './user.js';

const PAGE_COUNT = 3;
const LANGUAGE_SELECT_ID = 'onboarding_ui_language_select';
const GETTING_STARTED_KEY = 'getting-started';

function createTextBlock(text) {
    const block = document.createElement('p');
    block.textContent = text;
    return block;
}

/** Dots for the eye, and one translatable sentence for assistive technology. */
function createPosition(position) {
    const wrapper = document.createElement('div');
    wrapper.className = 'sbWelcomeSteps';
    const dots = document.createElement('span');
    dots.className = 'sbWelcomeDots';
    dots.setAttribute('aria-hidden', 'true');
    for (let index = 1; index <= PAGE_COUNT; index++) {
        const dot = document.createElement('i');
        dot.classList.toggle('is-current', index === position);
        dots.append(dot);
    }
    const label = document.createElement('span');
    label.className = 'sr-only';
    label.textContent = t`Step ${position} of ${PAGE_COUNT}`;
    wrapper.append(dots, label);
    return wrapper;
}

function createActionButton(label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button';
    button.textContent = label;
    return button;
}

/**
 * The language select belongs to the first-run template. The row adopts it and puts it back when the
 * dialog closes, so the template keeps working for the first-run popup.
 */
function createLanguageRow() {
    const select = document.getElementById(LANGUAGE_SELECT_ID);
    if (!(select instanceof HTMLSelectElement)) {
        console.debug(`#${LANGUAGE_SELECT_ID} is not in the document, so the Welcome dialog shows no Language row.`);
        return null;
    }
    return createSelectRow({ select, label: t`Language`, field: 'welcome-language', searchLabel: t`Search` });
}

function fillHello(body, { language, openImport, canImportFolder }) {
    const { intro: greeting } = createArtIntro({ art: 'welcome-both', text: t`Hello, and welcome to SillyBunny! I'm Reisen, and this is Tewi. We'll help you get everything set up.` });

    const intro = document.createElement('div');
    intro.className = 'sbWelcomeIntro';
    intro.append(
        createTextBlock(t`SillyBunny is a place to chat, tell stories, and interact with your characters, powered by an external LLM (large language model) you provide access to.`),
        createTextBlock(t`Ah, and don't forget - SillyBunny is a fork of SillyTavern. Your characters, chats, presets, and extensions should all work here! So, what should we call you, brave hero?`),
    );

    const importRow = createRow({
        label: t`Import From SillyTavern`,
        subtitle: canImportFolder ? t`Coming from SillyTavern? Show me where your folder is and bring everything along!` : undefined,
        field: 'welcome-import',
        activatable: true,
        onActivate: openImport,
    });
    const rows = [...(language ? [language] : []), importRow];

    const fanWork = createTextBlock(t`Note: Reisen and Tewi are from Touhou Project by Team Shanghai Alice. They are used under a non-commercial fan work interpretation.`);
    fanWork.classList.add('sbWelcomeNote');
    body.append(greeting, intro, createPrefGroup({ field: 'welcome-hello-group', rows }).section, fanWork, createPosition(1));
}

/**
 * The server answers an import with JSON, or with plain text when something in front of it failed.
 * @param {string} endpoint
 * @param {{ body: unknown, useFormData?: boolean }} options
 * @returns {Promise<{ message?: string }>}
 */
async function requestImport(endpoint, { body, useFormData = false }) {
    const response = await fetchWithCsrfRetry(endpoint, () => ({
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: useFormData }),
        body: useFormData ? /** @type {FormData} */ (body) : JSON.stringify(body),
    }), { refreshCsrfToken });
    const text = await response.text();
    let data;
    try {
        data = text ? JSON.parse(text) : {};
    } catch {
        data = { message: text };
    }
    if (!response.ok) {
        throw new Error(data?.error || data?.message || text || `Request failed with status ${response.status}.`);
    }
    return data;
}

/**
 * Asks before an import replaces the data of the account. The title is the name of the page.
 * @param {string} sourceName The folder path or the file name.
 * @returns {Promise<boolean>}
 */
async function confirmImport(sourceName) {
    const body = document.createElement('div');
    const explanation = createTextBlock(t`Files in your account that match the import will be replaced and SillyBunny will reload. This skips this Welcome page. Continue?`);
    const source = document.createElement('code');
    source.textContent = sourceName;
    body.append(explanation, source);
    const response = await openAlert({
        heading: t`Import From SillyTavern`,
        bodyNode: body,
        responses: [
            { id: 'cancel', label: t`Cancel` },
            { id: 'import', label: t`Import`, appearance: 'destructive' },
        ],
    });
    return response === 'import';
}

/**
 * Fills the import page. A failed import shows the message of the server below the buttons, because the account
 * is as it was and the user may try another folder. The server refuses the folder import to an account that is not an
 * admin, so such an account gets only the backup ZIP and none of the text about a folder.
 * @param {HTMLElement} body
 * @param {object} options
 * @param {ReturnType<typeof createSillyTavernImport>} options.importer
 * @param {boolean} options.canImportFolder
 * @param {(busy: boolean) => void} options.onBusyChange Told `true` when the user asks for an import, so also while they
 *   pick the folder, and `false` when it is declined or fails. An import that went through stays busy, because the page
 *   reloads.
 */
function fillImport(body, { importer, canImportFolder, onBusyChange }) {
    const folder = createEntryRow({ label: t`Folder Path`, field: 'welcome-import-folder', floating: true });
    const folderButton = createActionButton(t`Import Folder`);
    const zipButton = createActionButton(t`Import Backup ZIP`);
    const zipInput = document.createElement('input');
    zipInput.type = 'file';
    zipInput.accept = '.zip,application/zip';
    zipInput.hidden = true;
    const status = document.createElement('p');
    status.className = 'sbWelcomeImportStatus';
    status.setAttribute('role', 'status');
    // The spinner is a sibling of the status, so the live region holds only the message. Keep `aria-busy` off every
    // ancestor of the status, because it can stop the announcement.
    const progress = document.createElement('div');
    progress.className = 'sbWelcomeImportProgress';
    progress.hidden = true;
    progress.append(status);
    const buttons = [folderButton, zipButton];
    /** @type {HTMLSpanElement | null} */
    let spinner = null;

    /**
     * Shows the wait of an import with the spinner before it, or a failure in the danger tone.
     * @param {string} text
     * @param {{ busy: boolean }} state
     */
    const showStatus = (text, { busy }) => {
        spinner?.remove();
        spinner = busy ? createSpinner({ label: t`Importing` }) : null;
        if (spinner) {
            status.before(spinner);
        }
        if (busy) {
            delete status.dataset.sbTone;
        } else {
            status.dataset.sbTone = 'danger';
        }
        progress.hidden = false;
        status.textContent = text;
    };

    /** @param {(hooks: import('./sillybunny-welcome-import.js').ImportHooks) => Promise<import('./sillybunny-welcome-import.js').ImportResult>} start */
    const run = async (start) => {
        progress.hidden = true;
        folder.control.removeAttribute('aria-invalid');
        buttons.forEach((button) => { button.disabled = true; });
        onBusyChange(true);
        const result = await start({
            onStart: () => showStatus(t`Bringing everything over… A big library can take several minutes, so please keep SillyBunny open until the page reloads!`, { busy: true }),
        });
        // An import that went through reloads the page, so its buttons stay off and the page stays busy.
        if (result.status !== 'imported') {
            onBusyChange(false);
            buttons.forEach((button) => { button.disabled = false; });
        }
        if (result.status === 'failed') {
            showStatus(result.message, { busy: false });
        }
        if (result.status === 'empty') {
            folder.control.setAttribute('aria-invalid', 'true');
            folder.control.focus();
        }
    };

    const picksFolder = picksImportFolder();
    folderButton.addEventListener('click', () => void run(hooks => picksFolder
        ? importer.importPickedFolder(() => pickImportFolder('account'), hooks)
        : importer.importFolder(folder.control.value, hooks)));
    zipButton.addEventListener('click', () => zipInput.click());
    zipInput.addEventListener('change', () => {
        const file = zipInput.files?.[0];
        zipInput.value = '';
        if (file) {
            void run(hooks => importer.importZip(file, hooks));
        }
    });

    const actions = document.createElement('div');
    actions.className = 'sbWindowActions';
    actions.append(zipButton, zipInput);
    if (canImportFolder && picksFolder) {
        actions.prepend(folderButton);
        body.append(createTextBlock(t`Please choose your SillyTavern folder, or upload a backup ZIP. We'll try to transfer everything over right away. Just be careful… files with the same name will be replaced.`));
    } else if (canImportFolder) {
        actions.prepend(folderButton);
        body.append(
            createTextBlock(t`Please enter the path of a SillyTavern folder on the computer running SillyBunny, or upload a backup ZIP. We'll try to transfer everything over right away. Just be careful… files with the same name will be replaced.`),
            createPrefGroup({ field: 'welcome-import-group', rows: [folder] }).section,
        );
    } else {
        // Without a line the page shows one button and nothing that says why the folder import is missing.
        body.append(createTextBlock(t`You're using a non-admin account, so you can't import a SillyTavern folder. Upload a backup ZIP instead. Sorry!`));
    }
    body.append(actions, progress);
}

/**
 * How the persona page asks for the name. A first run requires one. A reopen of an account whose persona is still the
 * untouched default offers the field, with the default name as its hint, and Next works without a name. Any other
 * reopen shows the persona the account has.
 * @typedef {'required' | 'optional' | 'none'} NameMode
 */

/**
 * Fills the persona page. Where it has a name field, the page asks for nothing else but the persona's name. After that
 * it shows the persona the account has, and sends the user to Characters, Personas to change it. An untouched default
 * persona gets both the field and that way to Characters, Personas.
 * @param {HTMLElement} body
 * @param {object} options
 * @param {NameMode} options.nameMode
 * @param {(name: string) => void} options.onNameInput Called while the user types, when the name is required.
 * @param {() => void} options.managePersonas
 * @returns {{ getName: () => string }}
 */
function fillPersona(body, { nameMode, onNameInput, managePersonas }) {
    const intro = createArtIntro({ art: 'welcome-persona-tewi', text: t`Oho, what's this? What should we call you, hmm? Your characters will know you by the name and persona you set here. You can change it later under Characters ▸ Persona, if you'd like. Call it a rabbit's intuition~` }).intro;
    if (nameMode === 'required') {
        const name = createEntryRow({ label: t`Your Name`, field: 'welcome-persona-name', floating: true, onInput: onNameInput });
        body.append(intro, createPrefGroup({ field: 'welcome-persona-group', rows: [name] }).section, createPosition(2));
        return { getName: () => name.control.value };
    }
    const manage = createRow({ label: t`Manage Personas`, field: 'welcome-persona-manage', activatable: true, onActivate: managePersonas });
    if (nameMode === 'optional') {
        const name = createEntryRow({ label: t`Your Name`, field: 'welcome-persona-name', floating: true });
        // A floating row keeps its placeholder blank, so the hint is set after the row is built and the row raises its title to make room.
        name.control.placeholder = name1;
        name.row.classList.add('sbWelcomeNameHint');
        body.append(intro, createPrefGroup({ field: 'welcome-persona-group', rows: [name, manage] }).section, createPosition(2));
        return { getName: () => name.control.value };
    }
    const avatar = document.createElement('img');
    avatar.className = 'sbWelcomePersonaAvatar';
    avatar.alt = '';
    avatar.src = getUserAvatar(user_avatar);
    const current = createRow({ label: name1, field: 'welcome-persona-current', prefix: avatar });
    body.append(intro, createPrefGroup({ field: 'welcome-persona-group', rows: [current, manage] }).section, createPosition(2));
    return { getName: () => name1 };
}

/**
 * One of the places Home offers, as a boxed row with the icon, title and voiced line of its tile.
 * @param {object} options
 * @param {typeof HOME_DESTINATIONS[number]} options.destination
 * @param {HTMLElement} [options.status] Shown before the arrow.
 * @param {() => void} options.onActivate
 */
function createDestinationRow({ destination, status, onActivate }) {
    const icon = document.createElement('i');
    icon.className = `${destination.icon} fa-fw sbWelcomeRowIcon`;
    icon.setAttribute('aria-hidden', 'true');
    const row = createRow({
        label: destination.getTitle(),
        subtitle: destination.getLine(),
        field: `welcome-destination-${destination.key}`,
        prefix: icon,
        suffix: status,
        activatable: true,
        onActivate,
    });
    row.row.dataset.sbWelcomeDestination = destination.key;
    return row;
}

/**
 * Fills What's Next: the places Home has tiles for, and the Show at Startup switch. Like the Getting Started
 * tile, its row follows the shared state: it shows the progress, the check and the finished line once every step is
 * resolved, and it is gone while the state hides it.
 * @returns {() => void} Stops following the Getting Started state.
 */
function fillWhatsNext(body, { openDestination, startup }) {
    const state = getSharedGettingStartedState();
    const progress = document.createElement('span');
    progress.className = 'sbWelcomeRowProgress';

    const rows = HOME_DESTINATIONS.map(destination => createDestinationRow({
        destination,
        status: destination.key === GETTING_STARTED_KEY ? progress : undefined,
        onActivate: () => openDestination(destination.key),
    }));
    const group = createPrefGroup({ field: 'welcome-destinations-group', rows });
    const gettingStartedRow = group.group.querySelector(`[data-sb-welcome-destination="${GETTING_STARTED_KEY}"]`);
    const sync = () => {
        progress.textContent = formatProgress(state.getResolvedCount(), state.getTotal());
        const finished = state.isFinished();
        const { icon, line } = getDestinationLook(GETTING_STARTED_KEY, { finished });
        const rowIcon = gettingStartedRow.querySelector('.sbWelcomeRowIcon');
        rowIcon.className = `${icon} fa-fw sbWelcomeRowIcon`;
        rowIcon.classList.toggle('sbWelcomeRowIconDone', finished);
        gettingStartedRow.querySelector('.ds-row-subtitle').textContent = line;
        if (state.isHidden()) {
            gettingStartedRow.remove();
        } else if (!gettingStartedRow.isConnected) {
            group.group.prepend(gettingStartedRow);
        }
    };
    sync();

    const showAtStartup = createSwitchRow({
        label: t`Show at Startup`,
        field: 'welcome-show-at-startup',
        checked: startup.isShownAtStartup(),
        onChange: checked => startup.setShownAtStartup(checked),
    });
    body.append(
        createArtIntro({ art: 'welcome-next-reisen', text: t`Good job, brave hero! I've provided some other suggestions to get you going. We'll be around whenever you need us.` }).intro,
        group.section,
        createPrefGroup({ field: 'welcome-startup-group', rows: [showAtStartup] }).section,
        createPosition(3),
    );
    return state.subscribe(sync);
}

/**
 * Runs `open` once the app is ready. Welcome that ends before startup is over, as the first run does, cannot open a
 * window of Home yet.
 * @param {() => void} open
 */
function whenAppReady(open) {
    eventSource.once(event_types.APP_READY, open);
}

/**
 * Opens the Welcome dialog on its first page. Next pushes the following page, the page header's Back pops it.
 * @param {object} [options]
 * @param {boolean} [options.firstRun=false] The persona is required: the dialog cannot end until it has a name, and
 *   naming it ends the first run.
 * @param {string} [options.avatarId] The avatar of the persona that a first run names.
 * @param {() => void} [options.onNamed] Called on a first run once the persona has a name, while the dialog stays open.
 * @returns {Promise<ReturnType<typeof openDialog>>}
 */
export async function openWelcomeDialog({ firstRun = false, avatarId = user_avatar, onNamed } = {}) {
    await ensureWindowStyles();
    const startup = getWelcomeStartup();
    const canImportFolder = isAdmin();
    /** @type {ReturnType<typeof openDialog>} */
    let dialog;
    // The row adopts the select before the dialog exists, so a failure while the dialog is built must give it back.
    const language = createLanguageRow();
    const importer = createSillyTavernImport({
        request: requestImport,
        confirm: confirmImport,
        reload: () => location.reload(),
        markImportPending: () => startup.markImportPending(),
        clearImportPending: () => startup.clearImportPending(),
    });

    // The backdrop never ends Welcome. Escape goes back a page. On the first page it closes a reopened Welcome, and does nothing
    // on a first run, which has no Close.
    const stepGuard = (advance, { escape = true } = {}) => (reason) => {
        if (reason === 'scrim') {
            return false;
        }
        if (reason === 'escape') {
            return escape;
        }
        // The Close of every page asks the root with 'close', and a yes ends the whole dialog, so a first run refuses it.
        if (reason === 'close') {
            return !firstRun;
        }
        // Next is an affirmative response, which would close a page. The page vetoes the close and moves on.
        if (reason === 'affirmative') {
            advance();
            return false;
        }
        return true;
    };
    // While an import runs, nothing closes Welcome or leaves the Import page. The page is the only sign that the import
    // runs, and the reload after a successful import drops what the user started elsewhere. The root refuses too,
    // because the Close button of a page asks the root.
    let importing = false;
    /** @param {(reason: string) => boolean} guard */
    const unlessImporting = guard => reason => !importing && guard(reason);
    const openers = { 'getting-started': openGettingStarted, help: openHelp, extras: openBundledExtras };
    /** Start, every destination and Manage Personas end Welcome the same way; `afterClosed` then opens the place. */
    const finish = afterClosed => queueMicrotask(() => {
        void dialog.close('start');
        if (afterClosed) {
            void dialog.closed.then(() => whenAppReady(afterClosed));
        }
    });
    const openDestination = destination => finish(() => openFromHomeTile(destination, openers[destination]));
    const managePersonas = () => finish(() => openShellTarget('personas'));
    const pushWhatsNext = () => {
        let stopProgress = () => {};
        const page = dialog.push({
            title: t`What’s Next`,
            content: (body) => { stopProgress = fillWhatsNext(body, { openDestination, startup }); },
            responses: { affirmative: { id: 'start', label: t`Start` }, cancel: { label: t`Back` } },
            canClose: stepGuard(() => finish()),
        });
        void page.closed.then(() => stopProgress());
        return page;
    };
    const pushPersona = () => {
        let persona;
        const personaDeps = {
            setUserName: name => setUserName(name, { toastPersonaNameChange: false }),
            powerUser: power_user,
            positions: persona_description_positions,
        };
        /** @type {NameMode} */
        let nameMode = 'none';
        if (firstRun) {
            nameMode = 'required';
        } else if (isUntouchedDefaultPersona({ avatarId, userName: name1 }, { powerUser: power_user })) {
            nameMode = 'optional';
        }
        const page = dialog.push({
            title: t`Your Persona`,
            content: (body) => { persona = fillPersona(body, { nameMode, onNameInput, managePersonas }); },
            responses: { affirmative: { id: 'next', label: t`Next` }, cancel: { label: t`Back` } },
            canClose: stepGuard(() => {
                const saved = nameMode !== 'none' && savePersonaName({ avatarId, name: persona.getName() }, personaDeps);
                if (!firstRun) {
                    // The persona editor follows renames by event, and the first run ends before it exists.
                    if (saved) void eventSource.emit(event_types.PERSONA_RENAMED, { avatarId, oldName: DEFAULT_USER_NAME, newName: name1 });
                    pushWhatsNext();
                    return;
                }
                if (saved) {
                    startup.completeFirstRun();
                    onNamed?.();
                    pushWhatsNext();
                }
            }),
        });
        function onNameInput(name) {
            page.setResponseEnabled('next', name.trim() !== '');
        }
        page.setResponseEnabled('next', !firstRun);
        return page;
    };
    const pushImport = () => {
        const page = dialog.push({
            title: t`Import From SillyTavern`,
            content: body => fillImport(body, { importer, canImportFolder, onBusyChange: (busy) => { importing = busy; } }),
            canClose: unlessImporting(stepGuard(() => {})),
        });
        // The root refuses Close on a first run, so the page shows none, as the first page does.
        if (firstRun) {
            page.closeButton.hidden = true;
        }
        return page;
    };

    try {
        dialog = openDialog({
            tier: 'dialog',
            title: t`Welcome`,
            className: 'sbWelcomeDialog',
            responses: { affirmative: { id: 'next', label: t`Next` }, cancel: { label: t`Close` } },
            canClose: unlessImporting(stepGuard(pushPersona, { escape: !firstRun })),
            swipeToDismiss: false,
            content: body => fillHello(body, { language, openImport: pushImport, canImportFolder }),
        });
    } catch (error) {
        language?.destroy();
        throw error;
    }
    // A first run holds startup on this dialog, so `sb-app-ready` does not come until the persona has a name. The loader
    // of the deferred fonts starts on this mark as well (`public/scripts/performance-loader.js`). Only first-run boots
    // record the mark so manual post-boot opens do not stamp an out-of-order boot entry.
    if (firstRun) {
        globalThis.performance?.mark?.('sb-welcome-shown');
    }
    // The dialog of a first run ends only once the persona has a name, so its first page offers no Close.
    if (firstRun) {
        dialog.page.querySelector('.sb-dialog__cancel')?.setAttribute('hidden', '');
    }
    void dialog.closed.then(() => language?.destroy());
    return dialog;
}

/**
 * The first run of an account, in place of the onboarding popup of upstream. It resolves once the persona has a name,
 * which is where the popup ended, so startup goes on with a named user while the dialog finishes on What's Next.
 * A dialog that ends before that, which only a failure does, releases startup as well.
 * @param {string} avatarId The avatar of the persona to name.
 */
export async function runFirstRunWelcome(avatarId) {
    /** @type {() => void} */
    let markNamed = () => {};
    const named = new Promise((resolve) => { markNamed = resolve; });
    const dialog = await openWelcomeDialog({ firstRun: true, avatarId, onNamed: markNamed });
    await Promise.race([named, dialog.closed]);
}
