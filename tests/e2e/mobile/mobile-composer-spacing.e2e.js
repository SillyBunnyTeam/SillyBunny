import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke, waitForAnimationFrames } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { inEngines } from '../../support/engines.js';

const IPHONE_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function getComposerSpacing(page) {
    return page.evaluate(() => {
        const composer = document.getElementById('nonQRFormItems');
        const textarea = document.getElementById('send_textarea');
        const form = document.getElementById('send_form');
        const leftRail = document.getElementById('leftSendForm');
        const textareaRect = textarea?.getBoundingClientRect();
        const getVisibleControls = id => Array.from(document.getElementById(id)?.children ?? [])
            .filter(element => {
                const rect = element.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            });
        const leftControls = getVisibleControls('leftSendForm');
        const rightControls = getVisibleControls('rightSendForm');
        const leftControlRects = leftControls.map(element => element.getBoundingClientRect());
        const rightControlRects = rightControls.map(element => element.getBoundingClientRect());
        const rightmostLeftControl = leftControls.reduce((rightmost, element) => (
            !rightmost || element.getBoundingClientRect().right > rightmost.getBoundingClientRect().right ? element : rightmost
        ), null);

        if (!composer || !form || !leftRail || !rightmostLeftControl || !textareaRect || rightControlRects.length === 0) {
            return null;
        }

        return {
            columnGap: Number.parseFloat(getComputedStyle(composer).columnGap),
            leftClearance: textareaRect.left - Math.max(...leftControlRects.map(rect => rect.right)),
            leftRailPaintClearance: leftRail.getBoundingClientRect().right - rightmostLeftControl.getBoundingClientRect().right,
            leftControlBorderRadius: getComputedStyle(rightmostLeftControl).borderTopRightRadius,
            rightClearance: Math.min(...rightControlRects.map(rect => rect.left)) - textareaRect.right,
            railsBelowClearance: Math.min(...[...leftControlRects, ...rightControlRects].map(rect => rect.top)) - textareaRect.bottom,
            railsAreaWidth: composer.getBoundingClientRect().width,
            textareaWidth: textareaRect.width,
            composerBorderRadius: getComputedStyle(composer).borderRadius,
            composerBackgroundImage: getComputedStyle(composer).backgroundImage,
            formBoxShadow: getComputedStyle(form).boxShadow,
            textareaBorderRadius: getComputedStyle(textarea).borderRadius,
            textareaBackgroundColor: getComputedStyle(textarea).backgroundColor,
            textareaBoxShadow: getComputedStyle(textarea).boxShadow,
            formOutlineStyle: getComputedStyle(form).outlineStyle,
        };
    });
}

inEngines(() => {
    test.describe('mobile composer spacing at 320x568', () => {
        test.use({
            viewport: { width: 320, height: 568 },
            isMobile: true,
            hasTouch: true,
            userAgent: IPHONE_USER_AGENT,
        });

        test('normal and compact modes keep the action rails clear of the textarea', async ({ page }) => {
            await openQuietChatForSmoke(page, { writes: 'real' });

            await page.evaluate(() => {
                document.documentElement.style.setProperty('--sb-bottom-bar-scale', '1.5');
                document.getElementById('send_but')?.classList.remove('displayNone');
            });

            for (const compactMode of ['false', 'true']) {
                await page.evaluate(mode => {
                    document.documentElement.setAttribute('data-sb-compact-mode', mode);
                    document.getElementById('send_form')?.classList.remove('sb-generating-controls');
                    if (document.activeElement instanceof HTMLElement) {
                        document.activeElement.blur();
                    }
                }, compactMode);
                await waitForAnimationFrames(page, 2);

                const defaultState = await getComposerSpacing(page);

                expect(defaultState).not.toBeNull();
                // The composer is a flat toolbar row (sillybunny-theme.css, sillybunny-mobile-navigation.css): the radius is on the entry and the buttons.
                expect(Number.parseFloat(defaultState.composerBorderRadius)).toBe(0);
                expect(defaultState.composerBackgroundImage).toBe('none');
                expect(Number.parseFloat(defaultState.textareaBorderRadius)).toBeGreaterThan(0);
                expect(defaultState.textareaBackgroundColor).not.toBe('rgba(0, 0, 0, 0)');
                expect(defaultState.leftRailPaintClearance).toBeGreaterThanOrEqual(1);
                // Composer buttons sit at the Control radius (--sb-radius-control, 9px) in both densities.
                expect(Number.parseFloat(defaultState.leftControlBorderRadius)).toBe(9);

                await page.locator('#send_textarea').focus();
                await waitForAnimationFrames(page, 2);

                const focusState = await getComposerSpacing(page);

                expect(focusState).not.toBeNull();
                // At 450px and below the field takes the whole first row and both rails sit under it, so a short message does not wrap every few words.
                expect(focusState.railsBelowClearance).toBeGreaterThanOrEqual(2);
                expect(focusState.textareaWidth).toBeGreaterThanOrEqual(focusState.railsAreaWidth - 16);
                expect(focusState.formOutlineStyle).toBe('none');
                expect(focusState.textareaBoxShadow).not.toBe(defaultState.textareaBoxShadow);

                await page.evaluate(() => {
                    if (document.activeElement instanceof HTMLElement) {
                        document.activeElement.blur();
                    }
                    document.getElementById('send_form')?.classList.add('sb-generating-controls');
                });
                await waitForAnimationFrames(page, 2);

                const generatingState = await getComposerSpacing(page);

                expect(generatingState).not.toBeNull();
                expect(generatingState.formBoxShadow).not.toBe(defaultState.formBoxShadow);
            }
        });
    });
});
