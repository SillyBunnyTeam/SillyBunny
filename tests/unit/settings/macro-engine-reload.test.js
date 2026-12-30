/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, expect, jest, test } from '@jest/globals';
import { importPowerUserModule } from '../../support/util/power-user-harness.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const reloadSafely = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-safe-reload.js', () => ({ reloadSafely }));

let cleanup;
afterEach(() => cleanup?.());

test('the reload that the switch of the macro engine offers asks about work that is not saved', async () => {
    const loaded = await importPowerUserModule();
    ({ cleanup } = loaded);
    const toastr = globalThis.toastr = createToastrRecorder();
    document.body.innerHTML = '<input id="experimental_macro_engine" type="checkbox">';
    let saved;
    loaded.mocks.script.eventSource.once = (_event, listener) => { saved = listener; };
    await loaded.runReady();
    window.$('#experimental_macro_engine').trigger('input');
    saved();
    expect(toastr.live).toHaveLength(1);
    await toastr.live[0].options.onclick();
    expect(reloadSafely).toHaveBeenCalledTimes(1);
});
