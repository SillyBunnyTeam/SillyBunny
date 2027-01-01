import { jest } from '@jest/globals';
import { createI18nMock } from './i18n-mock.js';

export async function mockSettingsRowPeers(mobileQuery) {
    await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
        animateHeightFrom: jest.fn(),
        animateIn: jest.fn(),
        animateOut: jest.fn((_element, _frames, hide) => hide()),
        play: jest.fn(),
        stopMotion: jest.fn(),
        MOTION_FAST: 200,
        MOTION_SLOW: 250,
        MOTION_POPOVER_CLOSE: 150,
        MOTION_EASE_OUT_CUBIC: 'cubic-bezier(0.33, 1, 0.68, 1)',
        SPRING_SHEET: {},
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
        ...(mobileQuery === undefined ? {} : { MOBILE_QUERY: mobileQuery }),
        positionPopover: jest.fn(() => '0px 0'),
    }));
    await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
        blockUpstreamDrawerClose: jest.fn(),
        createSheetController: jest.fn(),
    }));
}
