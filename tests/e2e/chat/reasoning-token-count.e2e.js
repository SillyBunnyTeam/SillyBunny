import { expect, test } from '@playwright/test';
import { openRoleplayTranscript } from '../../support/helpers/transcript.js';

/*
 * The thought-token count sits in the avatar column of the message in every chat style (FEATURE-DESIGN-RULES.md, Chat
 * Transcript): a six-digit count shows whole, inside its column, and nothing paints over its digits. Documents has no
 * avatar column, so it is not listed.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const STYLES = Object.freeze([['Default', 0], ['Bubbles', 1], ['Echo', 3], ['Whisper', 4], ['Hush', 5], ['Ripple', 6], ['Tide', 7]]);
const MESSAGES = Object.freeze([
    { who: 'user', mes: 'Is the lamp still lit?' },
    { who: 'char', mes: 'It is.', reasoning: 'Keep the answer short and warm.' },
]);

async function useChatStyle(page, value) {
    await page.evaluate((value) => {
        const select = document.querySelector('#chat_display');
        select.value = String(value);
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await expect.poll(() => page.evaluate(() => {
        const sheet = document.getElementById('sillybunny-native-chat-styles');
        return !sheet || Boolean(sheet.sheet);
    })).toBe(true);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

function countProblems(page) {
    return page.evaluate(() => {
        const message = document.querySelector('#chat .mes[mesid="1"]');
        message.scrollIntoView({ block: 'center' });
        const column = message.querySelector('.mesAvatarWrapper');
        const count = column?.querySelector('.sb-reasoning-token-count');
        const digits = count?.querySelector('.sb-reasoning-token-count__visible');
        if (!digits) return ['no count in the avatar column'];
        const range = document.createRange();
        range.selectNodeContents(digits);
        const text = range.getBoundingClientRect();
        const columnBox = column.getBoundingClientRect();
        const problems = [];
        if (digits.textContent !== '128000t') problems.push(`the count reads ${digits.textContent}`);
        if (text.left < columnBox.left - 0.5 || text.right > columnBox.right + 0.5) {
            problems.push(`the digits run from ${Math.round(text.left)} to ${Math.round(text.right)}, out of the column from ${Math.round(columnBox.left)} to ${Math.round(columnBox.right)}`);
        }
        for (const share of [0.1, 0.5, 0.9]) {
            const hit = document.elementFromPoint(text.left + text.width * share, text.top + text.height / 2);
            if (!hit || !count.contains(hit)) problems.push(`${hit?.className || 'nothing'} paints over the digits at ${share * 100}%`);
        }
        return problems;
    });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`a six-digit thought-token count shows whole in its column in every chat style at ${viewport.width}px`, async ({ page, baseURL }) => {
        test.setTimeout(120_000);
        await page.setViewportSize(viewport);
        await openRoleplayTranscript(page, baseURL, { messages: MESSAGES });
        await page.evaluate(async () => {
            const context = window.SillyTavern.getContext();
            Object.assign(context.chat[1].extra, { reasoning_tokens: 128000, token_count: 3 });
            await context.printMessages();
        });
        const problems = {};
        for (const [name, value] of STYLES) {
            await useChatStyle(page, value);
            problems[name] = await countProblems(page);
        }
        expect(problems).toEqual(Object.fromEntries(STYLES.map(([name]) => [name, []])));
    });
}
