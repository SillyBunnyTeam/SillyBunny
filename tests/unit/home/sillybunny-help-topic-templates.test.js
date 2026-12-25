/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for static files. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';
import createDOMPurify from 'dompurify';

import { HELP_MODEL } from '../../../public/scripts/sillybunny-help/help-model.js';
import { readTopicSource, renderTopic } from '../../../scripts/help-sync.js';

const TEMPLATE_DIRECTORY = new URL('../../../public/scripts/templates/help/', import.meta.url);
const allTopics = HELP_MODEL.flatMap(section => section.topics);
const readTemplate = id => readFileSync(new URL(`${id}.html`, TEMPLATE_DIRECTORY), 'utf8');

/** The slot a part takes in a task, concept or problem topic, by heading. A reference topic upper-cases its own headings. */
const SLOT_SUFFIX = {
    'Before You Start': 'BEFORE-YOU-START',
    'Steps': 'STEPS',
    'Troubleshooting': 'TROUBLESHOOTING',
    'How It Works': 'HOW-IT-WORKS',
    'Where to Find It': 'WHERE-TO-FIND-IT',
    'Possible Causes': 'POSSIBLE-CAUSES',
    'Troubleshooting Steps': 'TROUBLESHOOTING-STEPS',
};
const FIXED_HEADINGS = {
    task: ['Before You Start', 'Steps', 'Troubleshooting'],
    concept: ['How It Works', 'Where to Find It'],
    problem: ['Possible Causes', 'Troubleshooting Steps'],
};

/** @returns {{ heading: string | null, nodes: Element[] }[]} The parts of a template: the first paragraph, then each h4 with what follows it. */
function readParts(markup) {
    const body = new DOMParser().parseFromString(markup, 'text/html').body;
    const parts = [{ heading: null, nodes: [] }];
    for (const child of body.children) {
        if (child.tagName === 'H4') {
            parts.push({ heading: child.textContent, nodes: [] });
        } else {
            parts[parts.length - 1].nodes.push(child);
        }
    }
    return parts;
}

describe('Help topic templates', () => {
    test('has one template file for every topic of the model, and no file for anything else', () => {
        const files = readdirSync(TEMPLATE_DIRECTORY).sort();

        expect(files).toEqual(allTopics.map(topic => `${topic.id}.html`).sort());
    });

    test('uses no template syntax, so the file is the text of its page and nothing else', () => {
        const withSyntax = allTopics.map(topic => topic.id).filter(id => /\{\{|<script|<style|\son\w+=/i.test(readTemplate(id)));

        expect(withSyntax).toEqual([]);
    });

    test.each(allTopics.map(topic => [topic.id, topic]))('builds %s from the first paragraph and the fixed headings of its type, each part a placeholder or written text', (id, topic) => {
        const parts = readParts(readTemplate(id));
        const order = FIXED_HEADINGS[topic.type];
        const found = [];

        if (parts[0].nodes.map(node => node.tagName).join() !== 'P') found.push('does not start with one paragraph');
        const indexes = parts.slice(1).map(part => (order ? order.indexOf(part.heading) : 0));
        if (indexes.includes(-1) || indexes.some((index, position) => position > 0 && index <= indexes[position - 1] && order)) {
            found.push(`has headings that are not, in order, a part of ${order}`);
        }

        for (const part of parts) {
            const slot = part.heading === null ? `HELP-TOPIC-${id}` : `HELP-TOPIC-${id}-${SLOT_SUFFIX[part.heading] ?? part.heading.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}`;
            const isMarked = node => node.hasAttribute('data-sb-copy-placeholder') || node.hasAttribute('data-sb-copy-slot');
            const marked = part.nodes.flatMap(node => [node, ...node.querySelectorAll('*')]).filter(isMarked);
            const name = part.heading ?? 'first paragraph';
            const isPlaceholder = part.nodes.length === 1 && part.nodes[0].outerHTML === `<p data-sb-copy-placeholder="true" data-sb-copy-slot="${slot}">TODO(copy)</p>`;
            const isWritten = part.nodes.length > 0 && marked.length === 0 && !part.nodes.some(node => node.textContent.includes('TODO(copy)'));
            if (!isPlaceholder && !isWritten) found.push(`part "${name}" is neither the placeholder with slot ${slot} nor written text without a marker`);
        }

        expect(found).toEqual([]);
    });

    test('puts each unwritten part on a line of its own, so the placeholder check counts it once', () => {
        for (const { id } of allTopics) {
            const lines = readTemplate(id).split('\n').filter(line => line.includes('TODO(copy)'));
            expect(lines.every(line => /^<p data-sb-copy-placeholder="true" data-sb-copy-slot="[^"]+">TODO\(copy\)<\/p>$/.test(line))).toBe(true);
        }
    });

    test('keeps every element that the generator writes through DOMPurify with its default configuration', () => {
        const body = [
            'First paragraph with a [link](https://example.com/a) and <kbd>Ctrl</kbd> and **Bold** and `code`.',
            '',
            '## Before You Start',
            '',
            '> **Note:** A note.',
            '',
            '## Steps',
            '',
            '1. One.',
            '   - Inner.',
            '2. Two.',
            '',
            '## Troubleshooting',
            '',
            '| A | B |',
            '|---|---|',
            '| 1 | <kbd>F1</kbd> |',
        ].join('\n');
        const { document, problems } = readTopicSource({ id: 'sample', type: 'task', text: `---\ndescription: A topic.\n---\n\n${body}\n` });
        expect(problems).toEqual([]);

        const markup = renderTopic(document, 'sample');
        const purify = createDOMPurify(window);
        const normalise = text => new DOMParser().parseFromString(text, 'text/html').body.innerHTML;

        expect(normalise(purify.sanitize(markup))).toBe(normalise(markup));
        expect(markup).toContain('<div class="sbHelpNote" role="note">');
        expect(markup).toContain('<ol class="sbHelpSteps">');
        expect(markup).toContain('<div class="sbHelpTable" tabindex="0" role="region" aria-label="Table"><table>');
        expect(markup).toContain('<a href="https://example.com/a">link</a>');

        const unwritten = renderTopic(readTopicSource({ id: 'sample', type: 'task', text: '---\ndescription: TODO(copy)\n---\n\nTODO(copy)\n\n## Steps\n\n1. TODO(copy)\n' }).document, 'sample');
        expect(normalise(purify.sanitize(unwritten))).toBe(normalise(unwritten));
    });
});
