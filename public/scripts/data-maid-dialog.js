import { getRequestHeaders } from '../script.js';
import { VIDEO_EXTENSIONS } from './constants.js';
import { t } from './i18n.js';
import { callGenericPopup, Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { createBanner, loadBannerStyles } from './sillybunny-editor/banner.js'; // SillyBunny: the warning banner
import { adoptExpanderRow, releaseRowIds } from './sillybunny-editor/rows.js'; // SillyBunny: categories are expander rows
import { createSpinner } from './sillybunny-editor/status-page.js'; // SillyBunny: the shared spinner
import { renderTemplateAsync } from './templates.js';
import { humanFileSize, timestampToMoment } from './utils.js';

/**
 * @typedef {object} DataMaidReportResult
 * @property {import('../../src/endpoints/data-maid.js').DataMaidSanitizedReport} report - The sanitized report of the Data Maid.
 * @property {string} token - The token to use for the Data Maid report.
 */

/**
 * Data Maid Dialog class for managing the cleanup dialog interface.
 */
export class DataMaidDialog {
    constructor() {
        this.token = null;
        this.container = null;
        this.isScanning = false;
        // SillyBunny: tracks header controls, banner lifecycle, and window close across async scans and deletes.
        this.startButton = null;
        this.banner = null;
        this.isClosed = false;

        this.DATA_MAID_CATEGORIES = {
            files: {
                name: t`Files`,
                description: t`Files that are not associated with chat messages or Data Bank. WILL DELETE MANUAL UPLOADS!`,
            },
            images: {
                name: t`Images`,
                description: t`Images that are not associated with chat messages. WILL DELETE MANUAL UPLOADS!`,
            },
            chats: {
                name: t`Chats`,
                description: t`Chat files associated with deleted characters.`,
            },
            groupChats: {
                name: t`Group Chats`,
                description: t`Chat files associated with deleted groups.`,
            },
            avatarThumbnails: {
                name: t`Avatar Thumbnails`,
                description: t`Thumbnails for avatars of missing or deleted characters.`,
            },
            backgroundThumbnails: {
                name: t`Background Thumbnails`,
                description: t`Thumbnails for missing or deleted backgrounds.`,
            },
            personaThumbnails: {
                name: t`Persona Thumbnails`,
                description: t`Thumbnails for missing or deleted personas.`,
            },
            chatBackups: {
                name: t`Chat Backups`,
                description: t`Automatically generated chat backups.`,
            },
            settingsBackups: {
                name: t`Settings Backups`,
                description: t`Automatically generated settings backups.`,
            },
        };
    }

    /**
     * Returns a promise that resolves to the Data Maid report.
     * @returns {Promise<DataMaidReportResult>}
     * @private
     */
    async getReport() {
        const response = await fetch('/api/data-maid/report', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!response.ok) {
            throw new Error(`Error fetching Data Maid report: ${response.statusText}`);
        }

        return await response.json();
    }

    /**
     * Finalizes the Data Maid process by sending a request to the server.
     * @param {string|null} [token=this.token]
     * @returns {Promise<void>}
     * @private
     */
    async finalize(token = this.token) {
        if (!token) {
            return;
        }
        if (token === this.token) {
            this.token = null;
        }
        const response = await fetch('/api/data-maid/finalize', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ token }),
        });

        if (!response.ok) {
            throw new Error(`Error finalizing Data Maid: ${response.statusText}`);
        }
    }

    /**
     * Sets up the dialog UI elements and event listeners.
     * @private
     */
    async setupDialogUI() {
        const template = await renderTemplateAsync('dataMaidDialog');
        this.container = document.createElement('div');
        this.container.classList.add('dataMaidDialogContainer');
        this.container.innerHTML = template;

        // SillyBunny: the header holds the sources of the banner title and of Scan; frameHeader() places both in the Window frame.
        const header = this.container.querySelector('.dataMaidDialogHeader');
        const lines = [...header.querySelectorAll('.dataMaidHeaderInfo > [data-i18n]')].map(node => node.textContent.trim());
        // Chinese and Japanese end a sentence with full-width punctuation and put no space after it.
        const warning = lines.join(/[\u3000-\u303f\uff00-\uffef]$/.test(lines[0] ?? '') ? '' : ' ');
        this.banner = createBanner({ title: warning });
        this.banner.element.classList.add('dataMaidHeaderInfo');
        this.startButton = header.querySelector('.dataMaidStartButton');
        this.startButton.addEventListener('click', () => this.handleScanClick());
        header.remove();
    }

    /**
     * SillyBunny: Popup creates no `.sb-dialog__header-end` slot and keeps `.popup-body` scrollable, so mount
     * Scan in a trailing header slot and place the warning banner between the header bar and `.popup-body`.
     * @param {Popup} popup
     * @private
     */
    frameHeader(popup) {
        const header = popup.dlg.querySelector(':scope > .sb-dialog__header');
        if (!(header instanceof HTMLElement)) {
            this.container.querySelector('.dataMaidDialog').prepend(this.banner.element, this.startButton);
            this.banner.measure();
            return;
        }
        const existingEnd = header.querySelector(':scope > .sb-dialog__header-end');
        const headerEnd = existingEnd instanceof HTMLElement ? existingEnd : document.createElement('div');
        if (!existingEnd) {
            headerEnd.className = 'sb-dialog__header-end';
            header.append(headerEnd);
        }
        const chainClose = header.querySelector(':scope > .sb-dialog__chain-close');
        if (popup.closeButton.classList.contains('sb-dialog__back')) {
            headerEnd.prepend(this.startButton);
            if (chainClose instanceof HTMLElement) {
                headerEnd.append(chainClose);
            }
        } else {
            headerEnd.append(this.startButton, popup.closeButton);
        }
        header.after(this.banner.element);
        this.banner.measure();
    }

    /**
     * Handles the scan button click event.
     * @private
     */
    async handleScanClick() {
        if (this.isScanning) {
            toastr.warning(t`The scan is already running. Please wait for it to finish.`);
            return;
        }

        // SillyBunny: Scan is insensitive while it runs. Disabling a focused button drops its focus, so it takes the focus back when nothing else took it.
        const hadFocus = document.activeElement === this.startButton;
        const previousToken = this.token;
        this.token = null;
        if (previousToken) {
            void this.finalize(previousToken).catch(error => console.error('Error finalizing previous Data Maid report:', error));
        }
        try {
            const resultsList = this.container.querySelector('.dataMaidResultsList');
            // SillyBunny: the expander rows reserve the ids of their content until they are released.
            releaseRowIds(resultsList);
            resultsList.innerHTML = '';
            this.showSpinner();
            this.isScanning = true;
            this.startButton.disabled = true;

            const report = await this.getReport();

            if (this.isClosed) {
                if (report?.token) {
                    void this.finalize(report.token).catch(error => console.error('Error finalizing closed Data Maid report:', error));
                }
                return;
            }

            // SillyBunny: set the active token before streaming category rows so acting on an early row uses the new token.
            this.token = report.token;
            this.hideSpinner();
            await this.renderReport(report, resultsList);
        } catch (error) {
            this.hideSpinner();
            if (!this.isClosed) {
                toastr.error(t`An error has occurred. Check the console for details.`);
            }
            console.error('Error generating Data Maid report:', error);
        } finally {
            this.isScanning = false;
            this.startButton.disabled = false;
            const focused = document.activeElement;
            if (!this.isClosed && this.startButton.isConnected && hadFocus && (!focused || focused === document.body || focused === this.startButton.closest('dialog'))) {
                this.startButton.focus({ preventScroll: true });
            }
        }
    }

    /**
     * Shows the loading spinner and hides the placeholder.
     * @private
     */
    showSpinner() {
        const spinner = this.container.querySelector('.dataMaidSpinner');
        const placeholder = this.container.querySelector('.dataMaidPlaceholder');
        placeholder.classList.add('displayNone');
        // SillyBunny: the shared spinner in place of a spinning glyph; a new one each time restarts its delay.
        spinner.replaceChildren(createSpinner({ label: t`Scanning`, large: true }));
        spinner.classList.remove('displayNone');
    }

    /**
     * Hides the loading spinner.
     * @private
     */
    hideSpinner() {
        const spinner = this.container.querySelector('.dataMaidSpinner');
        spinner.classList.add('displayNone');
    }

    /**
     * Renders the Data Maid report into the results list.
     * @param {DataMaidReportResult} report
     * @param {Element} resultsList
     * @private
     */
    async renderReport(report, resultsList) {
        for (const [prop, data] of Object.entries(this.DATA_MAID_CATEGORIES)) {
            if (this.isClosed) {
                return;
            }
            const category = await this.renderCategory(prop, data.name, data.description, report.report[prop]);
            if (!category) {
                continue;
            }
            if (this.isClosed) {
                releaseRowIds(category);
                return;
            }
            this.container.querySelector('.dataMaidPlaceholder')?.classList.add('displayNone');
            resultsList.appendChild(category);
        }
        if (!this.isClosed) {
            this.displayEmptyPlaceholder();
        }
    }

    /**
     * Displays a placeholder message if no items are found in the results list.
     * @private
     */
    displayEmptyPlaceholder() {
        const resultsList = this.container.querySelector('.dataMaidResultsList');
        if (resultsList.children.length === 0) {
            const placeholder = this.container.querySelector('.dataMaidPlaceholder');
            placeholder.classList.remove('displayNone');
            placeholder.textContent = t`No items found to clean up. Come back later!`;
        }
    }

    /**
     * Renders a single Data Maid category into a DOM element.
     * @param {string} prop Property name for the category
     * @param {string} name Name of the category
     * @param {string} description Description of the category
     * @param {import('../../src/endpoints/data-maid.js').DataMaidSanitizedRecord[]} items List of items in the category
     * @return {Promise<Element|null>} A promise that resolves to a DOM element containing the rendered category
     * @private
     */
    async renderCategory(prop, name, description, items) {
        if (!Array.isArray(items) || items.length === 0) {
            return null;
        }

        const viewModel = {
            name: name,
            description: description,
            ...this.getTotals(items),
            items: items.sort((a, b) => b.mtime - a.mtime).map(item => ({
                ...item,
                size: humanFileSize(item.size),
                date: timestampToMoment(item.mtime).format('L LT'),
            })),
        };

        const template = await renderTemplateAsync('dataMaidCategory', viewModel);
        // SillyBunny: the category row is a direct child of the boxed list, so the list draws its separators and corners.
        const holder = document.createElement('template');
        holder.innerHTML = template;
        const categoryElement = holder.content.firstElementChild;
        if (!categoryElement) {
            return null;
        }
        adoptExpanderRow(categoryElement);
        categoryElement.querySelectorAll('.dataMaidItemView').forEach(button => {
            button.addEventListener('click', async () => {
                const item = button.closest('.dataMaidItem');
                const hash = item?.getAttribute('data-hash');
                const itemName = items.find(i => i.hash === hash)?.name;
                if (hash) {
                    await this.view(prop, hash, itemName);
                }
            });
        });
        categoryElement.querySelectorAll('.dataMaidItemDownload').forEach(button => {
            button.addEventListener('click', async () => {
                const item = button.closest('.dataMaidItem');
                const hash = item?.getAttribute('data-hash');
                if (hash) {
                    await this.download(items, hash);
                }
            });
        });
        // SillyBunny: serialize category-wide Delete All against single-item deletes in the same category so concurrent unlinks cannot collide or detach an active confirmation trigger.
        const deleteAllButtons = Array.from(categoryElement.querySelectorAll('.dataMaidDeleteAll'));
        const itemDeleteButtons = Array.from(categoryElement.querySelectorAll('.dataMaidItemDelete'));
        let deletingAll = false;
        const deletingItems = new Set();
        const syncDeleteDisabled = () => {
            const blockAll = deletingAll || deletingItems.size > 0;
            for (const btn of deleteAllButtons) {
                btn.disabled = blockAll;
            }
            for (const btn of itemDeleteButtons) {
                btn.disabled = deletingAll || deletingItems.has(btn);
            }
        };
        deleteAllButtons.forEach(button => {
            let pending = false;
            button.addEventListener('click', async (event) => {
                event.stopPropagation();
                if (pending || deletingAll || deletingItems.size > 0 || button.disabled) {
                    return;
                }
                pending = true;
                let startedDelete = false;
                try {
                    const confirm = await Popup.show.confirm(t`Are you sure?`, t`This will permanently delete all files in this category. THIS CANNOT BE UNDONE!`, {
                        okButton: t`Delete`,
                        // SillyBunny: destructive cleanup must focus Cancel and never confirm on Return.
                        defaultResult: POPUP_RESULT.NEGATIVE,
                        onOpening: popup => popup.okButton.classList.add('is-destructive'),
                    });
                    if (!confirm || this.isClosed || !categoryElement.isConnected || deletingAll || deletingItems.size > 0) {
                        return;
                    }

                    startedDelete = true;
                    deletingAll = true;
                    syncDeleteDisabled();
                    const hashes = items.map(item => item.hash).filter(hash => hash);
                    // SillyBunny: keep the category on a failed delete instead of hiding files that remain on disk; upstream removes the row unconditionally.
                    if (!(await this.delete(hashes))) {
                        if (!this.isClosed && categoryElement.isConnected) {
                            toastr.error(t`An error has occurred. Check the console for details.`);
                        }
                        return;
                    }

                    if (!this.isClosed && categoryElement.isConnected) {
                        this.removeCategory(categoryElement);
                    }
                } finally {
                    pending = false;
                    if (startedDelete) {
                        deletingAll = false;
                        syncDeleteDisabled();
                    }
                    const focused = document.activeElement;
                    if (!this.isClosed && button.isConnected && (!focused || focused === document.body || focused === button.closest('dialog'))) {
                        button.focus({ preventScroll: true });
                    }
                }
            });
        });
        itemDeleteButtons.forEach(button => {
            let pending = false;
            button.addEventListener('click', async () => {
                const item = button.closest('.dataMaidItem');
                const hash = item?.getAttribute('data-hash');
                if (!hash || pending || deletingAll || deletingItems.has(button) || button.disabled) {
                    return;
                }
                pending = true;
                let startedDelete = false;
                try {
                    const confirm = await Popup.show.confirm(t`Are you sure?`, t`This will permanently delete the file. THIS CANNOT BE UNDONE!`, {
                        okButton: t`Delete`,
                        // SillyBunny: destructive cleanup must focus Cancel and never confirm on Return.
                        defaultResult: POPUP_RESULT.NEGATIVE,
                        onOpening: popup => popup.okButton.classList.add('is-destructive'),
                    });
                    if (!confirm || this.isClosed || !item.isConnected || deletingAll || deletingItems.has(button)) {
                        return;
                    }
                    startedDelete = true;
                    deletingItems.add(button);
                    syncDeleteDisabled();
                    if (await this.delete([hash])) {
                        if (this.isClosed || !item.isConnected) {
                            return;
                        }
                        // SillyBunny: the removed row held the focused Delete button, so the focus moves to the Delete button of a neighbouring row.
                        const neighbour = item.nextElementSibling ?? item.previousElementSibling;
                        item.remove();
                        const itemIndex = items.findIndex(i => i.hash === hash);
                        if (itemIndex !== -1) {
                            items.splice(itemIndex, 1);
                        }
                        if (items.length === 0) {
                            this.removeCategory(categoryElement);
                        } else {
                            // SillyBunny: the totals are part of the toggle's name, so they follow the remaining files.
                            const totals = this.getTotals(items);
                            categoryElement.querySelector('.dataMaidCategoryCount').textContent = String(totals.totalItems);
                            categoryElement.querySelector('.dataMaidCategorySize').textContent = totals.totalSize;
                            neighbour?.querySelector('.dataMaidItemDelete')?.focus({ preventScroll: true });
                        }
                    } else if (!this.isClosed && item.isConnected) {
                        // SillyBunny: surface delete failures in the UI because upstream only logs them to the console.
                        toastr.error(t`An error has occurred. Check the console for details.`);
                    }
                } finally {
                    pending = false;
                    if (startedDelete) {
                        deletingItems.delete(button);
                        syncDeleteDisabled();
                    }
                    const focused = document.activeElement;
                    if (!this.isClosed && button.isConnected && (!focused || focused === document.body || focused === button.closest('dialog'))) {
                        button.focus({ preventScroll: true });
                    }
                }
            });
        });
        return categoryElement;
    }

    /**
     * SillyBunny: shared between initial category render and post-delete count updates.
     * @param {{ size: number }[]} items
     * @returns {{ totalItems: number, totalSize: string }}
     * @private
     */
    getTotals(items) {
        return {
            totalItems: items.length,
            totalSize: humanFileSize(items.reduce((sum, item) => sum + item.size, 0)),
        };
    }

    /**
     * SillyBunny: releases the expander's reserved row ids and restores focus after a deleted category drops it to `<body>`.
     * @param {Element} categoryElement
     * @private
     */
    removeCategory(categoryElement) {
        const neighbour = categoryElement.nextElementSibling ?? categoryElement.previousElementSibling;
        releaseRowIds(categoryElement);
        categoryElement.remove();
        this.displayEmptyPlaceholder();
        const target = neighbour?.querySelector('.dataMaidToggleCategory') ?? this.startButton;
        target?.focus({ preventScroll: true });
    }

    /**
     * Constructs the URL for viewing an item by its hash.
     * @param {string} hash Hash of the item to view
     * @returns {string} URL to view the item
     * @private
     */
    getViewUrl(hash) {
        return `/api/data-maid/view?hash=${encodeURIComponent(hash)}&token=${encodeURIComponent(this.token)}`;
    }

    /**
     * Downloads an item by its hash.
     * @param {import('../../src/endpoints/data-maid.js').DataMaidSanitizedRecord[]} items List of items in the category
     * @param {string} hash Hash of the item to download
     * @private
     */
    async download(items, hash) {
        const item = items.find(i => i.hash === hash);
        if (!item) {
            return;
        }
        const url = this.getViewUrl(hash);
        const a = document.createElement('a');
        a.href = url;
        a.download = item?.name || hash;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }

    /**
     * Opens the item view for a specific hash.
     * @param {string} prop Property name for the category
     * @param {string} hash Item hash to view
     * @param {string} name Name of the item to view
     * @private
     */
    async view(prop, hash, name) {
        const url = this.getViewUrl(hash);
        const isImage = ['images', 'avatarThumbnails', 'backgroundThumbnails'].includes(prop);
        const element = isImage
            ? await this.getViewElement(url, name)
            : await this.getTextViewElement(url);
        // SillyBunny: keep the viewer in the shared Window page stack.
        await callGenericPopup(element, POPUP_TYPE.DISPLAY, '', { large: true, wide: true, tier: 'window', title: name });
    }

    /**
     * Deletes an item by its file path hash.
     * @param {string[]} hashes Hashes of items to delete
     * @return {Promise<boolean>} True if the deletion was successful, false otherwise
     * @private
     */
    async delete(hashes) {
        try {
            const response = await fetch('/api/data-maid/delete', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ hashes: hashes, token: this.token }),
            });

            if (!response.ok) {
                throw new Error(`Error deleting item: ${response.statusText}`);
            }

            return true;
        } catch (error) {
            console.error('Error deleting item:', error);
            return false;
        }
    }

    /**
     * Gets a media element for viewing images or videos.
     * @param {string} url View URL
     * @param {string} name Name of the file
     * @returns {Promise<HTMLElement>} Image element
     * @private
     */
    async getViewElement(url, name) {
        const isVideo = VIDEO_EXTENSIONS.includes(name.split('.').pop());
        const mediaElement = document.createElement(isVideo ? 'video' : 'img');
        if (mediaElement instanceof HTMLVideoElement) {
            mediaElement.controls = true;
        }
        mediaElement.src = url;
        mediaElement.classList.add('dataMaidImageView');
        return mediaElement;
    }

    /**
     * Gets an iframe element for viewing text content.
     * @param {string} url View URL
     * @returns {Promise<HTMLTextAreaElement>} Frame element
     * @private
     */
    async getTextViewElement(url) {
        const response = await fetch(url);
        const text = await response.text();
        const element = document.createElement('textarea');
        element.classList.add('dataMaidTextView');
        element.readOnly = true;
        element.textContent = text;
        return element;
    }

    /**
     * Opens the Data Maid dialog and handles the interaction.
     */
    async open() {
        this.isClosed = false;
        await this.setupDialogUI();
        // SillyBunny: present the cleanup report in the shared Window frame.
        const title = document.getElementById('data_maid_button')?.textContent.trim();
        // SillyBunny: a boxed list without a heading names itself (DESIGN.md, Boxed Lists and Rows).
        if (title) this.container.querySelector('.dataMaidResultsList').setAttribute('aria-label', title);
        await loadBannerStyles();
        try {
            await callGenericPopup(this.container, POPUP_TYPE.TEXT, '', {
                wide: true,
                large: true,
                tier: 'window',
                title,
                onOpening: popup => this.frameHeader(popup),
                onClose: popup => {
                    this.isClosed = true;
                    releaseRowIds(popup.content);
                },
            });
        } finally {
            this.isClosed = true;
            this.banner.destroy();
        }

        if (this.token) {
            await this.finalize();
        }
    }
}
