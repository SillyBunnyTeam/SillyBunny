import { test } from '@playwright/test';

/*
 * Which engines run a spec. The WebKit and Firefox configs (`playwright.webkit.config.js`, `playwright.firefox.config.js`)
 * select the tests that carry ENGINES_TAG, and an engine drops the tests that carry its exclusion tag. A test that one
 * engine cannot run for a reason that is not a defect of the page takes `{ tag: EXCLUDED_FROM.firefox }` (or `.webkit`)
 * and a comment beside it that names the engine behaviour.
 */

export const ENGINES_TAG = '@engines';

export const EXCLUDED_FROM = Object.freeze({
    firefox: '@no-firefox',
    webkit: '@no-webkit',
});

/**
 * Registers the tests of a spec file for WebKit and Firefox as well as Chromium. The group has no title, so it adds no
 * segment to the title path of a test.
 * @param {() => void} registerTests Registers the tests, as the body of `test.describe()` does
 */
export function inEngines(registerTests) {
    // eslint-disable-next-line playwright/valid-title -- an untitled group is how a whole file takes a tag without changing its titles
    test.describe('', { tag: ENGINES_TAG }, registerTests);
}
