export async function seedCompanionPanel(page) {
    await page.evaluate(async () => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const app = await import('/script.js');
        const panel = await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js');
        const companion = (id, name, order, displayMode = 'panel') => ({
            ...store.createDefaultAgent(), id, name, execution: 'companion', category: 'companion', enabled: true,
            icon: 'fa-user-astronaut', injection: { order }, companion: { displayMode, format: 'markdown' },
        });
        store.loadAgents([
            companion('qa-scene', 'Scene Tracker', 0),
            companion('qa-expressions', 'Expressions Agent', 10),
            companion('qa-note', 'Continuity Note', 20, 'card'),
        ]);
        store.setGlobalSettings({ enabled: true, separateRecentChats: false });
        const result = (agentName, content, displayMode = 'panel') => ({
            status: 'done', agentName, content, displayMode, format: 'markdown', icon: 'fa-user-astronaut',
        });
        app.chat.splice(0, app.chat.length, {
            is_user: false, is_system: false, name: 'QA Assistant', mes: 'The market quiets as the lanterns come on.',
            extra: { inChatAgentCompanionResults: {
                'qa-scene': result('Scene Tracker', '**Location:** Sumeru City Market\n\nEvening lanterns light the stalls. The party is waiting beside the fountain.'),
                'qa-note': result('Continuity Note', 'The party agreed to meet at the fountain before dusk.', 'card'),
            } },
        });
        document.getElementById('chat').innerHTML = '<div class="mes" mesid="0" is_user="false"><div class="mes_block"><div class="ch_name">QA Assistant</div><div class="mes_text">The market quiets as the lanterns come on.</div></div></div>';
        (await import('/scripts/extensions/in-chat-agents/companion/companion-ui.js')).renderCompanionResultsForMessage(0);
        (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
        panel.setCompanionPanelLocked(false);
        panel.updateCompanionPanelHandleVisibility();
        window.$('#themes').val('Libadwaita Dark').trigger('change');
    });
}

/** The text of a Memory Shard note long enough to overflow a phone sheet: a heading and three lists, as the bundled template writes them. */
export function memoryShardNote() {
    const lines = count => Array.from({ length: count }, (_, index) => index + 1);
    return [
        '# MEMORY SHARD: QA-1',
        '## Characters',
        ...lines(8).map(index => `- **Character ${index}:** status, goals, wounds and the promise made at the fountain.`),
        '## Timeline',
        ...lines(12).map(index => `${index}. The party crossed the market at dusk and met the courier by the fountain, who handed over a sealed letter and a warning about the northern road.`),
        '## Open threads',
        ...lines(6).map(index => `- Thread ${index}: who sealed the letter?`),
    ].join('\n\n');
}

/** Seeds the panel with a Memory Shard note that overflows a phone sheet, and with two older notes under it, in the chat. */
export async function seedMemoryShardPanel(page) {
    await seedCompanionPanel(page);
    const note = memoryShardNote();
    await page.evaluate(async shard => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const app = await import('/script.js');
        const panel = await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js');
        const agent = store.getAgentById('qa-scene');
        agent.sourceTemplateId = 'tpl-memory-shard-companion';
        agent.name = 'Memory Shard';
        app.chat.splice(0, app.chat.length, ...Array.from({ length: 3 }, (_, index) => ({
            is_user: false, is_system: false, name: 'QA Assistant', mes: `Message ${index}`,
            extra: { inChatAgentCompanionResults: {
                'qa-scene': {
                    status: 'done', agentName: 'Memory Shard', content: index === 2 ? shard : `Older shard ${index}`, format: 'markdown', displayMode: 'panel',
                },
            } },
        })));
        panel.refreshCompanionPanel();
    }, note);
}
