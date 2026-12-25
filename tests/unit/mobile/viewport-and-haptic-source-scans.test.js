// Two rules of the phone layer that only the source can show: the visible rectangle and the keyboard come from the viewport
// coordinator, and a haptic cue comes from `haptic()`. A script that reads or listens to `visualViewport` on its own sees no
// keyboard in the Android app, and a direct `vibrate` call is silent in browsers or dropped by the app's WebView.
// A scan reads every script of `public/` that this repository writes (vendored folders left out) by structure, so a comment or a
// string that names the API is not a site. A new site fails with its file and line; an entry that covers no site fails too.
import { describe, expect, test } from '@jest/globals';
import { checkSites, findSites } from '../../support/helpers/script-scan.js';

const isNamed = (node, ...names) => node.type === 'MemberExpression'
    && ((!node.computed && names.includes(node.property.name)) || (node.computed && node.property.type === 'Literal' && names.includes(node.property.value)));

/** `win.visualViewport`, `win['visualViewport']`, `{ visualViewport } = win` and a global `visualViewport.x`. */
function matchVisualViewport(node, source, ancestors) {
    if (isNamed(node, 'visualViewport')) return source.slice(node.start, node.end);
    if (node.type === 'Property' && !node.computed && node.key.name === 'visualViewport' && ancestors.at(-1)?.type === 'ObjectPattern') {
        return `{ ${source.slice(node.start, node.end)} } =`;
    }
    const parent = ancestors.at(-1);
    if (node.type === 'Identifier' && node.name === 'visualViewport' && parent?.type === 'MemberExpression' && parent.object === node) {
        return source.slice(parent.start, parent.end);
    }
    return null;
}

/**
 * The sites that read the visual viewport on their own today. The lesson allows a direct read for scale and pan offsets only;
 * each entry says what its site does with it, so that a reviewer of a new entry sees what the old ones were let in for.
 */
const VISUAL_VIEWPORT_SITES = [
    { file: 'public/scripts/viewport-coordinator.js', reason: 'The coordinator itself: the one module that reads the browser viewport and adds the host inset.' },
    { file: 'public/scripts/chat-render-lifecycle/mobile-viewport.js', inside: 'createMobileViewportObserver', reason: 'Default of the observer option that decides whether it subscribes to the coordinator or listens itself.' },
    { file: 'public/scripts/chat-render-lifecycle/scroll-state.js', inside: 'setupMobileChatViewportObserver', reason: 'The listeners of the chat-render lifecycle when its rollout is off.' },
    { file: 'public/scripts/chat-render-lifecycle/scroll-state.js', inside: 'disposeMobileChatViewportObserver', reason: 'Removes the listeners that setupMobileChatViewportObserver added when its rollout was off.' },
    { file: 'public/scripts/browser-fixes.js', inside: 'wouldResetHideFocusedEditable', reason: 'Decides whether a document-scroll reset would hide the focused field; reads the pan and size next to the host inset.' },
    { file: 'public/scripts/browser-fixes.js', inside: 'resetDocumentScroll', reason: 'Pan offsets: a visual-viewport pan leaves document scroll at 0.' },
    { file: 'public/scripts/browser-fixes.js', inside: 'applyBrowserFixes', reason: 'Binds the iOS reset and fix handlers to the viewport events; imports nothing from the coordinator because script.js imports this file.' },
    { file: 'public/scripts/sillybunny-action-menu.js', inside: 'watchVisualViewport', reason: 'Places an open popover again on a pan or keyboard, which fire no window resize; the lesson "Popovers in the visible viewport" names it.' },
    { file: 'public/scripts/sillybunny-editor/dialog.js', inside: 'bindKeyboardInset', reason: 'The dialog frame reads the visual offset and height and takes the larger of that and the host inset.' },
    { file: 'public/scripts/sillybunny-toast-placement.js', inside: 'readDialogSheet', reason: 'Passes the viewport to the keyboard-inset helper that places the toast above the keyboard.' },
    { file: 'public/scripts/sillybunny-toast-placement.js', inside: 'placementOf', reason: 'Passes the viewport to the keyboard-inset helper that places the toast above the keyboard.' },
    { file: 'public/scripts/extensions/in-chat-agents/companion/companion-panel.js', inside: 'getViewportWidth', reason: 'Visual width for docking the floating handle to the nearest edge; a pinch-zoom shrinks it.' },
    { file: 'public/scripts/extensions/in-chat-agents/companion/companion-panel.js', inside: 'getViewportHeight', reason: 'Visual height for docking the floating handle to the nearest edge; a pinch-zoom shrinks it.' },
    { file: 'public/scripts/extensions/in-chat-agents/companion/companion-panel.js', inside: 'bindHandleDrag', reason: 'Places the docked handle again when the visual viewport resizes.' },
    { file: 'public/scripts/extensions/quick-reply/src/ui/ctx/ContextMenu.js', reason: 'Places the open context menu again on a pan or a resize of the visual viewport.' },
    { file: 'public/scripts/extensions/quick-reply/src/ui/ctx/SubMenu.js', reason: 'Places the open sub menu again on a pan or a resize of the visual viewport.' },
    { file: 'public/scripts/extensions/quick-reply/src/ui/ctx/MenuViewport.js', reason: 'Offsets and size of the rectangle that a quick-reply menu clips to.' },
    { file: 'public/scripts/extensions/sillybunny-debugger/src/ui.js', inside: 'gatherHeader', reason: 'Diagnostic text only: the report header names the visual size and scale.' },
    { file: 'public/scripts/extensions/sillybunny-debugger/src/ui.js', inside: 'layoutHeader', reason: 'Diagnostic text only: the report header names the visual size and scale.' },
];

