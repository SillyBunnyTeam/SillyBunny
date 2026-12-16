import fs from 'node:fs';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'acorn';

const source = fs.readFileSync(new URL('../../../src/server-main.js', import.meta.url), 'utf8');
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });

function isMemberCall(node, objectName, propertyName) {
    return node?.type === 'CallExpression'
        && node.callee?.type === 'MemberExpression'
        && !node.callee.computed
        && node.callee.object?.type === 'Identifier'
        && node.callee.object.name === objectName
        && node.callee.property?.type === 'Identifier'
        && node.callee.property.name === propertyName;
}

function statementBody(node) {
    if (!node) return [];
    return node.type === 'BlockStatement' ? node.body : [node];
}

function isDeleteEnvVar(statement, envName) {
    const expr = statement?.type === 'ExpressionStatement' ? statement.expression : null;
    const arg = expr?.type === 'UnaryExpression' && expr.operator === 'delete' ? expr.argument : null;
    return arg?.type === 'MemberExpression'
        && !arg.computed
        && arg.property?.type === 'Identifier'
        && arg.property.name === envName
        && arg.object?.type === 'MemberExpression'
        && !arg.object.computed
        && arg.object.object?.type === 'Identifier'
        && arg.object.object.name === 'process'
        && arg.object.property?.type === 'Identifier'
        && arg.object.property.name === 'env';
}

