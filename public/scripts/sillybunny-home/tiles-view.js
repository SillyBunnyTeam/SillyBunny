import { t } from '../i18n.js';
import { formatProgress } from './getting-started.js';

/**
 * The three places that Home offers, in the order of the Home tiles. Each has the key of its tile, a symbolic
 * icon, the line it says in the voice of an assistant, and a title. The Home tiles, the Home menu and the last
 * page of Welcome read these, so each string exists once. A title and a line are translated when `getTitle` and
 * `getLine` run, because the language can change after this module loads. Getting Started also has the line and the
 * icon that it shows once every step is resolved (`getDoneLine`, `doneIcon`).
 */
export const HOME_DESTINATIONS = Object.freeze([
    Object.freeze({
        key: 'getting-started',
        icon: 'fa-solid fa-list-check',
        doneIcon: 'fa-solid fa-circle-check',
        getLine: () => t`Are you new? Did you need a refresher? We've prepared a checklist for you to follow.`,
        getDoneLine: () => t`All done! Open me once more to check off your list.`,
        getTitle: () => t`Getting Started`,
    }),
    Object.freeze({ key: 'help', icon: 'fa-solid fa-circle-question', getLine: () => t`Want some extra help? Consult our help handbook at any time.`, getTitle: () => t`Help` }),
    Object.freeze({ key: 'extras', icon: 'fa-solid fa-box-open', getLine: () => t`Goodies I found just for you!`, getTitle: () => t`Bundled Extras` }),
]);

/**
 * The icon and the voiced line of a destination, as the Home tile and the What's Next row of Welcome show them. A
 * destination without a finished state shows the same in both.
 * @param {string} key
 * @param {{ finished?: boolean }} [options]
 * @returns {{ icon: string, line: string }}
 */
export function getDestinationLook(key, { finished = false } = {}) {
    const destination = getHomeDestination(key);
    return finished && 'getDoneLine' in destination
        ? { icon: destination.doneIcon, line: destination.getDoneLine() }
        : { icon: destination.icon, line: destination.getLine() };
}

/**
 * @param {string} key
 * @returns {typeof HOME_DESTINATIONS[number]}
 */
export function getHomeDestination(key) {
    const destination = HOME_DESTINATIONS.find(candidate => candidate.key === key);
    if (!destination) {
        throw new Error(`Unknown Home destination: ${key}`);
    }
    return destination;
}

const GETTING_STARTED_KEY = 'getting-started';
/** The voiced lines are a region of their own, so Compact hides them like it hides the other art and prose of Full. */
const TILE_LINES_REGION = 'tile-lines';

/**
 * @param {object} options
 * @param {string} options.key Names the tile for tests and for restoring focus.
 * @param {string} options.icon
 * @param {string} options.title
 * @param {string} options.line What the tile says in the voice of an assistant.
 * @param {(tile: HTMLButtonElement) => void} options.onActivate
 * @returns {{ tile: HTMLButtonElement, line: HTMLElement, glyph: HTMLElement }}
 */
function createTile({ key, icon, title, line: lineText, onActivate }) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'sbHomeTile';
    tile.dataset.sbHomeKey = key;

    const iconBox = document.createElement('span');
    iconBox.className = 'sbHomeTileIcon';
    const glyph = document.createElement('i');
    glyph.className = `${icon} fa-fw`;
    glyph.setAttribute('aria-hidden', 'true');
    iconBox.append(glyph);

    const titleNode = document.createElement('span');
    titleNode.className = 'sbHomeTileTitle';
    titleNode.id = `sb-home-tile-${key}-title`;
    titleNode.textContent = title;
    const line = document.createElement('span');
    line.className = 'sbHomeTileLine';
    line.textContent = lineText;
    line.id = `sb-home-tile-${key}-line`;
    line.dataset.sbHomeRegion = TILE_LINES_REGION;

    // As on the assistant cards, the title is the name and the rest of the tile is its description.
    tile.setAttribute('aria-labelledby', titleNode.id);
    tile.append(iconBox, titleNode, line);
    describeTile(tile);
    tile.addEventListener('click', () => onActivate(tile));
    return { tile, line, glyph };
}

/**
 * Describes a tile by its voiced line, when the line is shown, and by its progress, when it has one. A hidden
 * element that `aria-describedby` points at is still read, so Compact takes the line out of the list.
 * @param {HTMLElement} tile
 */
