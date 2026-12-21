import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tabs = fs.readFileSync(path.join(repoRoot, 'public/scripts/sillybunny-tabs.js'), 'utf8');
const sampling = fs.readFileSync(path.join(repoRoot, 'public/scripts/sillybunny-tabs/sampling-panel.js'), 'utf8');
const panels = fs.readFileSync(path.join(repoRoot, 'public/scripts/sillybunny-tabs/backend-panels.js'), 'utf8');

describe('Backend section header', () => {
    test('uses an activatable shared row that opens Connections and exposes the backend value', () => {
        expect(tabs).toMatch(/createRow\(\{ activatable: true, label: 'Backend', subtitle: note, arrow: true, onActivate: \(\) => openShell\('left', 'connections'\) \}\)/);
        expect(tabs).toContain("row.setAttribute('aria-label', `Backend: ${title}`)");
        expect(tabs).toContain("row.classList.add('sb-backend-context-row')");
        expect(tabs).toContain('sb-backend-section-value');
    });

    test('keeps the Sampling subtitle and updates the row value with the active backend', () => {
        expect(sampling).toContain('Some backends ignore samplers they do not support');
        expect(panels).toContain('value && value.textContent !== modeLabel.replace(/^Backend:\\s*/, \'\')');
    });
});