describe('launch-token server mounting', () => {
    test('mounts only the enabled gate immediately after helmet and before other request middleware', () => {
        expect(source).toMatch(/import createLaunchTokenMiddleware, \{ LAUNCH_COOKIE_NAME \} from '\.\/middleware\/launchToken\.js';/);
        const helmetIdx = ast.body.findIndex(stmt => stmt.type === 'ExpressionStatement'
            && isMemberCall(stmt.expression, 'app', 'use')
            && stmt.expression.arguments[0]?.type === 'CallExpression'
            && stmt.expression.arguments[0].callee?.type === 'Identifier'
            && stmt.expression.arguments[0].callee.name === 'helmet');
        expect(helmetIdx).toBeGreaterThan(-1);

        const declStmt = ast.body[helmetIdx + 1];
        expect(declStmt?.type).toBe('VariableDeclaration');
        expect(declStmt.declarations).toHaveLength(1);
        expect(declStmt.declarations[0].id).toMatchObject({ type: 'Identifier', name: 'launchTokenMiddleware' });
        expect(declStmt.declarations[0].init).toMatchObject({
            type: 'CallExpression',
            callee: { type: 'Identifier', name: 'createLaunchTokenMiddleware' },
        });

        const guardStmt = ast.body[helmetIdx + 2];
        expect(guardStmt?.type).toBe('IfStatement');
        expect(guardStmt.test).toMatchObject({ type: 'Identifier', name: 'launchTokenMiddleware' });
        const guardBody = statementBody(guardStmt.consequent);
        expect(guardBody).toHaveLength(2);
        expect(guardBody[0].type).toBe('ExpressionStatement');
        expect(isMemberCall(guardBody[0].expression, 'app', 'use')).toBe(true);
        expect(guardBody[0].expression.arguments[0]).toMatchObject({ type: 'Identifier', name: 'launchTokenMiddleware' });
        expect(isDeleteEnvVar(guardBody[1], 'SILLYBUNNY_LAUNCH_TOKEN')).toBe(true);

        const compressionStmt = ast.body[helmetIdx + 3];
        expect(compressionStmt?.type).toBe('ExpressionStatement');
        expect(isMemberCall(compressionStmt.expression, 'app', 'use')).toBe(true);
        expect(compressionStmt.expression.arguments[0]).toMatchObject({
            type: 'CallExpression',
            callee: { type: 'Identifier', name: 'getResponseCompressionMiddleware' },
        });
        const mount = source.indexOf('app.use(launchTokenMiddleware);');
        for (const following of [
            'app.use(responseTime());',
            'app.use(express.json(',
            'app.use(cors(corsOptions));',
            'app.use(cookieSession(',
            'app.use(basicAuthMiddleware);',
            'app.use(whitelistMiddleware);',
            'app.use(setUserDataMiddleware);',
            'app.use(express.static(',
        ]) {
            expect(source.indexOf(following)).toBeGreaterThan(mount);
        }
    });

    test('protects only the launch-cookie name, before any expiration, only while the gate is enabled, and mounts after CSRF', () => {
        const csrfMiddlewareIndex = source.indexOf('app.use(csrfSyncProtection.csrfSynchronisedProtection);');
        const clearRouteIndex = source.indexOf('app.post(\'/api/cookies/clear\'');
        const clearRoute = source.slice(clearRouteIndex, source.indexOf('// Static files', clearRouteIndex));
        const protection = 'if (launchTokenMiddleware) {\n        cookieNames.delete(LAUNCH_COOKIE_NAME);\n    }';

        expect(csrfMiddlewareIndex).toBeGreaterThan(-1);
        expect(clearRouteIndex).toBeGreaterThan(csrfMiddlewareIndex);
        expect(clearRoute).toContain(protection);
        expect(clearRoute.indexOf(protection)).toBeGreaterThan(clearRoute.indexOf('const cookieNames = new Set(['));
        expect(clearRoute.indexOf(protection)).toBeLessThan(clearRoute.indexOf('for (const name of cookieNames)'));
        expect(clearRoute).toContain('request.session = null;');
        expect(clearRoute).toContain('response.cookie(name, \'\', options);');
        expect(clearRoute.match(/cookieNames\.delete\(/g)).toHaveLength(1);
    });

    test('mounts POST /__sillybunny/trim only under the launch-token gate before CSRF and flushes compile cache', () => {
        const trimIndex = source.indexOf('app.post(\'/__sillybunny/trim\'');
        const mountIndex = source.indexOf('app.use(launchTokenMiddleware);');
        const csrfIndex = source.indexOf('// CSRF Protection //');
        expect(trimIndex).toBeGreaterThan(mountIndex);
        expect(trimIndex).toBeLessThan(csrfIndex);
        const guardedTrimMount = ast.body.some(stmt => stmt.type === 'IfStatement'
            && stmt.test?.type === 'Identifier'
            && stmt.test.name === 'launchTokenMiddleware'
            && statementBody(stmt.consequent).some(inner => inner.type === 'ExpressionStatement'
                && isMemberCall(inner.expression, 'app', 'post')
                && inner.expression.arguments[0]?.type === 'Literal'
                && inner.expression.arguments[0].value === '/__sillybunny/trim'));
        expect(guardedTrimMount).toBe(true);
        expect(source).toContain('if (request.headers.origin) {');
        expect(source).toContain('./node-compile-cache.js');
        expect(source).toContain('flushNodeCompileCache();');

        const serverEntry = fs.readFileSync(new URL('../../../server.js', import.meta.url), 'utf8');
        expect(serverEntry).toContain('./src/node-compile-cache.js');
        expect(serverEntry).toContain('enableNodeCompileCache();');
        expect(serverEntry.indexOf('enableNodeCompileCache();')).toBeLessThan(serverEntry.indexOf('./src/server-supervisor.js'));
        expect(source).toContain('serverEvents.on(\'memory_trim\'');
        expect(source).toContain('getDefaultStaticCompressionCache().clear();');
        expect(source).toContain('clearFrontendManifestCache();');
        expect(source).not.toContain('setImmediate(flushNodeCompileCache)');
    });

    test('service worker treats Android per-install *.localhost origins as loopback', () => {
        const swSource = fs.readFileSync(new URL('../../../public/sw.js', import.meta.url), 'utf8');
        const match = swSource.match(/const SB_IPV4_LOOPBACK_RE = [^\n]+;\n[\s\S]*?function isLoopbackHost\(hostname\) \{[\s\S]*?\n\}/);
        expect(match).not.toBeNull();
        const isLoopbackHost = new Function(`${match[0]}\nreturn isLoopbackHost;`)();
        expect(isLoopbackHost('localhost')).toBe(true);
        expect(isLoopbackHost('sb-abcdefghijklmnopqrstuvwxyz.localhost')).toBe(true);
        expect(isLoopbackHost('127.0.0.1')).toBe(true);
        expect(isLoopbackHost('example.com')).toBe(false);
    });
});
