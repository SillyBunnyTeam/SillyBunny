/**
 * SillyBunny sliding subpage stack.
 *
 * GNOME Settings presents a section as a list of rows; picking one slides a detail page in from the
 * right edge over the list, and the back button slides it out again. This module is that stack, and
 * nothing else: it takes a list page and a detail page, animates between them, and keeps the two
 * scrollers and the focus history in order.
 *
 * Why a stack rather than accordions: Backend and Customize panels author their
 * settings as `inline-drawer`s nested many levels deep (Extensions), four providers' blocks
 * side by side (Connections), or a preset manager taller than the panel (Prompting). Expanding one
 * pushes everything below it off-screen and there is no way back to the section that owned it, so
 * the pages read as one long scroll with no structure. A stack gives every section the full panel
 * height and a single, always-available way back.
 *
 * The markup stays where it is: a detail page moves the section's own subtree into the detail body
 * on open and returns it to its authored position on close. Ids, listeners, jQuery data, and the
 * global lookups extension code performs on these containers all keep working, because the nodes are
 * moved rather than cloned.
 *
 * The transition animates `transform` and `opacity` only, so it stays on the compositor, and it is
 * dropped entirely under `prefers-reduced-motion: reduce`.
 */

import { createPrefGroup, createRow, releaseRowIds } from './sillybunny-editor/rows.js';
import { promoteTransitionClass } from './sillybunny-motion.js';

/** Marks the stack so the stylesheet can scope to it. */
const SB_SUBPAGE_ATTRIBUTE = 'data-sb-subpage';

/**
 * The authored wrapper holding the panel's sections while they are not on a page.
 *
 * It is kept in the document so the ids inside it keep resolving, but it is out of the layout, so
 * everything inside it measures zero. Anything deciding whether a section has content to show has to
 * stop reading at this boundary.
 */
const SB_SUBPAGE_STORE_CLASS = 'sb-subpage-store';

/** The distance the list recedes by when a detail page covers it, matching GNOME's push. */
const SB_SUBPAGE_LIST_SHIFT = '26%';

/** How long the slide takes, in milliseconds. Matches `--sb-subpage-duration` in the stylesheet. */
const SB_SUBPAGE_DURATION = 180;

/**
 * Whether the slide should be skipped.
 *
 * @returns {boolean}
 */
