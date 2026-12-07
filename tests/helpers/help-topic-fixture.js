/**
 * A Help topic that holds every element of the topic body contract, and the way to open it in a window: the template is
 * served by a route and the model is a test model for `openHelpWindow`. The markup is what the topic generator writes, so a
 * style that the contract needs is tested on the markup that real topics will have.
 */

export const FIXTURE_SECTION_ID = 'fixture-section';
export const FIXTURE_TOPIC_ID = 'fixture-topic';
export const FIXTURE_SECTION_TITLE = 'Fixture Section';
export const FIXTURE_TOPIC_TITLE = 'Fixture Topic';

const WIDE_HEAD = ['configuration-parameter-alpha', 'configuration-parameter-bravo', 'configuration-parameter-charlie', 'configuration-parameter-delta', 'configuration-parameter-echo', 'configuration-parameter-foxtrot'];
const WIDE_ROWS = [0, 1, 2].map(row => WIDE_HEAD.map((_, column) => `unbreakable-value-${row}-${column}-with-a-long-tail`));

const tableCells = (tag, cells) => `<tr>${cells.map(cell => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;

export const FIXTURE_TOPIC_HTML = `<p>This paragraph names a path, <strong>Backend ▸ Connections</strong>, and a value that the user types, <code>http://127.0.0.1:5001/v1/chat/completions?model=a-long-name-without-spaces</code>. Press <kbd>Ctrl</kbd> + <kbd>K</kbd> to search. The page <a href="https://example.com/a-very-long-address/that-has-no-spaces/and-keeps-going-for-a-while-longer">links to an address</a> outside the app.</p>
<h4>Before You Start</h4>
<ul>
<li>A plain list item that is long enough to wrap onto a second line when the window is narrow, so the hanging indent shows.
<ul><li>A nested item with <code>typed text</code>.</li><li>A second nested item.</li></ul>
</li>
<li>A second item with a key, <kbd>Esc</kbd>.</li>
</ul>
<h4>Steps</h4>
<ol class="sbHelpSteps">
<li><p>Open <strong>Customize ▸ Interface ▸ General</strong>.</p></li>
<li><p>Select <strong>Compact Mode</strong>. This paragraph is long enough to wrap onto a second line in a narrow window.</p><p>A second paragraph of the same step.</p></li>
<li><p>Do these in order:</p><ol><li>A nested step.</li><li>Another nested step.</li></ol></li>
<li><p>Press <kbd>Enter</kbd>.</p></li>
</ol>
<div class="sbHelpNote" role="note"><p><strong>Note:</strong> A note is a short remark. It may be long enough to wrap onto a second line in a narrow window, and it may hold <kbd>Shift</kbd> and <code>code</code>.</p></div>
<h4>Possible Causes</h4>
<ol>
<li>A plain numbered item.</li>
<li>A numbered item with a nested list:
<ul><li>First nested item.</li></ul>
</li>
</ol>
<div class="sbHelpTable" tabindex="0" role="region" aria-label="Table"><table>
<thead><tr><th>Name</th><th>Meaning</th></tr></thead>
<tbody><tr><td><code>temperature</code></td><td>How random a reply is.</td></tr><tr><td><code>top_p</code></td><td>How many likely words a reply may use.</td></tr><tr><td><kbd>F1</kbd></td><td>Opens Help.</td></tr></tbody>
</table></div>
<div class="sbHelpTable" tabindex="0" role="region" aria-label="Table"><table>
<thead>${tableCells('th', WIDE_HEAD)}</thead>
<tbody>${WIDE_ROWS.map(row => tableCells('td', row)).join('')}</tbody>
</table></div>
<p data-sb-copy-placeholder="true" data-sb-copy-slot="HELP-TOPIC-${FIXTURE_TOPIC_ID}-HOW">TODO(copy)</p>`;

/** Serves the fixture template in place of the template that the app would fetch for the topic. */
export async function routeFixtureTopic(page) {
    await page.route(`**/scripts/templates/help/${FIXTURE_TOPIC_ID}.html`, route => route.fulfill({ contentType: 'text/html', body: FIXTURE_TOPIC_HTML }));
}

/** Opens Help at the fixture topic. The page must have booted the app. */
export async function openFixtureTopic(page) {
    await routeFixtureTopic(page);
    await page.evaluate(async ({ sectionId, sectionTitle, topicId, topicTitle }) => {
        const { openHelpWindow } = await import('/scripts/sillybunny-help/help-window.js');
        const { getHelpSections } = await import('/scripts/sillybunny-help/topics.js');
        const getSections = () => [
            ...getHelpSections(),
            {
                id: sectionId,
                title: sectionTitle,
                icon: 'book',
                groups: null,
                description: { text: 'Fixture section.', written: true },
                descriptionSlot: `HELP-SECTION-${sectionId}-DESC`,
                topics: [{
                    id: topicId,
                    title: topicTitle,
                    type: 'task',
                    target: null,
                    description: { text: 'Fixture topic.', written: true },
                    descriptionSlot: `HELP-TOPIC-${topicId}-DESC`,
                    bodySlot: `HELP-TOPIC-${topicId}`,
                    template: `help/${topicId}`,
                    seeAlso: [],
                }],
            },
        ];
        await openHelpWindow({ getSections, topicId });
    }, { sectionId: FIXTURE_SECTION_ID, sectionTitle: FIXTURE_SECTION_TITLE, topicId: FIXTURE_TOPIC_ID, topicTitle: FIXTURE_TOPIC_TITLE });
}
