import { describe, expect, test } from '@jest/globals';
import { isOverlaySurface, viewportsFor } from '../../support/helpers/surface-matrix.js';
import { SURFACES } from '../../support/helpers/surfaces/index.js';
import { OPENERLESS } from '../../support/helpers/surfaces/openerless.js';

/** The overlays of the registry by the key that `OPENERLESS` uses: a surface id, or `<surface id>~<state id>`. */
const overlays = new Map(SURFACES.flatMap(surface => [
    ...(isOverlaySurface(surface) ? [[surface.id, surface]] : []),
    ...(surface.states ?? []).filter(state => state.root !== undefined || isOverlaySurface(surface)).map(state => [`${surface.id}~${state.id}`, surface]),
]));

describe('the overlays that no user opens', () => {
    test('every entry names an overlay of the registry, or a state of one, and a viewport that it exists at', () => {
        const unknown = Object.keys(OPENERLESS).filter(key => {
            const [unit, viewport] = key.split('@');
            const surface = overlays.get(unit);
            return !surface || (viewport !== undefined && !viewportsFor(surface).includes(viewport));
        });
        expect(unknown).toEqual([]);
    });

    test('every entry says why', () => {
        expect(Object.entries(OPENERLESS).filter(([, reason]) => reason.trim().length <= 20).map(([key]) => key)).toEqual([]);
    });

    test('the list is sorted, so that a diff shows one change for one surface', () => {
        const keys = Object.keys(OPENERLESS);
        expect(keys).toEqual([...keys].sort());
    });
});
