/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for pure functions. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

const rendered = { markup: null, calls: [] };
jest.unstable_mockModule('../../../public/scripts/templates.js', () => ({
    renderTemplateAsync: async (name) => {
        rendered.calls.push(name);
        return rendered.markup;
    },
}));
jest.unstable_mockModule('../../../public/scripts/sillybunny-home/art-intro.js', () => ({
    createArtIntro: () => ({ intro: document.createDocumentFragment(), panel: document.createElement('div'), show: () => {} }),
}));

const BODY = '<p>First.</p><h4 id="own-id" class="own-class" data-x="1">Steps <b>now</b></h4><ol><li>One</li></ol><h4>If It Does Not Work</h4><p>Last.</p>';

const { getHelpSections } = await import('../../../public/scripts/sillybunny-help/topics.js');
const { createView, loadViewBody, topicView } = await import('../../../public/scripts/sillybunny-help/help-views.js');

const sections = getHelpSections();
const section = sections.find(entry => entry.id === 'models-and-connections');
const topic = section.topics.find(entry => entry.id === 'connect-to-a-model');

function build(heading) {
    return createView(topicView(section, topic), {
        sections,
        heading,
        navigate: () => {},
        openPage: () => {},
        bodies: new Map([[topic.id, BODY]]),
    });
}

const levelsOf = page => [...page.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(node => `${node.localName} ${node.textContent.trim()}`);

describe('The body headings of a Help topic page', () => {
    beforeEach(() => {
        document.body.replaceChildren();
    });

    test('stay h4 under the h3 title that a wide window shows', () => {
        const page = build(true);

        expect(levelsOf(page)).toEqual([
            `h3 ${topic.title}`,
            'h4 Steps now',
            'h4 If It Does Not Work',
            'h4 More Information',
            'h4 See Also',
        ]);
    });

    test('become h3 on a page with no title heading, as the groups of that page are', () => {
        const page = build(false);

        expect(levelsOf(page)).toEqual([
            'h3 Steps now',
            'h3 If It Does Not Work',
            'h3 More Information',
            'h3 See Also',
        ]);
    });

    test('keep their attributes and their markup when they change level', () => {
        const heading = build(false).querySelector('.own-class');

        expect(heading.localName).toBe('h3');
        expect(heading.id).toBe('own-id');
        expect(heading.dataset.x).toBe('1');
        expect(heading.querySelector('b')?.textContent).toBe('now');
    });

    test('leave the other nodes of the body as they are', () => {
        const page = build(false);

        expect([...page.children].filter(node => node.localName === 'p').map(node => node.textContent)).toEqual(['First.', 'Last.']);
        expect(page.querySelector(':scope > ol')).not.toBeNull();
    });
});

describe('A Help topic page whose template did not load', () => {
    const view = topicView(section, topic);
    const context = bodies => ({ sections, heading: true, navigate: () => {}, openPage: () => {}, bodies });

    beforeEach(() => {
        document.body.replaceChildren();
        rendered.markup = null;
        rendered.calls = [];
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('shows Topic Not Loaded with Try Again, and no placeholder text', async () => {
        const bodies = new Map();
        await loadViewBody(view, bodies);
        const page = createView(view, context(bodies));

        expect(bodies.get(topic.id)).toBeNull();
        expect(page.querySelector('.sb-status-page__title')?.textContent).toBe('Topic Not Loaded');
        expect(page.querySelector('.sb-status-page__description')?.textContent).toBe('The topic could not be loaded.');
        expect(page.querySelector('.sb-status-page__action')?.textContent).toBe('Try Again');
        expect(page.querySelector('[data-sb-copy-slot^="HELP-TOPIC-"]:not([data-sb-copy-slot$="-DESC"])')).toBeNull();
    });

    test('shows Topic Not Loaded for a topic that has no template', () => {
        const page = createView(topicView(section, { ...topic, template: undefined }), context(new Map()));

        expect(page.querySelector('.sb-status-page__title')?.textContent).toBe('Topic Not Loaded');
    });

    test('Try Again loads the template again and puts the body where the status page was', async () => {
        const bodies = new Map();
        await loadViewBody(view, bodies);
        const page = createView(view, context(bodies));
        document.body.append(page);
        rendered.markup = '<p data-from-template="yes">Loaded.</p><h4>Steps</h4>';

        page.querySelector('.sb-status-page__action').click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(rendered.calls).toEqual([topic.template, topic.template]);
        expect(page.querySelector('.sb-status-page')).toBeNull();
        expect(page.querySelector('[data-from-template="yes"]')?.textContent).toBe('Loaded.');
        expect(bodies.get(topic.id)).toContain('Loaded.');
    });

    test('Try Again that fails again shows the status page again, and a second click asks again', async () => {
        const bodies = new Map();
        await loadViewBody(view, bodies);
        const page = createView(view, context(bodies));
        document.body.append(page);

        page.querySelector('.sb-status-page__action').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(page.querySelectorAll('.sb-status-page')).toHaveLength(1);

        rendered.markup = '<p>Loaded.</p>';
        page.querySelector('.sb-status-page__action').click();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(rendered.calls).toHaveLength(3);
        expect(page.querySelector('.sb-status-page')).toBeNull();
    });
});
