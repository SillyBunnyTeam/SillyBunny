import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';
import { bootWithChatFiles, createCharacter, deleteNamed, openCharacter } from '../../support/helpers/chat-copies.js';

// The chat is saved while a companion writes, by whatever else changes it, and then the page goes away.

const COMPANION = 'sb-test-companion';

let name = '';

inEngines(() => {
    test.afterEach(async ({ page }) => {
        await deleteNamed(page, name);
    });

    test('a companion note is still there when the page is loaded again while the companion writes a new one', async ({ page }) => {
        name = `QA Companion ${Date.now()}`;
        const boot = () => bootWithChatFiles(page, { user: 'QA Reader', reply: 'The reply.' });
        await boot();
        const avatar = await createCharacter(page, name);
        await openCharacter(page, avatar);
        const requests = [];
        await page.route('**/api/backends/chat-completions/generate', (route) => { requests.push(route); });

        await page.evaluate(async ({ id, name }) => {
            const { saveAgent } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            await saveAgent({ id, name: 'Test Companion', enabled: true, execution: 'companion', prompt: 'Write a note.', companion: { displayMode: 'card', trigger: 'manual' } });
            const { chat, saveChatConditional, reloadCurrentChat } = await import('/script.js');
            const note = { agentName: 'Test Companion', status: 'done', content: 'The earlier note', format: 'markdown', displayMode: 'card' };
            chat.splice(0, chat.length, { name, is_user: false, is_system: false, send_date: new Date().toISOString(), mes: 'An answer', extra: { inChatAgentCompanionResults: { [id]: note } } });
            await saveChatConditional({ allowShrink: true });
            await reloadCurrentChat();
        }, { id: COMPANION, name });
        const message = page.locator('#chat .mes').last();
        await expect(message).toContainText('The earlier note');

        await page.evaluate(async (id) => {
            const { runCompanionAgentOnMessage } = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
            void runCompanionAgentOnMessage(id, 0);
        }, COMPANION);
        await expect.poll(() => requests.length).toBe(1);
        await expect(message).toContainText('Companion is writing a note');
        await page.evaluate(async () => { await (await import('/script.js')).saveChatConditional(); });

        await boot();
        await openCharacter(page, avatar);

        await expect(message).toContainText('The earlier note');
        await expect(message).not.toContainText('Companion is writing a note');
    });
});
