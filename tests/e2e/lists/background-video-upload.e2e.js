import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { toastWithText } from '../../support/helpers/toasts.js';

for (const [name, viewport] of Object.entries({ desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } })) {
    test(`a video that cannot be a background is not uploaded, and a toast says so (${name})`, async ({ page }) => {
        const uploads = [];
        await page.route('**/api/backgrounds/upload', route => {
            uploads.push(route.request().postData()?.match(/filename="([^"]+)"/)?.[1]);
            return route.fulfill({ contentType: 'text/plain', body: 'clip.mp4' });
        });
        await page.setViewportSize(viewport);
        await bootApp(page, { writes: 'stubbed' });
        await showToasts(page);
        await openPage(page, 'right:backgrounds');
        const input = page.locator('#add_bg_button');

        await input.setInputFiles({ name: 'clip.mov', mimeType: 'video/quicktime', buffer: Buffer.from('video') });

        await expect(toastWithText(page, 'Video not added. Use an MP4, WebM, OGV or M4V file')).toBeVisible();

        await input.setInputFiles({ name: 'clip.mp4', mimeType: 'video/mp4', buffer: Buffer.from('video') });

        await expect.poll(() => uploads).toEqual(['clip.mp4']);
    });
}
