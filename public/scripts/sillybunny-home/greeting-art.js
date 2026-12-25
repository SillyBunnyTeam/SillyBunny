import { t } from '../i18n.js';
import { getGreetingArtAlt } from './assistant-copy.js';
import { createOpeningHold } from './greeting-art-opening.js';
import { pixelCssSize, pixelStep, largestStepThatFits } from './pixel-art.js';
import { GREETING_ART_HEIGHT_SHARE, GREETING_ART_MIN_FIT, findGreetingArt, pickPixelStep, sourceFor } from './greeting-art-rules.js';
import { KEYBOARD_OPEN_MIN_HEIGHT_PX, getVisibleViewportRect, isKeyboardOpen, isTextEntryElement, subscribeViewport } from '../viewport-coordinator.js';

const FIGURE_CLASS = 'sbGreetingArt';
const GREETING_SELECTOR = ':scope > .mes[mesid="0"]';
const PINCH_ZOOM_SCALE_MAX = 1.01;

/**
 * @typedef {object} ChatReading
 * @property {string | undefined} avatar The avatar file of the chat's character.
 * @property {Parameters<typeof findGreetingArt>[0]['message']} message Message 0 of the chat.
 * @property {number} messageCount How many messages the chat holds.
 * @property {boolean} inGroup
 * @property {boolean} inConversation
 */

/**
 * The image of a greeting picture, for the chat and for the viewer. Its size attributes are set before the file
 * loads, so the box exists first and the chat does not jump when the file arrives. Its file is set when it is sized.
 * @param {import('./greeting-art-rules.js').GreetingArtTarget} art
 * @param {string} className
 * @param {Document} [doc]
 * @returns {HTMLImageElement}
 */
export function createGreetingImage(art, className, doc = document) {
    const image = doc.createElement('img');
    image.className = className;
    image.alt = getGreetingArtAlt(art.assistantId);
    image.setAttribute('width', String(art.width));
    image.setAttribute('height', String(art.height));
    // WebKit takes no height from the size attributes before the file has loaded, and the fit of the chat reads its overflow
    // before that, so the box carries its ratio itself.
    image.style.aspectRatio = `${art.width} / ${art.height}`;
    image.decoding = 'async';
    image.draggable = false;
    return image;
}

/**
 * Keeps the greeting picture above message 0 of the open chat. The picture is an element of its own, beside the text of
 * the message and not inside it, so editing, swiping and re-rendering the text leave it in place. What decides whether
 * it is there is the chat, read on every change of the message list, so each way of printing a chat gets it with no hook
 * of its own.
 *
 * A chat that holds only the greeting also opens at its top, so that the picture is seen whole (see
 * `greeting-art-opening.js`).
 *
 * @param {object} options
 * @param {HTMLElement} options.chatElement The element that holds the `.mes` elements.
 * @param {() => ChatReading} options.readChat What the chat holds now.
 * @param {(art: import('./greeting-art-rules.js').GreetingArtTarget) => unknown} options.openViewer
 * @param {HTMLElement | null} [options.shellElement] The element that says whether the app is in Conversation mode.
 * @param {Window} [options.win]
 */
