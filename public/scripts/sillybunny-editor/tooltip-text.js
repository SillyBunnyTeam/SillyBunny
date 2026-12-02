/**
 * Shared tooltip and action-label readers.
 *
 * Tooltip extensions such as SillyTavern-Tooltips move `title` into `data-sttt--title` and remove `title`.
 * Reading through these helpers keeps menu labels, descriptions and accessibility names intact whether
 * the text stayed on `title` or was relocated.
 */

export const TOOLTIP_SELECTOR = '[title], [data-sttt--title], [data-tooltip]';

// Settings rows read only `title` and its relocated copy: upstream and extensions also use `data-tooltip` for hover
// hints that were never meant as row subtitles.
export const TITLE_SELECTOR = '[title], [data-sttt--title]';

/**
 * Returns the trimmed `title` text, or its copy in `data-sttt--title` when a tooltip extension moved it.
 * @param {Element|null|undefined} element
 * @returns {string}
 */
export function getTitleAttributeText(element) {
    if (!(element instanceof Element)) return '';
    return (element.getAttribute('title') || element.getAttribute('data-sttt--title') || '').trim();
}

/**
 * Returns the trimmed tooltip text from `title`, `data-sttt--title` or `data-tooltip`.
 * @param {Element|null|undefined} element
 * @returns {string}
 */
export function getTooltipText(element) {
    if (!(element instanceof Element)) return '';
    return getTitleAttributeText(element) || (element.getAttribute('data-tooltip') || '').trim();
}

/**
 * Extracts a readable fallback key from `data-i18n`, preferring `[title]` entries and stripping `[attr]` prefixes.
 * @param {Element|null|undefined} element
 * @returns {string}
 */
export function getI18nFallbackLabel(element) {
    if (!(element instanceof Element)) return '';
    const raw = element.getAttribute('data-i18n')?.trim();
    if (!raw) return '';
    const titleKey = raw.match(/(?:^|;)\s*\[title\]([^;]+)/)?.[1]?.trim();
    if (titleKey) return titleKey;
    for (const entry of raw.split(';')) {
        const cleaned = entry.trim().replace(/^\[[^\]]+\]/, '').trim();
        if (cleaned) return cleaned;
    }
    return '';
}

/**
 * Resolves a single-line action label from an element's tooltip, `aria-label`, cleaned `data-i18n` or fallback.
 * @param {Element|null|undefined} element
 * @param {string} [fallback='']
 * @returns {string}
 */
export function getActionLabel(element, fallback = '') {
    if (!(element instanceof Element)) return fallback;
    const tooltip = getTooltipText(element);
    const firstLine = tooltip.split(/\r?\n/).map(line => line.trim()).find(Boolean);
    if (firstLine) return firstLine;
    const ariaLabel = element.getAttribute('aria-label')?.trim();
    if (ariaLabel) return ariaLabel;
    return getI18nFallbackLabel(element) || fallback;
}
