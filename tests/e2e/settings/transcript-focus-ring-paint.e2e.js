import { expect, test } from '@playwright/test';
import { FORMS, VIEWPORTS, focusTranscriptFromComposer } from '../../support/helpers/transcript.js';
import { inEngines } from '../../support/engines.js';

/*
 * The ring of a focused roleplay message is painted where the user can see it, in each of the eight chat styles and in a dark and a
 * light theme. The picture slot, the name row and the text of the styles fill the edge of a message, so a ring that is drawn on the
 * message itself can sit under them; the check reads the pixels along the four edges of the message from a screenshot.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' }, ...VIEWPORTS.desktop });

const STYLES = ['flat', 'bubbles', 'document', 'echo', 'whisper', 'hush', 'ripple', 'tide'];
const BODY_CLASS = { flat: 'flatchat', bubbles: 'bubblechat', document: 'documentstyle', echo: 'echostyle', whisper: 'whisperstyle', hush: 'hushstyle', ripple: 'ripplestyle', tide: 'tidestyle' };
/** The share of the pixels along an edge that must be the ring's colour: a toolbar or a picture may cut across a part of an edge. */
const SHARE_OF_EDGE = 0.6;
const CORNER_PX = 24;
const TOLERANCE = 40;

/**
 * Reads, from the PNG of a screenshot, the share of each edge of the box that has the colour within the two pixels of the ring and
 * the pixel on each side of them (a message sits on a fraction of a pixel, which blends the first row of its ring).
 */
const readEdges = ({ png, box, colour }) => new Promise((resolve) => {
    const image = new Image();
    image.addEventListener('load', () => {
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0);
        const near = (x, y) => {
            const [r, g, b] = context.getImageData(x, y, 1, 1).data;
            return Math.abs(r - colour[0]) <= box.tolerance && Math.abs(g - colour[1]) <= box.tolerance && Math.abs(b - colour[2]) <= box.tolerance;
        };
        const edges = {};
        // A message of one line is under 50px tall, so the corners that are left out shrink with it.
        const corner = Math.min(box.corner, Math.floor(Math.min(box.width, box.height) / 4));
        // The message sits on a fraction of a pixel; the ring's two rows are the pixels next to its rounded edge.
        const left = Math.round(box.left);
        const top = Math.round(box.top);
        const right = Math.round(box.left + box.width) - 1;
        const bottom = Math.round(box.top + box.height) - 1;
        for (const [name, along, fixed, horizontal] of [['top', [left, right], top, true], ['bottom', [left, right], bottom, true], ['left', [top, bottom], left, false], ['right', [top, bottom], right, false]]) {
            let hits = 0;
            let total = 0;
            for (let at = along[0] + corner; at <= along[1] - corner; at += 3) {
                total++;
                for (const depth of [0, 1, 2, 3]) {
                    const inset = name === 'bottom' || name === 'right' ? -depth : depth;
                    if (horizontal ? near(at, fixed + inset) : near(fixed + inset, at)) {
                        hits++;
                        break;
                    }
                }
            }
            edges[name] = total ? hits / total : 0;
        }
        resolve(edges);
    });
    image.src = `data:image/png;base64,${png}`;
});

inEngines(() => {
    for (const theme of ['Libadwaita Dark', 'Libadwaita Light']) {
        for (const [value, style] of STYLES.entries()) {
            for (const pointer of ['away', 'over the message']) {
                test(`the ring of a focused message shows on every edge in the ${style} style, ${theme}, pointer ${pointer}`, async ({ page, baseURL }) => {
                    test.setTimeout(120_000);
                    const form = FORMS.roleplay;
                    await form.open(page, baseURL, { theme });
                    await page.evaluate((chatDisplay) => {
                        const select = document.getElementById('chat_display');
                        select.value = String(chatDisplay);
                        select.dispatchEvent(new Event('change', { bubbles: true }));
                    }, value);
                    await expect(page.locator('body')).toHaveClass(new RegExp(BODY_CLASS[style]));
                    // A toast or a sprite must not sit over the message.
                    await page.addStyleTag({ content: '#toast-container, .toast, #expression-wrapper { display: none !important; }' });
                    await focusTranscriptFromComposer(page, form);
                    await page.keyboard.press('ArrowUp');
                    await page.keyboard.press('ArrowUp');
                    const message = page.locator(`${form.item}[tabindex="0"]`);
                    await expect(message).toBeFocused();
                    await message.scrollIntoViewIfNeeded();
                    const placePointer = {
                        away: () => page.mouse.move(2, 2),
                        'over the message': () => message.hover({ position: { x: 300, y: 20 } }),
                    };
                    await placePointer[pointer]();

                    // The colour as the page paints it, 0 to 255 per channel: a computed colour may come as `color(srgb 0.7 0.9 1)`.
                    const colour = await page.evaluate(() => {
                        const canvas = document.createElement('canvas');
                        canvas.width = 1;
                        canvas.height = 1;
                        const context = canvas.getContext('2d', { willReadFrequently: true });
                        const probe = document.createElement('span');
                        probe.style.color = 'var(--sb-accent)';
                        document.body.append(probe);
                        context.fillStyle = getComputedStyle(probe).color;
                        probe.remove();
                        context.fillRect(0, 0, 1, 1);
                        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
                    });
                    expect(Math.max(...colour), 'the ring colour was read').toBeGreaterThan(1);
                    const box = await message.boundingBox();
                    const clip = { x: Math.floor(box.x) - 2, y: Math.floor(box.y) - 2, width: Math.ceil(box.width) + 4, height: Math.ceil(box.height) + 4 };
                    const png = (await page.screenshot({ clip })).toString('base64');
                    const edges = await page.evaluate(readEdges, {
                        png,
                        colour,
                        box: { left: box.x - clip.x, top: box.y - clip.y, width: box.width, height: box.height, corner: CORNER_PX, tolerance: TOLERANCE },
                    });
                    for (const [edge, share] of Object.entries(edges)) {
                        expect(share, `the ring is drawn on the ${edge} edge`).toBeGreaterThanOrEqual(SHARE_OF_EDGE);
                    }
                });
            }
        }
    }
});