/** `x.vibrate` and `x.triggerHaptic`, as a call or a read, on any object. */
const matchHapticApi = (node, source) => (isNamed(node, 'vibrate', 'triggerHaptic') ? source.slice(node.start, node.end) : null);

const HAPTIC_SITES = [
    { file: 'public/scripts/sillybunny-haptics.js', inside: 'haptic', reason: 'haptic() is the helper: native host first, then the vibration after a user activation.' },
    { file: 'public/scripts/sillybunny-android-bridge.js', reason: 'The bridge is the host side: it wraps the native triggerHaptic that haptic() calls.' },
];

describe('the visible viewport is read through the coordinator', () => {
    test('no script reads or listens to `visualViewport` outside the sites that are listed', () => {
        const { unlisted, stale } = checkSites(findSites(/visualViewport/, matchVisualViewport), VISUAL_VIEWPORT_SITES);

        expect({
            use: 'Read the visible rectangle with getVisibleViewportRect() and isKeyboardOpen(), and listen with subscribeViewport(), from public/scripts/viewport-coordinator.js; read visualViewport itself only for scale or pan offsets, and then add the site to VISUAL_VIEWPORT_SITES with its reason.',
            unlisted,
        }).toEqual({ use: expect.any(String), unlisted: [] });
        expect({ removeFromTheList: stale }).toEqual({ removeFromTheList: [] });
    });

    test('finds a raw listener, a read, a destructuring and a bare global', () => {
        const sites = ['window.visualViewport?.addEventListener("resize", f)', 'const v = globalThis["visualViewport"]', 'const { visualViewport } = window', 'visualViewport.addEventListener("scroll", f)'];

        expect(sites.map(code => findSitesIn(code, /visualViewport/, matchVisualViewport).length)).toEqual([1, 1, 1, 1]);
        expect(findSitesIn('// window.visualViewport\nconst text = "visualViewport"', /visualViewport/, matchVisualViewport)).toEqual([]);
    });
});

describe('a haptic cue goes through haptic()', () => {
    test('no script calls `vibrate` or the host `triggerHaptic` outside the sites that are listed', () => {
        const { unlisted, stale } = checkSites(findSites(/vibrate|triggerHaptic/, matchHapticApi), HAPTIC_SITES);

        expect({
            use: 'Call haptic(kind) from public/scripts/sillybunny-haptics.js.',
            unlisted,
        }).toEqual({ use: expect.any(String), unlisted: [] });
        expect({ removeFromTheList: stale }).toEqual({ removeFromTheList: [] });
    });

    test('finds a direct vibration and a direct host call, and not a comment or a local name', () => {
        const direct = ['navigator.vibrate(10)', 'window.SillyBunnyShell?.triggerHaptic?.("tap")', 'nav["vibrate"](5)'];

        expect(direct.map(code => findSitesIn(code, /vibrate|triggerHaptic/, matchHapticApi).length)).toEqual([1, 1, 1]);
        expect(findSitesIn('// navigator.vibrate(10)\nconst triggerHaptic = () => {}; triggerHaptic("tap");', /vibrate|triggerHaptic/, matchHapticApi)).toEqual([]);
    });
});

/** The same scan over a string of code, to show that the matcher finds what it names. */
function findSitesIn(code, prefilter, match) {
    return findSites(prefilter, match, { files: ['virtual'], source: code });
}
