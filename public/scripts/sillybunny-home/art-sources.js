/** Changes with every new set of picture files, because the service worker caches `/img/` by the full URL. */
export const ART_VERSION = '20261202a';

const ART_BASE = '/img/sillybunny/';

/**
 * The pixel placements that `assets-src/art/art-manifest.json` derives for Home, with the size of the file in art
 * pixels. A pixel placement is stored at its own size, so the size is what the layout needs before the picture has
 * loaded. `tests/unit/art/sillybunny-home-art-sources.test.js` reads every file and the manifest, and fails when a size or a
 * name is stale. `chin` is the row under the chin of a figure that can be the shorter one in a banner, counted from the
 * top of the picture: the banner keeps the face above its fade, or leaves the figure out. It is measured on the picture.
 * @type {Readonly<Record<string, { file: string, width: number, height: number, chin?: number }>>}
 */
const PIXEL_ART = Object.freeze({
    'welcome-both': { file: 'welcome-both@native.webp', width: 296, height: 381 },
    'welcome-persona-tewi': { file: 'welcome-persona-tewi@native.webp', width: 134, height: 305 },
    'welcome-next-reisen': { file: 'welcome-next-reisen@native.webp', width: 230, height: 396 },
    'gs-reisen': { file: 'gs-reisen@native.webp', width: 177, height: 396 },
    'gs-reisen-done': { file: 'gs-reisen-done@native.webp', width: 211, height: 404 },
    'help-reisen': { file: 'help-reisen@native.webp', width: 190, height: 402 },
    'extras-tewi': { file: 'extras-tewi@native.webp', width: 150, height: 307 },
    'shortcuts-tewi': { file: 'shortcuts-tewi@native.webp', width: 131, height: 307 },
    'about-reisen': { file: 'about-reisen@native.webp', width: 180, height: 401 },
    'about-tewi': { file: 'about-tewi@native.webp', width: 122, height: 306, chin: 74 },
    'troubleshooting-reisen': { file: 'troubleshooting-reisen@native.webp', width: 188, height: 398 },
    'empty-tewi': { file: 'empty-tewi@native.webp', width: 155, height: 308 },
    'hero-duo': { file: 'hero-duo@native.webp', width: 363, height: 381 },
    'hero-duo-night': { file: 'hero-duo-night@native.webp', width: 342, height: 384 },
    'login-column-day': { file: 'login-column-day@native.webp', width: 272, height: 384 },
    'login-column-night': { file: 'login-column-night@native.webp', width: 272, height: 384 },
    'login-banner-day': { file: 'login-banner-day@native.webp', width: 352, height: 212 },
    'login-banner-night': { file: 'login-banner-night@native.webp', width: 352, height: 212 },
});

/**
 * Where the weight of each hero picture lies, in art pixels from its left edge: the centroid of the opacity of the
 * still. The two figures stand left of the middle and the sky fills the right, so a panel centred on the box of the
 * picture shows it leaning left. Measure it again when a hero picture changes.
 * @type {Readonly<Record<string, number>>}
 */
const HERO_CENTRE = Object.freeze({
    'hero-duo': 169.5,
    'hero-duo-night': 145.0,
});

/**
 * @param {string} id For example `hero-duo`.
 * @returns {number} Art pixels from the left edge; the middle of the picture for a picture with no measured centre.
 */
export function getHeroCentre(id) {
    return HERO_CENTRE[id] ?? getPixelArt(id).width / 2;
}

/**
 * The pixel art that moves, with the description of its motion that `breath-frames.mjs` writes beside the pictures
 * (`<scene>--breath.json`). The description names the pictures of each figure, so nothing else is listed here.
 * @type {Readonly<Record<string, string>>}
 */
const PIXEL_MOTION = Object.freeze({
    'hero-duo': 'hero-duo--breath.json',
    'hero-duo-night': 'hero-duo-night--breath.json',
    'welcome-both': 'welcome-both--breath.json',
    'welcome-persona-tewi': 'welcome-persona-tewi--breath.json',
    'welcome-next-reisen': 'welcome-next-reisen--breath.json',
});

/**
 * @param {string} file A file name in the picture folder.
 * @returns {string}
 */
export function pictureUrl(file) {
    return `${ART_BASE}${file}?v=${ART_VERSION}`;
}

/**
 * @param {string} id For example `gs-reisen`.
 * @returns {{ id: string, url: string, width: number, height: number, chin?: number }}
 */
export function getPixelArt(id) {
    const art = PIXEL_ART[id];
    if (!art) {
        throw new Error(`There is no pixel art named "${id}". Add it to PIXEL_ART in art-sources.js and to the export spec.`);
    }
    return { id, url: pictureUrl(art.file), width: art.width, height: art.height, ...(art.chin !== undefined && { chin: art.chin }) };
}

/**
 * @param {string} id For example `hero-duo`.
 * @returns {string | null} The file name of the description of its motion, or null when it stands still.
 */
export function getPixelMotionFile(id) {
    return PIXEL_MOTION[id] ?? null;
}

/** @returns {string[]} */
export function listPixelArtIds() {
    return Object.keys(PIXEL_ART);
}

/** Local time. No location is used, so this is the user's clock and not the sun. */
const NIGHT_STARTS_AT_HOUR = 19;
const NIGHT_ENDS_BEFORE_HOUR = 6;

/**
 * The hero art for the time of day: the moon scene from 19:00 to 05:59 local time, the day scene otherwise.
 * Home calls this when it renders, so the hero does not change under the user while Home is shown.
 * @param {Date} now
 * @returns {'hero-duo' | 'hero-duo-night'}
 */
export function chooseHeroArt(now) {
    const hour = now.getHours();
    return hour >= NIGHT_STARTS_AT_HOUR || hour < NIGHT_ENDS_BEFORE_HOUR ? 'hero-duo-night' : 'hero-duo';
}

/**
 * A tinted box that stands where artwork goes, and is all there is to see where the art has no file. Its name is its size
 * key in `sillybunny-home.css` and what a spec finds it by; it is never shown as text.
 * @param {string} name For example `row-reisen`.
 * @returns {HTMLDivElement}
 */
export function createArtPlaceholder(name) {
    const art = document.createElement('div');
    art.className = 'sbHomeArt';
    art.dataset.sbArtPlaceholder = name;
    art.setAttribute('aria-hidden', 'true');
    return art;
}