function describeTile(tile) {
    const parts = [tile.querySelector('.sbHomeTileLine:not([hidden])'), tile.querySelector('.sbHomeTileSub')];
    const ids = parts.filter(part => part instanceof HTMLElement).map(part => part.id);
    if (ids.length === 0) {
        tile.removeAttribute('aria-describedby');
        return;
    }
    tile.setAttribute('aria-describedby', ids.join(' '));
}

/**
 * Brings the description of every tile in step with the voiced lines that the display mode shows.
 * @param {HTMLElement} panel The `.welcomePanel` root.
 */
export function describeTiles(panel) {
    panel.querySelectorAll('.sbHomeTile').forEach((tile) => {
        if (tile instanceof HTMLElement) {
            describeTile(tile);
        }
    });
}

/** A tile of one Home destination, which names its icon, title and voiced line. */
function createDestinationTile(key, onActivate) {
    const { icon, getLine, getTitle } = getHomeDestination(key);
    return createTile({ key, icon, title: getTitle(), line: getLine(), onActivate });
}

/** Safari does not focus a button on click, and the window returns focus to the element that had it. */
function openFromTile(tile, open) {
    tile.focus({ preventScroll: true });
    open();
}

/**
 * The Getting Started tile shows the progress of the state it is given. Once every step is resolved it shows a check
 * and the finished line instead of the checklist icon and line, and stays until the state hides it. A tile that the
 * state hides is removed from the row, so the tiles that are left share the row between them.
 * @param {HTMLElement} row
 * @param {ReturnType<typeof import('./getting-started.js').createGettingStartedState>} state
 * @param {() => void} openGettingStarted
 * @param {() => void} onRowChanged Runs after the tile came back, so the display mode applies to it.
 * @returns {() => void} Stops following the state.
 */
function mountGettingStartedTile(row, state, openGettingStarted, onRowChanged) {
    /** @type {{ tile: HTMLButtonElement, progress: HTMLElement, line: HTMLElement, glyph: HTMLElement } | null} */
    let current = null;

    function showProgress() {
        if (current) {
            current.progress.textContent = formatProgress(state.getResolvedCount(), state.getTotal());
        }
    }

    // Only the text and the icon change: Compact hides the line by its own attribute, which must survive.
    function showFinished() {
        if (!current) {
            return;
        }
        const finished = state.isFinished();
        const { icon, line } = getDestinationLook(GETTING_STARTED_KEY, { finished });
        current.glyph.className = `${icon} fa-fw`;
        current.line.textContent = line;
        current.tile.toggleAttribute('data-sb-getting-started-finished', finished);
    }

    function sync({ announce }) {
        if (state.isHidden()) {
            current?.tile.remove();
            current = null;
            return;
        }
        if (current) {
            showProgress();
            showFinished();
            return;
        }
        const { tile, line, glyph } = createDestinationTile(GETTING_STARTED_KEY, opened => openFromTile(opened, openGettingStarted));
        // The progress is the tile's own status, below the voiced line that the other tiles have as well.
        const progress = document.createElement('span');
        progress.className = 'sbHomeTileSub';
        progress.id = `sb-home-tile-${GETTING_STARTED_KEY}-progress`;
        tile.append(progress);
        describeTile(tile);
        current = { tile, progress, line, glyph };
        current.tile.dataset.sbHomeRegion = GETTING_STARTED_KEY;
        showProgress();
        showFinished();
        row.prepend(current.tile);
        if (announce) {
            onRowChanged();
        }
    }

    sync({ announce: false });
    return state.subscribe(() => sync({ announce: true }));
}

/**
 * Fills the tile row: Getting Started, Help and Bundled Extras. The listener on the state keeps the panel alive, so
 * the caller has to run the returned stop when it drops the panel.
 * @param {HTMLElement} panel The `.welcomePanel` root.
 * @param {object} options
 * @param {ReturnType<typeof import('./getting-started.js').createGettingStartedState>} options.state
 * @param {() => void} options.onRowChanged Applies the display mode again after a tile was added.
 * @param {() => void} options.openGettingStarted
 * @param {() => void} options.openBundledExtras
 * @param {() => void} options.openHelp
 * @returns {() => void} Stops following the state.
 */
export function mountTiles(panel, { state, onRowChanged, openGettingStarted, openBundledExtras, openHelp }) {
    const row = panel.querySelector('[data-sb-home-region="tiles"]');
    if (!row) {
        return () => {};
    }

    const { tile: help } = createDestinationTile('help', tile => openFromTile(tile, openHelp));
    const { tile: extras } = createDestinationTile('extras', tile => openFromTile(tile, openBundledExtras));

    row.replaceChildren(help, extras);
    return mountGettingStartedTile(row, state, openGettingStarted, onRowChanged);
}
