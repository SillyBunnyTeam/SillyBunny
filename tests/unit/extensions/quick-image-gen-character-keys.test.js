import { describe, expect, test } from '@jest/globals';

import { readClientModule } from '../../support/util/load-declarations.js';

const { ast } = readClientModule('scripts/extensions/quick-image-gen/index.js');

const functionNamed = name => ast.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === name);

function walk(node, visit) {
    if (!node || typeof node.type !== 'string') {
        return;
    }
    visit(node);
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (child && typeof child === 'object') {
                walk(child, visit);
            }
        }
    }
}

const keyName = property => property.key.name ?? property.key.value;
const sorted = names => [...new Set(names)].sort();

/** The keys of the object literal that a function returns, without the spreads. */
function readReturnedKeys(name) {
    const keys = [];
    walk(functionNamed(name), (node) => {
        if (node.type === 'ReturnStatement' && node.argument?.type === 'ObjectExpression') {
            keys.push(...node.argument.properties.filter(property => property.type === 'Property').map(keyName));
        }
    });
    return sorted(keys);
}

/** The keys that a function assigns on a given object: `<object>.<key> = ...`. */
function readAssignedKeys(name, object) {
    const keys = [];
    walk(functionNamed(name), (node) => {
        if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && node.left.object.name === object && !node.left.computed) {
            keys.push(node.left.property.name);
        }
    });
    return sorted(keys);
}

/** The keys that `applyCharScopedStateToGenerationSettings()` names: in its lists of keys and in its `hasOwnProperty` checks. */
function readGenerationKeys() {
    const keys = [];
    walk(functionNamed('applyCharScopedStateToGenerationSettings'), (node) => {
        if (node.type === 'ArrayExpression') {
            keys.push(...node.elements.filter(element => element.type === 'Literal').map(element => element.value));
        }
        if (node.type === 'CallExpression' && node.callee.property?.name === 'call' && node.arguments[1]?.type === 'Literal') {
            keys.push(node.arguments[1].value);
        }
    });
    return sorted(keys);
}

describe('the character-scoped keys of Quick Image Gen', () => {
    const keys = readReturnedKeys('cloneCharScopedState');
    const referenceKeys = keys.filter(key => /Ref(erence|Image)/.test(key));

    test('reads the keys that a character can override from cloneCharScopedState()', () => {
        expect(keys).toEqual(expect.arrayContaining(['prompt', 'width', 'naiPreciseReference', 'localRefImage']));
        expect(referenceKeys.length).toBeGreaterThanOrEqual(6);
    });

    test.each([
        ['applyCharScopedStateToGenerationSettings()', () => readGenerationKeys(), keys],
        ['applyCharScopedState()', () => readAssignedKeys('applyCharScopedState', 's'), keys],
        ['getGlobalConfigurationSettings()', () => readReturnedKeys('getGlobalConfigurationSettings'), keys],
        ['clearCharacterReferenceSettings()', () => readAssignedKeys('clearCharacterReferenceSettings', 'settings'), referenceKeys],
    ])('%s names exactly the keys it is meant to', (_name, read, expected) => {
        expect(read()).toEqual(sorted(expected));
    });
});
