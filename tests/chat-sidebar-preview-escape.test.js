import { readFileSync } from 'node:fs';
import { describe, expect, jest, test } from '@jest/globals';

const source = readFileSync(new URL('../public/scripts/sillybunny-tabs.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function functionSource(name) {
    const match = source.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'));
    if (!match) {
        throw new Error(`Missing function ${name}`);
    }
    return match[0];
}

function createStubDom() {
    const innerHtmlWrites = [];

    class StubElement {
        constructor(tagName) {
            this.tagName = tagName.toUpperCase();
            this.id = '';
            this._classSet = new Set();
            this.textContent = '';
            this.attributes = new Map();
            this.children = [];
            this.listeners = new Map();
            this._innerHTML = '';
            this.classList = {
                add: (...names) => {
                    for (const name of names) {
                        if (name) {
                            this._classSet.add(name);
                        }
                    }
                },
                remove: (...names) => {
                    for (const name of names) {
                        this._classSet.delete(name);
                    }
                },
                toggle: (name, force) => {
                    if (force === undefined) {
                        if (this._classSet.has(name)) {
                            this._classSet.delete(name);
                            return false;
                        }
                        this._classSet.add(name);
                        return true;
                    }
                    if (force) {
                        this._classSet.add(name);
                        return true;
                    }
                    this._classSet.delete(name);
                    return false;
                },
                contains: name => this._classSet.has(name),
            };
        }

        get className() {
            return [...this._classSet].join(' ');
        }

        set className(value) {
            this._classSet = new Set(String(value).split(/\s+/).filter(Boolean));
        }

        get innerHTML() {
            return this._innerHTML;
        }

        set innerHTML(value) {
            this._innerHTML = String(value);
            innerHtmlWrites.push({ tagName: this.tagName, value: this._innerHTML });
        }

        setAttribute(key, value) {
            this.attributes.set(key, String(value));
        }

        append(...nodes) {
            for (const node of nodes) {
                this.children.push(node);
            }
        }

        appendChild(node) {
            this.children.push(node);
            return node;
        }

        addEventListener(type, listener) {
            const list = this.listeners.get(type) ?? [];
            list.push(listener);
            this.listeners.set(type, list);
        }

        click() {
            for (const listener of this.listeners.get('click') ?? []) {
                listener();
            }
        }

        findAll(predicate, results = []) {
            for (const child of this.children) {
                if (predicate(child)) {
                    results.push(child);
                }
                child.findAll(predicate, results);
            }
            return results;
        }
    }

    return {
        document: {
            createElement: tagName => new StubElement(tagName),
        },
        innerHtmlWrites,
    };
}

function loadCreateChatFileButton({ formatChatTimestamp = () => '2026-11-29' } = {}) {
    const stub = createStubDom();
    const factory = new Function('document', 'sbOwnedElements', 'formatChatTimestamp', `
        ${functionSource('createElement')}
        ${functionSource('createChatFileButton')}
        return createChatFileButton;
    `);
    const createChatFileButton = factory(stub.document, new WeakSet(), formatChatTimestamp);
    return { createChatFileButton, innerHtmlWrites: stub.innerHtmlWrites };
}

describe('chat sidebar file button', () => {
    test('builds DOM nodes with textContent and never writes innerHTML for hostile previews or names', () => {
        const hostileDate = '<img src=x onerror="window.__dateRan = true">';
        const { createChatFileButton, innerHtmlWrites } = loadCreateChatFileButton({
            formatChatTimestamp: () => hostileDate,
        });
        const preview = '<img src=x onerror="window.__previewRan = true"> hello';
        const fileName = '<b>name</b><svg onload="window.__nameRan = true">';
        const fileSize = '<i>1kb</i>';
        const onSelect = jest.fn();

        const button = createChatFileButton(
            { fileName, preview, lastMessage: 1, chatItems: 3, fileSize },
            fileName,
            onSelect,
            { compact: true },
        );

        expect(innerHtmlWrites).toEqual([]);
        expect(button.tagName).toBe('BUTTON');
        expect(button.attributes.get('type')).toBe('button');
        expect(button.classList.contains('sb-chat-file')).toBe(true);
        expect(button.classList.contains('is-compact')).toBe(true);
        expect(button.classList.contains('is-current')).toBe(true);

        const head = button.findAll(node => node.classList.contains('sb-chat-file-head'))[0];
        const previewNode = button.findAll(node => node.classList.contains('sb-chat-file-preview'))[0];
        const meta = button.findAll(node => node.classList.contains('sb-chat-file-meta'))[0];

        expect(head).toBeDefined();
        expect(previewNode).toBeDefined();
        expect(meta).toBeDefined();

        expect(head.children.map(node => [node.tagName, node.textContent])).toEqual([
            ['STRONG', fileName],
            ['SMALL', hostileDate],
        ]);
        expect(previewNode.tagName).toBe('SPAN');
        expect(previewNode.textContent).toBe(preview);
        expect(meta.children.map(node => [node.tagName, node.textContent])).toEqual([
            ['SMALL', '3 msg'],
            ['SMALL', fileSize],
        ]);
        expect(button.findAll(node => ['IMG', 'B', 'SVG', 'I'].includes(node.tagName))).toEqual([]);

        button.click();
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith(fileName);
    });

    test('omits compact and current classes and handles empty optional metadata cleanly', () => {
        const { createChatFileButton, innerHtmlWrites } = loadCreateChatFileButton({
            formatChatTimestamp: () => '',
        });

        const button = createChatFileButton(
            { fileName: 'plain-chat', preview: 'hello', lastMessage: 0, chatItems: 0, fileSize: '' },
            'other-chat',
            () => {},
        );

        expect(innerHtmlWrites).toEqual([]);
        expect(button.classList.contains('sb-chat-file')).toBe(true);
        expect(button.classList.contains('is-compact')).toBe(false);
        expect(button.classList.contains('is-current')).toBe(false);

        const head = button.findAll(node => node.classList.contains('sb-chat-file-head'))[0];
        const meta = button.findAll(node => node.classList.contains('sb-chat-file-meta'))[0];
        expect(head.children.map(node => node.textContent)).toEqual(['plain-chat', '']);
        expect(meta.children.map(node => node.textContent)).toEqual(['', '']);
    });

    test('renders empty text instead of literal undefined for partial current-chat placeholders', () => {
        const { createChatFileButton, innerHtmlWrites } = loadCreateChatFileButton({
            formatChatTimestamp: () => '',
        });

        const button = createChatFileButton(
            { fileName: 'unsaved-chat', tokenEstimate: 0 },
            'unsaved-chat',
            () => {},
        );

        expect(innerHtmlWrites).toEqual([]);
        expect(button.classList.contains('is-current')).toBe(true);
        const head = button.findAll(node => node.classList.contains('sb-chat-file-head'))[0];
        const previewNode = button.findAll(node => node.classList.contains('sb-chat-file-preview'))[0];
        const meta = button.findAll(node => node.classList.contains('sb-chat-file-meta'))[0];
        expect(head.children.map(node => node.textContent)).toEqual(['unsaved-chat', '']);
        expect(previewNode.textContent).toBe('');
        expect(meta.children.map(node => node.textContent)).toEqual(['', '']);
    });
});
