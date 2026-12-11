import { test } from '@playwright/test';
import fs from 'node:fs';
import { variantContextOptions } from '../helpers/surface-matrix.js';
import { bootSurfaceApp, openSurface } from '../helpers/surfaces/boot.js';
import { SURFACES } from '../helpers/surfaces/index.js';

const cases = JSON.parse(process.env.K7_PROBE ?? '[]');
const out = process.env.K7_OUT ?? '/tmp/k7-probe.json';

for (const item of cases) {
    test(`probe ${item.surface} ${item.viewport} ${item.selector}`, async ({ browser, baseURL, locale, timezoneId }) => {
        const surface = SURFACES.find(candidate => candidate.id === item.surface);
        const storageState = test.info().project.use.storageState;
        const variant = { viewport: item.viewport };
        const context = await browser.newContext({ ...variantContextOptions(variant), baseURL, locale, timezoneId, ...(storageState ? { storageState } : {}) });
        const page = await context.newPage();
        await bootSurfaceApp(page, baseURL, { variant, needs: surface.needs ?? [] });
        await openSurface(page, surface, { viewport: item.viewport, stateId: item.state });
        const result = [];
        const locator = page.locator(item.selector);
        const count = Math.min(await locator.count(), item.limit ?? 3);
        for (let index = 0; index < count; index++) {
            const target = locator.nth(index);
            if (!await target.isVisible()) continue;
            const read = () => target.evaluate((el, depth) => {
                const alpha = c => { const m = c.match(/\/\s*([\d.]+%?)\s*\)$/); if (m) return m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]); return c === 'transparent' || c === 'rgba(0, 0, 0, 0)' ? 0 : 1; };
                const nodes = [el]; let n = el.parentElement;
                for (let i = 0; i < depth && n && n !== document.body; i++, n = n.parentElement) nodes.push(n);
                return {
                    fv: el.matches(':focus-visible'),
                    nodes: nodes.map(node => {
                        const s = getComputedStyle(node);
                        return { path: `${node.tagName.toLowerCase()}${node.id ? '#' + node.id : ''}${[...node.classList].slice(0, 3).map(c => '.' + c).join('')}`, outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 && alpha(s.outlineColor) > 0 ? `${s.outlineWidth} ${s.outlineColor} off ${s.outlineOffset}` : '', shadow: s.boxShadow === 'none' ? '' : s.boxShadow, border: s.borderTopColor };
                    }),
                };
            }, 6);
            await page.evaluate(() => document.activeElement?.blur?.());
            const rest = await read();
            // keyboard focus
            await page.keyboard.press('Tab');
            await target.focus();
            await page.keyboard.press('Shift+Tab');
            await page.keyboard.press('Tab');
            const focused = await target.evaluate(el => document.activeElement === el);
            await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
            const now = await read();
            const rules = await target.evaluate((el, [depth, all]) => {
                const nodes = [el]; let n = el.parentElement;
                for (let i = 0; i < depth && n && n !== document.body; i++, n = n.parentElement) nodes.push(n);
                const found = [];
                const walk = (list, sheet) => {
                    for (const rule of list) {
                        if (rule.cssRules && rule.media && !matchMedia(rule.media.mediaText).matches) continue;
                        if (rule.selectorText !== undefined) {
                            const s = rule.style;
                            const sets = ['boxShadow', 'outline', 'outlineStyle', 'outlineWidth', 'outlineColor', 'borderColor', 'border'].filter(prop => s[prop]);
                            if (!sets.length || (!all && !/focus/.test(rule.selectorText))) continue;
                            nodes.forEach((node, i) => {
                                let m = false; try { m = node.matches(rule.selectorText); } catch {}
                                if (m) found.push({ node: i, selector: rule.selectorText.slice(0, 220), sheet: (sheet.href ?? 'inline').split('/').pop(), props: sets.map(prop => `${prop}: ${s[prop]}${s.getPropertyPriority(prop === 'boxShadow' ? 'box-shadow' : prop) ? ' !important' : ''}`.slice(0, 120)) });
                            });
                        } else if (rule.cssRules) walk(rule.cssRules, sheet);
                    }
                };
                for (const sheet of document.styleSheets) { try { walk(sheet.cssRules, sheet); } catch {} }
                return found;
            }, [item.all ? 0 : 3, item.all]);
            const info = await target.evaluate(el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); const row = el.closest('.ds-row'); return { rect: [r.x, r.y, r.width, r.height].map(Math.round), opacity: s.opacity, clip: s.clip, parent: el.parentElement.outerHTML.slice(0, 300), row: row ? row.className : null, sib: el.nextElementSibling?.outerHTML.slice(0, 200) }; });
            result.push({ index, info, focused, computed: await target.evaluate(el => { const s = getComputedStyle(el); return `shadow=${s.boxShadow} | outline=${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor} | transition=${s.transitionProperty}`; }), rules, fv: now.fv, changes: now.nodes.map((node, i) => ({ path: node.path, outline: node.outline !== rest.nodes[i].outline ? node.outline : undefined, shadow: node.shadow !== rest.nodes[i].shadow ? node.shadow : undefined, border: node.border !== rest.nodes[i].border ? `${rest.nodes[i].border} -> ${node.border}` : undefined })).filter(change => change.outline || change.shadow || change.border) });
        }
        const all = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
        all[`${item.surface}${item.state ? '~' + item.state : ''}@${item.viewport}|${item.selector}`] = result;
        fs.writeFileSync(out, JSON.stringify(all, null, 1));
        await context.close();
    });
}
