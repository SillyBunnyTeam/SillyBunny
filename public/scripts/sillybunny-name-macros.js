/** `{{char}}` and `{{user}}`, with spaces allowed inside, and the older `<BOT>`, `<CHAR>` and `<USER>`. */
const NAME_MACRO = /\{\{\s*(char|user)\s*\}\}|<(BOT|CHAR|USER)>/iy;
const MACRO_START = /[{<]/;

/**
 * Puts the two names into a text that a list shows about a card, as the creator notes of the editor do. It reads no
 * state and runs no other macro, so a row names its own card and not the open one, and a macro with an effect
 * ({{setvar}}) or a changing value ({{random}}) stays as written until the card is opened.
 * @param {string} text
 * @param {{ char: string, user: string }} names
 * @param {number} [limit] The most characters to return. The text is read only as far as they need, so a short
 *   preview of long creator notes stays cheap.
 * @returns {string}
 */
export function substituteNameMacros(text, { char, user }, limit = Infinity) {
    let result = '';
    let index = 0;
    while (result.length < limit && index < text.length) {
        const span = text.slice(index, index + limit - result.length);
        const start = span.search(MACRO_START);
        if (start < 0) {
            result += span;
            break;
        }
        result += span.slice(0, start);
        NAME_MACRO.lastIndex = index + start;
        const macro = NAME_MACRO.exec(text);
        if (macro) {
            result += (macro[1] ?? macro[2]).toLowerCase() === 'user' ? user : char;
            index = NAME_MACRO.lastIndex;
        } else {
            result += text[index + start];
            index += start + 1;
        }
    }
    return result.slice(0, limit);
}
