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
        this.startButton = null;
        this.banner = null;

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
     * @returns {Promise<void>}
     * @private
     */
    async finalize() {
        const response = await fetch('/api/data-maid/finalize', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ token: this.token }),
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
     * SillyBunny: puts Scan in the header bar before Close, and the banner under the header bar, outside the scrolling body.
     * @param {Popup} popup
     * @private
     */
    frameHeader(popup) {
        const header = popup.dlg.querySelector(':scope > .sb-dialog__header');
        if (!(header instanceof HTMLElement)) {
            this.container.querySelector('.dataMaidDialog').prepend(this.banner.element, this.startButton);
            return;
        }
        const headerEnd = document.createElement('div');
        headerEnd.className = 'sb-dialog__header-end';
        headerEnd.append(this.startButton, popup.closeButton);
        header.append(headerEnd);
        header.after(this.banner.element);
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
        try {
            const resultsList = this.container.querySelector('.dataMaidResultsList');
            // SillyBunny: the expander rows reserve the ids of their content until they are released.
            releaseRowIds(resultsList);
            resultsList.innerHTML = '';
            this.showSpinner();
            this.isScanning = true;
            this.startButton.disabled = true;

            const report = await this.getReport();

            this.hideSpinner();
            await this.renderReport(report, resultsList);
            this.token = report.token;
        } catch (error) {
            this.hideSpinner();
            toastr.error(t`An error has occurred. Check the console for details.`);
            console.error('Error generating Data Maid report:', error);
        } finally {
            this.isScanning = false;
            this.startButton.disabled = false;
            const focused = document.activeElement;
            if (hadFocus && (!focused || focused === document.body || focused === this.startButton.closest('dialog'))) {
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
            const category = await this.renderCategory(prop, data.name, data.description, report.report[prop]);
            if (!category) {
                continue;
            }
            resultsList.appendChild(category);
        }
        this.displayEmptyPlaceholder();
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
        categoryElement.querySelectorAll('.dataMaidDeleteAll').forEach(button => {
            button.addEventListener('click', async (event) => {
                event.stopPropagation();
                const confirm = await Popup.show.confirm(t`Are you sure?`, t`This will permanently delete all files in this category. THIS CANNOT BE UNDONE!`, {
                    okButton: t`Delete`,
                    // SillyBunny: destructive cleanup must focus Cancel and never confirm on Return.
                    defaultResult: POPUP_RESULT.NEGATIVE,
                    onOpening: popup => popup.okButton.classList.add('is-destructive'),
                });
                if (!confirm) {
                    return;
                }

                const hashes = items.map(item => item.hash).filter(hash => hash);
                // SillyBunny: a failed delete keeps the category and says so, instead of showing the files as gone.
                if (!(await this.delete(hashes))) {
                    toastr.error(t`An error has occurred. Check the console for details.`);
                    return;
                }

                this.removeCategory(categoryElement);
            });
        });
        categoryElement.querySelectorAll('.dataMaidItemDelete').forEach(button => {
            button.addEventListener('click', async () => {
                const item = button.closest('.dataMaidItem');
                const hash = item?.getAttribute('data-hash');
                if (hash) {
                    const confirm = await Popup.show.confirm(t`Are you sure?`, t`This will permanently delete the file. THIS CANNOT BE UNDONE!`, {
                        okButton: t`Delete`,
                        // SillyBunny: destructive cleanup must focus Cancel and never confirm on Return.
                        defaultResult: POPUP_RESULT.NEGATIVE,
                        onOpening: popup => popup.okButton.classList.add('is-destructive'),
                    });
                    if (!confirm) {
                        return;
                    }
                    if (await this.delete([hash])) {
                        // SillyBunny: the removed row held the focused Delete button, so the focus moves to the Delete button of a neighbouring row.
                        const neighbour = item.nextElementSibling ?? item.previousElementSibling;
                        item.remove();
                        items.splice(items.findIndex(i => i.hash === hash), 1);
                        if (items.length === 0) {
                            this.removeCategory(categoryElement);
                        } else {
                            // SillyBunny: the totals are part of the toggle's name, so they follow the remaining files.
                            const totals = this.getTotals(items);
                            categoryElement.querySelector('.dataMaidCategoryCount').textContent = String(totals.totalItems);
                            categoryElement.querySelector('.dataMaidCategorySize').textContent = totals.totalSize;
                            neighbour?.querySelector('.dataMaidItemDelete')?.focus({ preventScroll: true });
                        }
                    } else {
                        // SillyBunny: a failed delete says so.
                        toastr.error(t`An error has occurred. Check the console for details.`);
                    }
                }
            });
        });
        return categoryElement;
    }

    /**
     * SillyBunny: the count and the total size of a category's files.
     * @param {{ size: number }[]} items Items of the category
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
     * SillyBunny: removes a category row and releases the ids its expander reserved. The removed row held the focused button,
     * so the focus moves to the toggle of the next category, else of the one before, else to Scan.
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
        await this.setupDialogUI();
        // SillyBunny: present the cleanup report in the shared Window frame.
        const title = document.getElementById('data_maid_button')?.textContent.trim();
        // SillyBunny: a boxed list without a heading names itself (DESIGN.md, Boxed Lists and Rows).
        if (title) this.container.querySelector('.dataMaidResultsList').setAttribute('aria-label', title);
        await loadBannerStyles();
        await callGenericPopup(this.container, POPUP_TYPE.TEXT, '', {
            wide: true,
            large: true,
            tier: 'window',
            title,
            onOpening: popup => this.frameHeader(popup),
            onClose: popup => releaseRowIds(popup.content),
        });
        this.banner.destroy();

        if (this.token) {
            await this.finalize();
        }
    }
}
