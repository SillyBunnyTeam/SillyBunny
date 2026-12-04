/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for pure functions. */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
}));

jest.unstable_mockModule('../../public/scripts/templates.js', () => ({
    renderTemplateAsync: async () => null,
}));
jest.unstable_mockModule('../../public/scripts/sillybunny-home/art-intro.js', () => ({
    createArtIntro: () => ({ intro: document.createDocumentFragment(), panel: document.createElement('div'), show: () => {} }),
}));

const BODY = '<p>First.</p><h4 id="own-id" class="own-class" data-x="1">Steps <b>now</b></h4><ol><li>One</li></ol><h4>If It Does Not Work</h4><p>Last.</p>';

const { getHelpSections } = await import('../../public/scripts/sillybunny-help/topics.js');
const { createView, topicView } = await import('../../public/scripts/sillybunny-help/help-views.js');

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