function prefersReducedMotion() {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * One row in a stack's list page.
 *
 * @typedef {object} SubpageRow
 * @property {string} id stable key, used by {@link SubpageStack#open}
 * @property {string} label the row's title
 * @property {string} [description] the row's second line
 * @property {string} [descriptionKey] localization key for the row's description
 * @property {string} [icon] a Font Awesome Free solid class (`fa-bug`) for the row's leading glyph; decorative, so the row's title names it
 * @property {{id: string, title: string}} [group] the titled group the row is listed under
 * @property {boolean} [builtIn] whether the section is one SillyBunny ships, so its page gets the shared rows
 * @property {() => (HTMLElement|null)} [source] the section to move into the detail page on open
 * @property {() => void} [onOpen] run before the slide, to drive the control the row stands for
 * @property {() => boolean} [isAvailable] whether the row should be shown at all
 */

/**
 * A row set's identity, for telling a real refresh from the observer seeing this stack's own moves.
 *
 * @param {SubpageRow[]} rows
 * @returns {string}
 */
function signatureOf(rows) {
    return rows.map(row => row.id).join('|');
}

/**
 * A list page and a detail page that slide over one another.
 */
export class SubpageStack {
    /**
     * @param {HTMLElement} host the panel the stack is mounted in
     * @param {{name?: string, backLabel?: string, onContent?: (content: HTMLElement, row: SubpageRow) => void}} [options]
     *     `backLabel` is the translated name of the Back button, which carries an icon only.
     */
    constructor(host, options = {}) {
        /** @type {HTMLElement} */
        this.host = host;
        /** @type {SubpageRow[]} */
        this.rows = [];
        /** @type {string} the id signature of the rows currently on the list page */
        this.signature = '';
        /** @type {Map<string, HTMLElement>} the row element per id */
        this.rowElements = new Map();
        /** @type {Map<string, {section: HTMLElement, list: HTMLElement}>} the elements per group id */
        this.groupElements = new Map();
        /** @type {HTMLElement|null} the section currently moved into the detail page */
        this.moved = null;
        /** @type {{parent: Node, next: Node|null}|null} where it came from */
        this.movedFrom = null;
        /** @type {string|null} */
        this.openRowId = null;
        /** @type {HTMLElement|null} */
        this.lastTrigger = null;
        /** @type {(() => void)|null} teardown hook, set by the panel that mounts the stack */
        this.onDestroy = null;
        /** @type {((content: HTMLElement, row: SubpageRow) => void)|null} runs on each detail page */
        this.onContent = options.onContent ?? null;
        /** @type {(() => ({rows?: object[]}|null))|null} a refresh that arrived while a page was open */
        this.pendingRebuild = null;
        /** @type {number|null} fallback for the detail page's exit transition */
        this.pendingCloseTimer = null;
        /** @type {((event: TransitionEvent) => void)|null} */
        this.pendingCloseTransition = null;
        /** @type {(() => void)|null} */
        this.clearSlidePromotion = null;

        /** @type {string} */
        this.name = options.name ?? 'stack';

        this.root = document.createElement('div');
        this.root.className = 'sb-subpage';
        this.root.setAttribute(SB_SUBPAGE_ATTRIBUTE, this.name);

        this.list = document.createElement('div');
        this.list.className = 'sb-subpage-list';

        /** The groups that belong to the page itself, above the groups the stack lists. */
        this.listLead = document.createElement('div');
        this.listLead.className = 'sb-subpage-list-lead';

        this.listBody = document.createElement('div');
        this.listBody.className = 'sb-subpage-list-body';

        this.list.append(this.listLead, this.listBody);

        this.detail = document.createElement('div');
        this.detail.className = 'sb-subpage-detail';
        this.detail.setAttribute('aria-hidden', 'true');

        this.detailBar = document.createElement('div');
        this.detailBar.className = 'sb-subpage-detail-bar';

        this.detailTitle = document.createElement('div');
        this.detailTitle.className = 'sb-subpage-detail-title';

        this.detailDescription = document.createElement('small');
        this.detailDescription.className = 'sb-subpage-detail-description';

        this.backButton = document.createElement('button');
        this.backButton.type = 'button';
        this.backButton.className = 'sb-subpage-back';
        this.backButton.innerHTML = '<i class="fa-solid fa-chevron-left" aria-hidden="true"></i>';
        this.backButton.title = options.backLabel ?? 'Back';
        this.backButton.setAttribute('aria-label', this.backButton.title);
        this.backButton.addEventListener('click', event => {
            event.stopPropagation();
            this.close();
        });

        const detailHeading = document.createElement('div');
        detailHeading.className = 'sb-subpage-detail-heading';
        detailHeading.append(this.detailTitle, this.detailDescription);

        this.detailBar.append(this.backButton, detailHeading);

        this.detailBody = document.createElement('div');
        this.detailBody.className = 'sb-subpage-detail-body';

        this.detail.append(this.detailBar, this.detailBody);

        this.root.append(this.list, this.detail);
        this.host.append(this.root);

        this.onKeyDown = event => {
            if (event.key === 'Escape' && this.isOpen()) {
                event.stopPropagation();
                this.close();
            }
        };
        this.root.addEventListener('keydown', this.onKeyDown);
    }

    /**
     * Replaces the list page's rows.
     *
     * @param {SubpageRow[]} rows
     */
    setRows(rows) {
        this.rows = rows;
        this.signature = signatureOf(rows);
        this.rowElements.clear();
        this.groupElements.clear();
        for (const group of this.listBody.children) releaseRowIds(group);
        this.listBody.replaceChildren();

        for (const row of rows) {
            let prefix;
            if (row.icon) {
                prefix = document.createElement('i');
                prefix.className = `fa-solid ${row.icon} sb-subpage-row-icon`;
                prefix.setAttribute('aria-hidden', 'true');
            }
            const { row: button } = createRow({
                label: row.label,
                subtitle: row.description,
                field: row.id,
                prefix,
                activatable: true,
                onActivate: () => this.open(row.id),
            });
            button.classList.add('sb-subpage-row');
            button.dataset.sbSubpageRow = row.id;
            button.addEventListener('click', event => event.stopPropagation());
            if (row.description && row.descriptionKey) {
                button.querySelector('.ds-row-subtitle').dataset.i18n = row.descriptionKey;
            }

            this.rowElements.set(row.id, button);
            this.getGroupList(row.group).appendChild(button);
        }

        this.sync();
    }

    /**
     * The boxed list that holds a group's rows, built when the first row of the group is placed.
     * Rows without a group share one list that has no heading.
     *
     * @param {{id: string, title: string}} [group]
     * @returns {HTMLElement}
     */
    getGroupList(group) {
        const key = group?.id ?? '';
        const existing = this.groupElements.get(key);
        if (existing) {
            return existing.list;
        }

        const built = createPrefGroup({ title: group?.title, field: `subpage-${key || 'rows'}` });
        const { section, group: list } = built;
        section.classList.add('sb-subpage-group');
        if (group) {
            section.dataset.sbSubpageGroup = group.id;
            section.querySelector('.ds-pref-group-heading').dataset.i18n = group.title;
        }

        this.listBody.appendChild(section);
        this.groupElements.set(key, { section, list });
        return list;
    }

    /**
     * Shows or hides rows whose section is not currently present.
     *
     * Extensions mount into their containers after the panel is built, so the list is refreshed
     * rather than built once. A row with no `isAvailable` is always shown.
     */
    sync() {
        for (const row of this.rows) {
            const element = this.rowElements.get(row.id);
            if (!element) {
                continue;
            }
            const available = row.isAvailable ? row.isAvailable() : true;
            element.hidden = !available;
        }

        // A group with no row to show would leave its heading over an empty box.
        for (const { section, list } of this.groupElements.values()) {
            section.hidden = !list.querySelector(':scope > .sb-subpage-row:not([hidden])');
        }
    }

    /**
     * Rebuilds the list from a fresh descriptor read.
     *
     * Extensions discovers its rows from the DOM as its containers mount, so the list is refreshed
     * rather than captured once. A refresh that would find the same rows is not a rebuild: the
     * observer sees the moves this stack makes itself, and rebuilding on those would close the page a
     * user just opened. A refresh that does differ is held until the page is put away and re-read
     * then, because a read taken now would miss the section the detail page is holding.
     *
     * @param {{rows?: object[]}|null|(() => ({rows?: object[]}|null))} built rows, or a re-read
     */
    rebuild(built) {
        const read = typeof built === 'function' ? built : () => built;
        const rows = read()?.rows;
        if (!rows?.length) {
            return;
        }

        // Availability is read from the panel rather than from the row set: upstream shows and hides
        // the sections by API, so the same rows can gain and lose content while the list is on screen
        // and the signature never changes.
        this.sync();

        if (signatureOf(rows) === this.signature) {
            return;
        }

        if (this.isOpen()) {
            this.pendingRebuild = read;
            return;
        }

        this.setRows(rows);
    }

    /**
     * Records a teardown hook run by {@link SubpageStack#destroy}.
     *
     * @param {() => void} hook
     */
    observeWith(hook) {
        const previous = this.onDestroy;
        this.onDestroy = () => {
            previous?.();
            hook();
        };
    }

    /**
     * @returns {boolean}
     */
    isOpen() {
        return this.openRowId !== null;
    }

    promoteDuringSlide() {
        this.clearSlidePromotion?.();
        this.clearSlidePromotion = promoteTransitionClass([this.list, this.detail], this.detail, 'transform, opacity', { timeout: SB_SUBPAGE_DURATION + 80 });
    }

    /**
     * Slides the detail page in over the list.
     *
     * @param {string} rowId
     */
    open(rowId) {
        if (this.pendingCloseTimer !== null) {
            this.finishClose();
        }

        const row = this.rows.find(candidate => candidate.id === rowId);
        if (!row) {
            return;
        }

        // Re-opening the page already on screen (a search jump into it) must not move its section
        // again: that would record the detail body as where it came from, and the next close would
        // put it back there and then empty the body, dropping the section from the document.
        if (this.openRowId === rowId) {
            return;
        }

        if (this.isOpen()) {
            this.close({ restoreFocus: false, instant: true });
        }

        this.lastTrigger = this.rowElements.get(rowId) ?? null;
        this.openRowId = rowId;

        // A row can stand for a control rather than a section: picking a provider has to move the
        // picker too, or the page a user reads is not the page upstream believes is active. The hook
        // runs before the slide so the detail page's content is already the right one when it lands.
        row.onOpen?.();

        // Reset scroll while the detail body is still empty so setting scrollTop never forces a
        // layout pass on the freshly moved section.
        if (this.detail.scrollTop !== 0) {
            this.detail.scrollTop = 0;
        }

        this.detailTitle.textContent = row.label;
        this.detailDescription.textContent = row.description ?? '';
        if (row.descriptionKey) {
            this.detailDescription.dataset.i18n = row.descriptionKey;
        } else {
            delete this.detailDescription.dataset.i18n;
        }
        this.detailDescription.hidden = !row.description;

        const source = row.source?.() ?? null;
        if (source instanceof HTMLElement) {
            // Remember where it sat, so closing puts it back in the same place rather than at the
            // end of its parent: the settings order pass and upstream code both care about order.
            this.movedFrom = { parent: source.parentNode, next: source.nextSibling };
            this.moved = source;
            this.detailBody.appendChild(source);
            source.classList.add('sb-subpage-detail-content');

            // The section is presented by whoever mounts the stack, and it is only in its final
            // place now: a panel defaulting to another provider sits in a subtree upstream hid, and
            // what its headings mean depends on what is above them in the document.
            this.onContent?.(source, row);
        }

        const reduced = prefersReducedMotion();
        if (!reduced) {
            this.detail.classList.remove('sb-subpage-detail--instant');
            this.promoteDuringSlide();
        } else {
            this.clearSlidePromotion?.();
            this.detail.classList.add('sb-subpage-detail--instant');
        }

        this.root.classList.add('sb-subpage--open');
        this.list.setAttribute('aria-hidden', 'true');
        this.detail.setAttribute('aria-hidden', 'false');

        this.backButton.focus({ preventScroll: true });
    }

    /**
     * Slides the detail page back out and returns its section after the exit transition.
     *
     * @param {{restoreFocus?: boolean, instant?: boolean}} [options]
     */
    close(options = {}) {
        if (!this.isOpen()) {
            if (options.instant) {
                this.finishClose();
            }
            return;
        }

        this.openRowId = null;
        this.root.classList.remove('sb-subpage--open');
        this.list.setAttribute('aria-hidden', 'false');
        this.detail.setAttribute('aria-hidden', 'true');

        const shouldCloseImmediately = options.instant || prefersReducedMotion();
        if (shouldCloseImmediately) {
            this.finishClose();
        } else {
            this.promoteDuringSlide();
            this.pendingCloseTransition = event => {
                if (event.target === this.detail && event.propertyName === 'transform') {
                    this.finishClose();
                }
            };
            this.detail.addEventListener('transitionend', this.pendingCloseTransition);
            this.detail.addEventListener('transitioncancel', this.pendingCloseTransition);
            this.pendingCloseTimer = window.setTimeout(() => this.finishClose(), SB_SUBPAGE_DURATION + 50);
        }

        const trigger = this.lastTrigger;
        this.lastTrigger = null;
        if (options.restoreFocus !== false && trigger?.isConnected) {
            trigger.focus({ preventScroll: true });
        }
    }

    /**
     * Finishes a detail page exit and restores its section to the authored DOM position.
     */
    finishClose() {
        this.clearSlidePromotion?.();
        if (this.pendingCloseTimer !== null) {
            window.clearTimeout(this.pendingCloseTimer);
            this.pendingCloseTimer = null;
        }
        if (this.pendingCloseTransition) {
            this.detail.removeEventListener('transitionend', this.pendingCloseTransition);
            this.detail.removeEventListener('transitioncancel', this.pendingCloseTransition);
            this.pendingCloseTransition = null;
        }

        if (this.moved && this.movedFrom) {
            const { parent, next } = this.movedFrom;
            this.moved.classList.remove('sb-subpage-detail-content');
            if (next && next.parentNode === parent) {
                parent.insertBefore(this.moved, next);
            } else if (parent) {
                parent.appendChild(this.moved);
            }
            this.moved = null;
            this.movedFrom = null;
        }

        this.detailBody.replaceChildren();

        // A refresh held while the page was open can be read once its section is back in the panel.
        const pending = this.pendingRebuild;
        this.pendingRebuild = null;
        const rows = pending?.()?.rows;
        if (rows?.length) {
            this.setRows(rows);
        }
    }

    /**
     * Removes the stack and restores anything it moved, so a panel can be torn down cleanly.
     */
    destroy() {
        this.close({ restoreFocus: false, instant: true });
        this.onDestroy?.();
        this.onDestroy = null;        this.root.removeEventListener('keydown', this.onKeyDown);
        this.root.remove();
    }
}

/**
 * Builds a stack inside a panel.
 *
 * @param {HTMLElement} host
 * @param {{name?: string, backLabel?: string, onContent?: (content: HTMLElement, row: SubpageRow) => void}} [options]
 * @returns {SubpageStack}
 */
export function createSubpageStack(host, options = {}) {
    return new SubpageStack(host, options);
}

export { SB_SUBPAGE_ATTRIBUTE, SB_SUBPAGE_DURATION, SB_SUBPAGE_LIST_SHIFT, SB_SUBPAGE_STORE_CLASS };
