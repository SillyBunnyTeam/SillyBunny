import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';

test('an out-of-character note in a message has the expander style', async ({ page }) => {
    // messageFormatting needs the markdown converter, which startup creates after the document loads.
    await bootApp(page, { writes: 'stubbed' });
    await page.evaluate(async () => {
        const { messageFormatting } = await import('/script.js');
        const message = document.createElement('div');
        message.className = 'mes';
        message.innerHTML = '<div class="mes_text"></div>';
        // The formatter's own output, because its sanitiser renames the classes that the stylesheet has to match.
        message.firstElementChild.innerHTML = messageFormatting('The lantern flickers. ((Keep this scene short.))', 'Bob', false, false, 0);
        document.querySelector('#chat').append(message);
    });

    const block = page.locator('#chat .mes_text details').last();
    const title = block.locator('summary');
    await expect(title).toHaveText('Out-Of-Character');
    await expect(title).toHaveCSS('font-weight', '700');
    await expect(title).toHaveCSS('padding-left', '12px');
    await block.evaluate((details) => { details.open = true; });
    await expect(block.locator('summary + div')).toHaveText('Keep this scene short.');
    await expect(block.locator('summary + div')).toHaveCSS('padding-left', '12px');
});
