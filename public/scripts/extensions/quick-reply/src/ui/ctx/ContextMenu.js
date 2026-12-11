import { getMenuKeyTarget } from '../../../../../sillybunny-editor/sheet-gestures.js'; // SillyBunny: the arrow keys of the menus.
import { QuickReply } from '../../QuickReply.js';
import { QuickReplySet } from '../../QuickReplySet.js';
import { MenuHeader } from './MenuHeader.js';
import { MenuItem } from './MenuItem.js';
// Constrain Quick Reply menus to the visual viewport so
// long/user-positioned menus cannot make actions unreachable on mobile.
import { clamp, constrainMenuSize, getMenuViewportBounds, syncMenuOverflow } from './MenuViewport.js';

export class ContextMenu {
    /**@type {MenuItem[]}*/ itemList = [];
    /**@type {Boolean}*/ isActive = false;

    /**@type {HTMLElement}*/ root;
    /**@type {HTMLElement}*/ menu;

    /**@type {function|null}*/ viewportResizeHandler = null;
    /**@type {function|null}*/ escapeHandler = null; // SillyBunny: Escape closes the menu.
    /**@type {function|null}*/ keyHandler = null; // SillyBunny: the arrow keys move between the rows, and the submenus open and close.
    /**@type {HTMLElement|null}*/ opener = null; // SillyBunny: the control that had the focus, which gets it back.


    constructor(/**@type {QuickReply}*/qr) {
        // this.itemList = items;
        this.itemList = this.build(qr).children;
        this.itemList.forEach(item => {
            item.onExpand = () => {
                this.itemList.filter(it => it !== item)
                    .forEach(it => it.collapse());
            };
        });
    }

    /**
     * @param {QuickReply} qr
     * @param {String} chainedMessage
     * @param {QuickReplySet[]} hierarchy
     * @param {String[]} labelHierarchy
     */
    build(qr, chainedMessage = null, hierarchy = [], labelHierarchy = []) {
        const tree = {
            icon: qr.icon,
            showLabel: qr.showLabel,
            label: qr.label,
            title: qr.title,
            message: (chainedMessage && qr.message ? `${chainedMessage} | ` : '') + qr.message,
            children: [],
        };
        qr.contextList.forEach((cl) => {
            if (!cl.set) return;
            if (!hierarchy.includes(cl.set)) {
                const nextHierarchy = [...hierarchy, cl.set];
                const nextLabelHierarchy = [...labelHierarchy, tree.label];
                tree.children.push(new MenuHeader(cl.set.name));

                // If the Quick Reply's own set is added as a context menu,
                // show only the sub-QRs that are Invisible but have an icon
                // intent: allow a QR set to be assigned to one of its own QR buttons for a "burger" menu
                // with "UI" QRs either in the bar or in the menu, and "library function" QRs still hidden.
                // - QRs already visible on the bar are filtered out,
                // - hidden QRs without an icon are filtered out,
                // - hidden QRs **with an icon** are shown in the menu
                // so everybody is happy
                const qrsOwnSetAddedAsContextMenu = cl.set.qrList.includes(qr);
                const visible = (subQr) => {
                    return qrsOwnSetAddedAsContextMenu
                        ? subQr.isHidden && !!subQr.icon  // yes .isHidden gets inverted here
                        : !subQr.isHidden;
                };

                cl.set.qrList.filter(visible).forEach(subQr => {
                    const subTree = this.build(subQr, cl.isChained ? tree.message : null, nextHierarchy, nextLabelHierarchy);
                    tree.children.push(new MenuItem(
                        subTree.icon,
                        subTree.showLabel,
                        subTree.label,
                        subTree.title,
                        subTree.message,
                        (evt) => {
                            evt.stopPropagation();
                            const finalQr = Object.assign(new QuickReply(), subQr);
                            finalQr.message = subTree.message.replace(/%%parent(-\d+)?%%/g, (_, index) => {
                                return nextLabelHierarchy.slice(parseInt(index ?? '-1'))[0];
                            });
                            cl.set.execute(finalQr);
                        },
                        subTree.children,
                    ));
                });
            }
        });
        return tree;
    }

    render() {
        if (!this.root) {
            const blocker = document.createElement('div'); {
                this.root = blocker;
                blocker.classList.add('ctx-blocker');
                blocker.addEventListener('click', () => this.hide());
                const menu = document.createElement('ul'); {
                    this.menu = menu;
                    menu.classList.add('list-group');
                    menu.classList.add('ctx-menu');
                    menu.setAttribute('role', 'menu'); // SillyBunny: the menu takes the focus as a whole when a pointer opens it.
                    menu.tabIndex = -1; // SillyBunny: see above.
                    this.itemList.forEach(it => menu.append(it.render()));
                    blocker.append(menu);
                }
            }
        }
        return this.root;
    }


    place(clientX, clientY) {
        if (!this.menu?.isConnected) {
            return;
        }

        const viewport = getMenuViewportBounds();
        constrainMenuSize(this.menu, viewport);

        const measuredRect = this.menu.getBoundingClientRect();
        const menuWidth = Math.min(measuredRect.width, viewport.width);
        const menuHeight = Math.min(measuredRect.height, viewport.height);
        const left = clamp(clientX, viewport.left, Math.max(viewport.left, viewport.right - menuWidth));
        const top = clamp(clientY - menuHeight, viewport.top, Math.max(viewport.top, viewport.bottom - menuHeight));

        this.menu.style.left = `${Math.round(left)}px`;
        this.menu.style.top = `${Math.round(top)}px`;
        this.menu.style.right = 'auto';
        this.menu.style.bottom = 'auto';
        syncMenuOverflow(this.menu);
        this.menu.style.visibility = 'visible';
    }


