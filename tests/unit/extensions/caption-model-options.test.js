/** @jest-environment jsdom */
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

const settingsHtml = readFileSync(new URL('../../../public/scripts/extensions/caption/settings.html', import.meta.url), 'utf8');
const picker = new DOMParser().parseFromString(settingsHtml, 'text/html').querySelector('#caption_multimodal_model');

describe('Caption model picker', () => {
    // The caption extension shows the saved model with .val() and never writes it back, so a saved model without an
    // option keeps working but the picker shows nothing. The main Claude picker offers the same Opus 4.1 ids.
    test.each(['claude-opus-4-1', 'claude-opus-4-1-20250805'])('offers the saved Claude model %s', model => {
        expect(picker?.querySelector(`option[data-type="anthropic"][value="${model}"]`)).not.toBeNull();
    });
});