export function createGreetingArt({ chatElement, readChat, openViewer, shellElement, win = window }) {
    const doc = chatElement.ownerDocument;
    const shell = shellElement === undefined ? doc.getElementById('sheld') : shellElement;
    /** @type {{ figure: HTMLElement, image: HTMLImageElement, art: import('./greeting-art-rules.js').GreetingArtTarget, text: HTMLElement | null } | null} */
    let current = null;
    /** @type {{ width: number, height: number, dpr: number }} What the picture was sized for. */
    let room = { width: 0, height: 0, dpr: 1 };
    /** @type {Array<{ disconnect: () => void }>} */
    let observers = [];
    /** @type {ResizeObserver | null} */
    let greetingTextObserver = null;
    /** @type {MediaQueryList | null} */
    let pixelRatio = null;
    /** @type {(() => void) | null} */
    let unsubscribeViewport = null;
    let wasVisualNovel = false;
    let started = false;
    let stableViewportWidth = 0;
    let stableViewportHeight = 0;

    const opening = createOpeningHold({
        chatElement,
        isGreetingOnly: () => {
            const reading = readChat();
            return reading.messageCount === 1 && findGreetingArt({ ...reading, messageId: 0 }) !== null;
        },
        win,
    });

    /**
     * Sizes the picture for the room of the chat and chooses its file, whole steps of the 1x file where they fill the
     * room well enough and the 2x file otherwise.
     */
    function layout() {
        if (!current) return;
        const { figure, image, art } = current;
        // The picture must not move while a person types. The keyboard shrinks the chat, and the box of the message editor takes
        // the place of the text and grows with every line. The room counts as not measured then, so the picture is fitted
        // again when the keyboard closes or the edit ends.
        if (fitsToRoom() && (keyboardIsOpen() || isGreetingEdited()) && image.style.width) {
            room.height = 0;
            return;
        }

        // The text column has its own right padding, and it differs between chat styles and screen sizes.
        const text = figure.parentElement?.querySelector(':scope > .mes_text');
        figure.style.paddingRight = `${text ? parseFloat(win.getComputedStyle(text).paddingRight) || 0 : 0}px`;
        const padding = win.getComputedStyle(figure);

        const input = {
            artWidth: art.width,
            artHeight: art.height,
            maxCssWidth: figure.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight),
            maxCssHeight: room.height * GREETING_ART_HEIGHT_SHARE,
            dpr: room.dpr,
        };
        const scale = pickPixelStep(input);
        if (!scale) return;

        apply(figure, image, art, scale);
        if (!fitsToRoom()) return;

        // The art is drawn at its normal size now, so what the chat overflows by is what the art has to give up. The
        // read forces one layout, which is why this runs only for a chat that holds the greeting alone.
        const overflow = chatElement.scrollHeight - chatElement.clientHeight;
        if (overflow <= 0) return;
        const fitted = scale.cssHeight - overflow;
        if (fitted < scale.cssHeight * GREETING_ART_MIN_FIT) return;
        apply(figure, image, art, fitScale(art, Math.min(input.maxCssWidth, (fitted * art.width) / art.height), room.dpr));
    }

    /**
     * The picture in `availableWidth`: the largest whole step of device pixels per art pixel that fits, and only when
     * even one device pixel per art pixel is too wide, the 2x file shrunk by a fraction and drawn smooth.
     * @returns {import('./greeting-art-rules.js').PixelScale}
     */
    function fitScale(art, availableWidth, dpr) {
        const fit = largestStepThatFits({ widths: [art.width], step: pixelStep(dpr), ratio: dpr, availableWidth });
        const cssWidth = pixelCssSize(art.width, fit.step, fit.ratio);
        const cssHeight = (cssWidth * art.height) / art.width;
        return fit.ratio === dpr
            ? { mode: 'pixel', step: fit.step, source: '1x', cssWidth, cssHeight }
            : { mode: 'smooth', step: null, source: '2x', cssWidth, cssHeight };
    }

    function isTypingInComposer() {
        const active = doc.activeElement;
        return Boolean(active instanceof Element && active.closest('#form_sheld') !== null && isTextEntryElement(active));
    }

    function syncStableViewportBaseline(rect, typing) {
        const baselineHeight = rect.scale <= PINCH_ZOOM_SCALE_MAX ? rect.height : rect.layoutHeight;
        if (!typing || rect.layoutWidth !== stableViewportWidth) {
            stableViewportWidth = rect.layoutWidth;
            stableViewportHeight = baselineHeight;
        } else if (baselineHeight > stableViewportHeight) {
            stableViewportHeight = baselineHeight;
        }
    }

    /**
     * Detects an open on-screen keyboard across browser and WebView resize modes.
     * Checks ViewportCoordinator for visual-viewport shrinks, Firefox offsetTop pans,
     * and Android WebView host insets while ignoring pinch-zoom outside composer typing.
     * Tracks a width-keyed baseline height so layout-viewport resizes during composer
     * typing keep the greeting art stable without going stale across width or non-typing resizes.
     */
    function keyboardIsOpen() {
        const rect = getVisibleViewportRect({ win, doc });
        const typing = isTypingInComposer();
        syncStableViewportBaseline(rect, typing);
        const coordinatorKeyboard = isKeyboardOpen(rect) && (typing || rect.scale <= PINCH_ZOOM_SCALE_MAX);
        const layoutViewportKeyboard = typing
            && rect.layoutWidth === stableViewportWidth
            && stableViewportHeight - rect.height > KEYBOARD_OPEN_MIN_HEIGHT_PX;
        return coordinatorKeyboard || layoutViewportKeyboard;
    }

    const isGreetingEdited = () => Boolean(current?.text?.querySelector('.edit_textarea'));

    function apply(figure, image, art, scale) {
        const source = sourceFor(art, scale);
        if (image.getAttribute('src') !== source) image.setAttribute('src', source);
        image.style.width = `${scale.cssWidth}px`;
        figure.dataset.sbScale = scale.mode;
        figure.dataset.sbSource = scale.source;
        figure.dataset.sbPixelStep = scale.step === null ? '' : String(scale.step);
    }

    /**
     * Whether the picture gives up size so that the whole greeting shows above the composer. That is for a chat that
     * holds only the greeting, on a touch screen, where the composer is tall and the greeting would otherwise scroll
     * under it. A pointer screen keeps the picture at its share of the chat, and the chat scrolls.
     */
    function fitsToRoom() {
        return readChat().messageCount === 1 && win.matchMedia('(pointer: coarse)').matches;
    }

    /**
     * The height of the chat is read here and nowhere else. It also changes when the composer grows while a person
     * types and when a soft keyboard opens, and the picture must not move for either.
     */
    function measureRoom() {
        room = { width: chatElement.offsetWidth, height: chatElement.clientHeight, dpr: win.devicePixelRatio || 1 };
        layout();
    }

    function createFigure(art) {
        const figure = doc.createElement('figure');
        figure.className = FIGURE_CLASS;
        figure.dataset.sbGreetingArt = art.assistantId;

        const open = doc.createElement('button');
        open.type = 'button';
        open.className = `${FIGURE_CLASS}Open`;
        open.setAttribute('aria-label', t`Enlarge Picture`);
        open.setAttribute('aria-haspopup', 'dialog');
        open.addEventListener('click', event => openViewer(art, { keyboard: event.detail === 0 }));

        const image = createGreetingImage(art, `${FIGURE_CLASS}Image`, doc);
        open.append(image);
        figure.append(open);
        return { figure, image, art, text: null };
    }

    function removeFigure() {
        if (current?.text) greetingTextObserver?.unobserve(current.text);
        current?.figure.remove();
        current = null;
    }

    function findGreetingHost() {
        const first = chatElement.firstElementChild;
        if (first?.classList.contains('mes')) return first.getAttribute('mesid') === '0' ? first : null;
        return chatElement.querySelector(GREETING_SELECTOR);
    }

    /** Puts the picture on message 0 when the chat calls for it, and takes it away when it does not. */
    function sync() {
        const host = findGreetingHost();
        const art = host ? findGreetingArt({ ...readChat(), messageId: 0 }) : null;
        const block = host?.querySelector(':scope > .mes_block') ?? null;

        const stays = current && art && block && current.figure.parentElement === block && current.art.assistantId === art.assistantId;
        if (!stays) removeFigure();
        if (!art || !block) return;

        if (!current) {
            current = createFigure(art);
            const header = block.querySelector(':scope > .ch_name');
            if (header) header.after(current.figure);
            else block.prepend(current.figure);
            current.text = block.querySelector(':scope > .mes_text');
            if (current.text) greetingTextObserver?.observe(current.text);
            measureRoom();
        }
        opening.offer();
    }

    /** Leaving Home for a chat empties the chat element, and Home is the panel in it. */
    const isHomePanel = node => node instanceof HTMLElement && node.classList.contains('welcomePanel');

    /** @param {MutationRecord[]} records */
    function onMessageListChange(records) {
        if (records.some(record => Array.from(record.removedNodes).some(isHomePanel))) opening.beginOpening();
        sync();
    }

    function watchPixelRatio() {
        pixelRatio?.removeEventListener('change', onPixelRatioChange);
        pixelRatio = win.matchMedia(`(resolution: ${win.devicePixelRatio}dppx)`);
        pixelRatio.addEventListener('change', onPixelRatioChange);
    }

    function onPixelRatioChange() {
        watchPixelRatio();
        measureRoom();
    }

    // A fractional ratio can be one that the media query of the moment never reports as changed.
    function onWindowResize() {
        if ((win.devicePixelRatio || 1) !== room.dpr) onPixelRatioChange();
    }

    function onViewportChange() {
        const keyboardOpen = keyboardIsOpen();
        if ((win.devicePixelRatio || 1) !== room.dpr) {
            onPixelRatioChange();
            return;
        }
        // Width changes are measured by chatElement's ResizeObserver after shell CSS settles so desktop resizes across breakpoints do not latch stale heights.
        if (fitsToRoom() && chatElement.clientHeight !== room.height && !keyboardOpen) {
            measureRoom();
        }
    }

    // Visual Novel mode changes the height of the chat and not its width.
    function onBodyClassChange() {
        const isVisualNovel = doc.body.classList.contains('waifuMode');
        if (isVisualNovel === wasVisualNovel) return;
        wasVisualNovel = isVisualNovel;
        measureRoom();
    }

    function observe(Observer, callback, target, options) {
        const observer = new Observer(callback);
        observer.observe(target, options);
        observers.push(observer);
    }

    return {
        sync,
        /**
         * A chat has been opened. Printing it may come before or after this, and either way starts the hold.
         * @param {string} [chatId]
         */
        chatOpened(chatId) {
            opening.chatChanged(chatId);
            sync();
        },
        start() {
            if (started) return;
            started = true;
            // Two observers, because one that sees the children of every message would wake for each streamed token.
            observe(MutationObserver, onMessageListChange, chatElement, { childList: true });
            // Hiding a message turns it into a system message, which has no greeting picture.
            observe(MutationObserver, sync, chatElement, { attributes: true, attributeFilter: ['is_system', 'is_user'], subtree: true });
            if (shell) observe(MutationObserver, sync, shell, { attributes: true, attributeFilter: ['data-sb-conversation-mode'] });
            observe(MutationObserver, onBodyClassChange, doc.body, { attributes: true, attributeFilter: ['class'] });
            observe(ResizeObserver, () => {
                // A fitted picture also follows the height of the chat, which the tray and the soft keyboard change.
                if (chatElement.offsetWidth !== room.width || (fitsToRoom() && chatElement.clientHeight !== room.height && !keyboardIsOpen())) measureRoom();
            }, chatElement);
            // A font face that loads after the fit, such as the italic face, wraps the greeting again, so the fit follows
            // the height of its text. WebKit never fires the `loadingdone` event of `document.fonts` (webkit.org/b/304091).
            // Only the greeting is watched, so a reply that streams into the chat wakes nothing.
            greetingTextObserver = new ResizeObserver(() => {
                if (!fitsToRoom()) return;
                measureRoom();
                // An event such as `CHAT_CHANGED` that comes between the font load and this fit finds the text overflowing
                // and starts the hold. Once the whole greeting fits, there is nothing left to hold.
                if (chatElement.scrollHeight <= chatElement.clientHeight) opening.release();
            });
            observers.push(greetingTextObserver);
            wasVisualNovel = doc.body.classList.contains('waifuMode');
            const initialRect = getVisibleViewportRect({ win, doc });
            stableViewportWidth = initialRect.layoutWidth;
            stableViewportHeight = initialRect.scale <= PINCH_ZOOM_SCALE_MAX ? initialRect.height : initialRect.layoutHeight;
            doc.addEventListener('sb:chat-style-updated', measureRoom);
            win.addEventListener('resize', onWindowResize);
            unsubscribeViewport = subscribeViewport(onViewportChange);
            watchPixelRatio();
            sync();
        },
        stop() {
            if (!started) return;
            started = false;
            stableViewportWidth = 0;
            stableViewportHeight = 0;
            for (const observer of observers) observer.disconnect();
            observers = [];
            greetingTextObserver = null;
            doc.removeEventListener('sb:chat-style-updated', measureRoom);
            win.removeEventListener('resize', onWindowResize);
            unsubscribeViewport?.();
            unsubscribeViewport = null;
            pixelRatio?.removeEventListener('change', onPixelRatioChange);
            pixelRatio = null;
            opening.release();
            removeFigure();
        },
    };
}
