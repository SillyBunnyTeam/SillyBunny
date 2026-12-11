import * as acorn from 'acorn';

const SETTINGS_KEY = 'inChatAgents';
const SETTINGS_ROOT_NAMES = new Set(['extension_settings', 'extensionSettings']);
const MUTATING_ARRAY_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
const MUTATING_OBJECT_CALLS = new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf']);
const MUTATING_REFLECT_CALLS = new Set(['set', 'defineProperty', 'deleteProperty']);

function parseSource(source) {
    const options = { ecmaVersion: 'latest', locations: true, allowHashBang: true };
    try {
        return acorn.parse(source, { ...options, sourceType: 'module' });
    } catch {
        return acorn.parse(source, { ...options, sourceType: 'script' });
    }
}

function walk(node, visit) {
    if (!node || typeof node.type !== 'string') return;
    visit(node);
    for (const [key, value] of Object.entries(node)) {
        if (key === 'loc') continue;
        if (Array.isArray(value)) value.forEach(child => walk(child, visit));
        else if (value && typeof value === 'object') walk(value, visit);
    }
}

function unwrap(node) {
    let current = node;
    while (current && (current.type === 'ChainExpression' || current.type === 'ParenthesizedExpression')) {
        current = current.expression;
    }
    return current;
}

function propertyName(member, stringConstants) {
    if (!member.computed) return member.property.name;
    const key = member.property;
    if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
    if (key.type === 'TemplateLiteral' && key.expressions.length === 0) return key.quasis[0].value.cooked;
    if (key.type === 'Identifier') return stringConstants.get(key.name) ?? null;
    return null;
}

function collectBoundNames(pattern, names) {
    if (!pattern) return;
    if (pattern.type === 'Identifier') names.push(pattern.name);
    else if (pattern.type === 'ObjectPattern') pattern.properties.forEach(property => collectBoundNames(property.value ?? property.argument, names));
    else if (pattern.type === 'ArrayPattern') pattern.elements.forEach(element => collectBoundNames(element, names));
    else if (pattern.type === 'AssignmentPattern') collectBoundNames(pattern.left, names);
    else if (pattern.type === 'RestElement') collectBoundNames(pattern.argument, names);
}

function collectWriteTargets(target, found) {
    if (!target) return;
    if (target.type === 'MemberExpression') found.push(target);
    else if (target.type === 'ObjectPattern') target.properties.forEach(property => collectWriteTargets(property.value ?? property.argument, found));
    else if (target.type === 'ArrayPattern') target.elements.forEach(element => collectWriteTargets(element, found));
    else if (target.type === 'AssignmentPattern') collectWriteTargets(target.left, found);
    else if (target.type === 'RestElement') collectWriteTargets(target.argument, found);
}

/**
 * Finds the places in one source file that write `extension_settings.inChatAgents`: an assignment, an update, a
 * loop target, `delete`, `Object.assign()` and similar calls, or an array mutator on that object or on anything
 * below it. The object counts when it is reached through `extension_settings`, a `.extensionSettings` property (for
 * example of `getContext()`), or a variable of the file that holds one of them or the object itself. The chat message
 * field `extra.inChatAgents` is another object and never matches.
 *
 * It does not follow an object that a call hands to another function, and it does not see a write of the whole
 * settings object that carries the key (`Object.assign(extension_settings, { inChatAgents })`).
 *
 * @param {string} source
 * @returns {{ line: number, form: string }[]}
 */
export function findAgentSettingsWrites(source) {
    const ast = parseSource(source);
    const stringConstants = new Map();
    const settingsVariables = new Set();
    const agentVariables = new Set();
    const bindings = [];

    walk(ast, (node) => {
        if (node.type === 'ImportSpecifier' && SETTINGS_ROOT_NAMES.has(node.imported.name ?? node.imported.value)) {
            settingsVariables.add(node.local.name);
        } else if (node.type === 'VariableDeclarator' && node.init) {
            bindings.push({ id: node.id, init: node.init });
            if (node.id.type === 'Identifier' && node.init.type === 'Literal' && typeof node.init.value === 'string') {
                stringConstants.set(node.id.name, node.init.value);
            }
        } else if (node.type === 'AssignmentExpression' && node.left.type !== 'MemberExpression') {
            bindings.push({ id: node.left, init: node.right });
        }
    });

    const isSettingsObject = (expression) => {
        const node = unwrap(expression);
        if (node?.type === 'Identifier') return SETTINGS_ROOT_NAMES.has(node.name) || settingsVariables.has(node.name);
        return node?.type === 'MemberExpression' && propertyName(node, stringConstants) === 'extensionSettings';
    };
    const isAgentSettingsObject = (expression) => {
        const node = unwrap(expression);
        if (node?.type === 'Identifier') return agentVariables.has(node.name);
        if (node?.type === 'LogicalExpression') return isAgentSettingsObject(node.left);
        return node?.type === 'MemberExpression'
            && isSettingsObject(node.object)
            && propertyName(node, stringConstants) === SETTINGS_KEY;
    };
    const isAgentSettingsPath = (expression) => {
        const node = unwrap(expression);
        if (isAgentSettingsObject(node)) return true;
        return node?.type === 'MemberExpression' && isAgentSettingsPath(node.object);
    };

    // A chain such as `const settings = getContext().extensionSettings; const mine = settings.inChatAgents;` needs
    // the binding of `settings` before the binding of `mine`, whatever their order in the file.
    for (let pass = 0; pass < 3; pass++) {
        for (const { id, init } of bindings) {
            const names = [];
            collectBoundNames(id, names);
            if (isSettingsObject(init)) names.forEach(name => settingsVariables.add(name));
            else if (isAgentSettingsPath(init)) names.forEach(name => agentVariables.add(name));
        }
    }

    const writes = [];
    const report = (node, form) => writes.push({ line: node.loc.start.line, form });

    walk(ast, (node) => {
        if (node.type === 'AssignmentExpression' || node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
            const targets = [];
            collectWriteTargets(node.left, targets);
            if (targets.some(isAgentSettingsPath)) report(node, node.type === 'AssignmentExpression' ? 'assignment' : 'loop target');
        } else if (node.type === 'UpdateExpression') {
            if (unwrap(node.argument)?.type === 'MemberExpression' && isAgentSettingsPath(node.argument)) report(node, 'update');
        } else if (node.type === 'UnaryExpression' && node.operator === 'delete') {
            if (isAgentSettingsPath(node.argument)) report(node, 'delete');
        } else if (node.type === 'CallExpression') {
            const callee = unwrap(node.callee);
            if (callee?.type !== 'MemberExpression') return;
            const method = propertyName(callee, stringConstants);
            const objectName = unwrap(callee.object)?.name;
            const firstArgument = node.arguments[0];
            const isStaticMutation = (objectName === 'Object' && MUTATING_OBJECT_CALLS.has(method))
                || (objectName === 'Reflect' && MUTATING_REFLECT_CALLS.has(method));
            if (isStaticMutation) {
                if (firstArgument && isAgentSettingsPath(firstArgument)) report(node, `${objectName}.${method}()`);
            } else if (MUTATING_ARRAY_METHODS.has(method) && isAgentSettingsPath(callee.object)) {
                report(node, `.${method}()`);
            }
        }
    });

    return writes;
}
