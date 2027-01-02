/**
 * A finger on the page. Chromium gets real touch input, so the browser decides what is a scroll, a tap or the page's. WebKit and Firefox
 * have no such input in Playwright: the page gets the pointer events that a finger sends, from the element that it touched first.
 *
 * Its clock is its own, so a loaded machine does not make a flick slower.
 * @param {import('@playwright/test').Page} page
 */
export async function createFinger(page) {
    const isChromium = page.context().browser()?.browserType().name() === 'chromium';
    const client = isChromium ? await page.context().newCDPSession(page) : null;
    const origin = Date.now();
    if (!client) {
        // The browser knows no pointer that only an event has.
        await page.evaluate(() => void Object.assign(Element.prototype, { setPointerCapture() {}, hasPointerCapture: () => true }));
    }
    let time = 0;
    let at = { x: 0, y: 0 };

    const TYPES = { touchStart: 'pointerdown', touchMove: 'pointermove', touchEnd: 'pointerup', touchCancel: 'pointercancel' };

    async function send(type) {
        if (client) {
            const touchPoints = type === 'touchEnd' || type === 'touchCancel' ? [] : [at];
            await client.send('Input.dispatchTouchEvent', { type, touchPoints, timestamp: (origin + time) / 1000 });
            return;
        }
        await page.evaluate(({ name, x, y, now }) => {
            const target = name === 'pointerdown' ? document.elementFromPoint(x, y) : window.sbTouched;
            window.sbTouched = target;
            const event = new PointerEvent(name, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 77, pointerType: 'touch', isPrimary: true });
            Object.defineProperty(event, 'timeStamp', { value: now });
            target.dispatchEvent(event);
        }, { name: TYPES[type], ...at, now: time });
    }

    return {
        client,
        async down(x, y) {
            at = { x, y };
            time += 1000;
            await send('touchStart');
        },
        /** Moves by (dx, dy) at `speed` px/ms, in steps of a frame. @param {number} dx @param {number} dy @param {number} speed */
        async move(dx, dy, speed) {
            const duration = Math.hypot(dx, dy) / speed;
            const steps = Math.max(3, Math.min(20, Math.round(duration / 16)));
            const from = at;
            for (let step = 1; step <= steps; step++) {
                time += duration / steps;
                at = { x: from.x + dx * step / steps, y: from.y + dy * step / steps };
                await send('touchMove');
            }
        },
        rest(ms) {
            time += ms;
        },
        async up() {
            time += 4;
            await send('touchEnd');
        },
        /** The system takes the finger, as for its own gesture from the edge of the screen. */
        cancel: () => send('touchCancel'),
        /** @param {{ x: number, y: number }} from @param {[number, number]} way @param {number} speed */
        async swipe(from, way, speed) {
            await this.down(from.x, from.y);
            await this.move(...way, speed);
            await this.up();
        },
    };
}