    /**
     * SillyBunny: the item that is shown in `li`, searched through the open submenus.
     * @param {HTMLElement} li
     * @param {MenuItem[]} items
     * @returns {{ item: MenuItem, parent: MenuItem|null }|null}
     */
    findItem(li, items = this.itemList, parent = null) {
        for (const item of items) {
            if (item.root === li) return { item, parent };
            const inner = item.subMenu ? this.findItem(li, item.subMenu.itemList, item) : null;
            if (inner) return inner;
        }
        return null;
    }

    /**
     * SillyBunny: the row that owns the submenu that holds `element`, or null when `element` is in no submenu.
     * @param {Element|null} element
     * @returns {MenuItem|null}
     */
    findOwnerOfSubMenu(element, items = this.itemList) {
        const root = element?.closest?.('.ctx-sub-menu');
        if (!root) return null;
        for (const item of items) {
            if (item.subMenu?.root === root) return item;
            const inner = item.subMenu ? this.findOwnerOfSubMenu(element, item.subMenu.itemList) : null;
            if (inner) return inner;
        }
        return null;
    }

    /** SillyBunny: Down, Up, Home and End move between the rows of the menu that holds the focus; Right opens a submenu and Left closes it. */
    handleKey(evt) {
        if (evt.isComposing || evt.altKey || evt.ctrlKey || evt.metaKey || evt.shiftKey) return;
        const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const menu = focused?.closest('.ctx-menu') ?? this.menu;
        if (!this.root?.contains(menu)) return;
        const rows = [...menu.children].filter(child => child instanceof HTMLElement && child.matches('.ctx-item'));
        const current = focused?.closest('.ctx-item') ?? null;
        const found = current instanceof HTMLElement ? this.findItem(current) : null;
        const move = getMenuKeyTarget(evt.key, rows, current);
        let target = move;
        if (!target && evt.key === 'ArrowRight' && found?.item.subMenu) {
            found.item.expand();
            target = found.item.subMenu.root?.querySelector('.ctx-item') ?? null;
        } else if (!target && evt.key === 'ArrowLeft' && found?.parent) {
            found.parent.collapse();
            target = found.parent.root;
        }
        if (!(target instanceof HTMLElement)) return;
        evt.preventDefault();
        evt.stopImmediatePropagation();
        target.focus({ preventScroll: false });
    }

    show({ clientX, clientY, button = 2 }) { // SillyBunny: `button` tells a pointer (2) from the keyboard, which opens the menu on its first row.
        if (this.isActive) return;
        this.isActive = true;
        this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null; // SillyBunny: the focus returns here.
        this.render();
        this.menu.style.visibility = 'hidden';
        document.body.append(this.root);
        this.place(clientX, clientY);

        this.viewportResizeHandler = () => this.place(clientX, clientY);
        window.addEventListener('resize', this.viewportResizeHandler, { passive: true });
        window.visualViewport?.addEventListener('resize', this.viewportResizeHandler, { passive: true });
        window.visualViewport?.addEventListener('scroll', this.viewportResizeHandler, { passive: true });
        // SillyBunny: Escape closes this menu and nothing else, so the keys of the panels below it do not also fire.
        this.escapeHandler = (evt) => {
            if (evt.key !== 'Escape' || evt.isComposing) return;
            evt.preventDefault();
            evt.stopImmediatePropagation();
            // SillyBunny: Escape inside a submenu closes that submenu and gives the focus to its row; the next one closes the menu.
            const owner = this.findOwnerOfSubMenu(document.activeElement);
            if (owner) {
                owner.collapse();
                owner.root.focus({ preventScroll: true });
                return;
            }
            this.hide();
        };
        document.addEventListener('keydown', this.escapeHandler, true);
        this.keyHandler = evt => this.handleKey(evt); // SillyBunny: the arrow keys.
        document.addEventListener('keydown', this.keyHandler, true); // SillyBunny: removed in hide().
        (button === 2 ? this.menu : this.menu.querySelector('.ctx-item') ?? this.menu).focus({ preventScroll: true }); // SillyBunny: the menu or its first row takes the focus.
    }
    hide() {
        if (this.escapeHandler) {
            document.removeEventListener('keydown', this.escapeHandler, true);
            this.escapeHandler = null;
        }
        if (this.keyHandler) { // SillyBunny: the arrow keys end with the menu.
            document.removeEventListener('keydown', this.keyHandler, true);
            this.keyHandler = null;
        }
        this.itemList.forEach(item => item.collapse?.());
        if (this.viewportResizeHandler) {
            window.removeEventListener('resize', this.viewportResizeHandler);
            window.visualViewport?.removeEventListener('resize', this.viewportResizeHandler);
            window.visualViewport?.removeEventListener('scroll', this.viewportResizeHandler);
            this.viewportResizeHandler = null;
        }
        const hadFocus = Boolean(this.root?.contains(document.activeElement)); // SillyBunny: the focus goes back to the opener below.
        if (this.root) {
            this.root.remove();
        }
        this.isActive = false;
        if (hadFocus && this.opener?.isConnected) this.opener.focus({ preventScroll: true }); // SillyBunny: the menu that held the focus is gone.
        this.opener = null; // SillyBunny: see above.
    }
    toggle(/**@type {PointerEvent}*/evt) {
        if (this.isActive) {
            this.hide();
        } else {
            this.show(evt);
        }
    }
}
