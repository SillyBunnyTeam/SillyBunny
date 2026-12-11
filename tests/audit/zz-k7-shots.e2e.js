import { test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { variantContextOptions } from '../helpers/surface-matrix.js';
import { bootSurfaceApp, openSurface } from '../helpers/surfaces/boot.js';
import { surfaceById } from '../helpers/surfaces/index.js';

const shots = JSON.parse(process.env.K7_SHOTS ?? '[]');
const dir = process.env.K7_SHOT_DIR;
fs.mkdirSync(dir, { recursive: true });

for (const shot of shots) {
    test(`shot ${shot.name} ${shot.viewport} ${shot.theme}`, async ({ browser, baseURL, locale, timezoneId }) => {
        const surface = surfaceById(shot.surface);
        const variant = { viewport: shot.viewport, theme: shot.theme };
        const storageState = test.info().project.use.storageState;
        const context = await browser.newContext({ ...variantContextOptions(variant), baseURL, locale, timezoneId, ...(storageState ? { storageState } : {}) });
        const page = await context.newPage();
        await bootSurfaceApp(page, baseURL, { variant, needs: surface.needs });
        await openSurface(page, surface, { viewport: shot.viewport, stateId: shot.state });
        for (const key of shot.keys ?? []) await page.keyboard.press(key);
        const locator = page.locator(`${shot.selector} >> visible=true`).first();
        await locator.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.activeElement?.blur?.());
        await page.keyboard.press('Tab');
        await locator.focus();
        await locator.evaluate(async element => {
            const nodes = [element, ...(function* () { for (let n = element.parentElement; n && n !== document.body; n = n.parentElement) yield n; })()];
            await Promise.all(nodes.flatMap(node => node.getAnimations()).filter(a => a instanceof CSSTransition && a.playState === 'running').map(a => a.finished.catch(() => {})));
        });
        const box = await locator.evaluate((element, frameSelector) => {
            const target = frameSelector ? element.closest(frameSelector) ?? element : element;
            const r = target.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
        }, shot.frame ?? null);
        const pad = 10;
        const vp = page.viewportSize();
        const x = Math.max(0, Math.floor(box.x - pad));
        const y = Math.max(0, Math.floor(box.y - pad));
        const clip = { x, y, width: Math.min(vp.width - x, Math.ceil(box.width + 2 * pad)), height: Math.min(vp.height - y, Math.ceil(box.height + 2 * pad)) };
        await page.screenshot({ path: path.join(dir, `${shot.name}-${shot.viewport}-${shot.theme}-${process.env.K7_TAG}.png`), clip, animations: 'disabled', caret: 'hide' });
        await context.close();
    });
}
