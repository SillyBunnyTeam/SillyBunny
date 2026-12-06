import { isKeyboardOpen, readViewportSnapshot } from '../viewport-coordinator.js';

export function readFiniteViewportNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function isCompleteSnapshot(snapshot) {
    return Boolean(snapshot)
        && typeof snapshot === 'object'
        && [snapshot.layoutWidth, snapshot.layoutHeight, snapshot.width, snapshot.height].every(Number.isFinite);
}

/**
 * The layout viewport and the visible part of it, in whole pixels. Without a snapshot it reads a fresh one, which
 * already holds the Android host's keyboard inset, so every caller sees the keyboard that `visualViewport` does not
 * report in the app's WebView.
 * @param {object|null} [snapshot] A coordinator snapshot.
 * @returns {{layoutViewport: object, visualViewportSize: object}}
 */
export function resolveViewportBounds(snapshot = null) {
    const source = isCompleteSnapshot(snapshot) ? snapshot : readViewportSnapshot();
    const round = value => Math.max(0, Math.round(readFiniteViewportNumber(value, 0)));
    const layoutWidth = round(source.layoutWidth);
    const layoutHeight = round(source.layoutHeight);
    const width = round(source.width);
    const height = round(source.height);

    return {
        layoutViewport: { width: layoutWidth, height: layoutHeight, left: 0, top: 0, right: layoutWidth, bottom: layoutHeight },
        visualViewportSize: {
            width,
            height,
            left: round(source.offsetLeft),
            top: Math.min(Math.max(0, layoutHeight - height), round(source.offsetTop)),
            right: width,
            bottom: height,
        },
    };
}

export function isVisualViewportKeyboardOpen(layoutViewport, visualViewportSize) {
    return isKeyboardOpen({
        layoutHeight: layoutViewport.height,
        height: visualViewportSize.height,
        top: visualViewportSize.top,
    });
}
