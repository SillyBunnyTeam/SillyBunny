import { createArtPanel } from './art-layout.js';

/** A caller that forgets the text fails at its own call, and not with an empty line on the screen. */
function requireText(text) {
    if (typeof text !== 'string' || text === '') {
        throw new Error('An art intro needs the text that the character says.');
    }
}

function createLine({ text }) {
    const line = document.createElement('p');
    line.textContent = text;
    line.className = 'sbArtLine';
    return line;
}

/**
 * The opening of a window or a page: the art of a character, and the line that the character says. The art is a
 * panel beside the content of the window when there is room, and a banner above it when there is not. The art is
 * `aria-hidden`, so a screen reader reads the line alone.
 *
 * `intro` is a fragment: its two nodes become direct children of whatever it is appended to, because the panel sits
 * beside the whole body of the window and not beside the line. The window's own rules for its children keep working.
 *
 * `show` swaps the art and the line for another pair, for a window that follows a state. A swap that names the
 * art and the text that it already has leaves that element alone.
 *
 * The line is the `text`, already translated.
 * @typedef {{ art: string, text: string }} ArtIntroPose
 * @param {ArtIntroPose} options
 * @returns {{ intro: DocumentFragment, panel: HTMLElement, show: (next: ArtIntroPose) => void }}
 */
export function createArtIntro({ art, text }) {
    requireText(text);
    const { panel, setArts } = createArtPanel([art]);
    let shown = { text };
    let lineNode = createLine(shown);
    const intro = document.createDocumentFragment();
    intro.append(panel, lineNode);

    function show(next) {
        requireText(next.text);
        setArts([next.art]);
        if (shown.text === next.text) {
            return;
        }
        shown = { text: next.text };
        const replacement = createLine(shown);
        lineNode.replaceWith(replacement);
        lineNode = replacement;
    }
    return { intro, panel, show };
}
