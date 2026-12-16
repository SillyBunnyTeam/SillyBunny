/** `{{char}}` and `{{user}}`, with spaces allowed inside, and the older `<BOT>`, `<CHAR>` and `<USER>`. */
const NAME_MACRO = /\{\{\s*(char|user)\s*\}\}|<(BOT|CHAR|USER)>/gi;

/**
 * Puts the two names into a text that a list shows about a card, as the creator notes of the editor do. It reads no
 * state and runs no other macro, so a row names its own card and not the open one, and a macro with an effect
 * ({{setvar}}) or a changing value ({{random}}) stays as written until the card is opened.
 * @param {string} text
 * @param {{ char: string, user: string }} names
 * @returns {string}
 */
export function substituteNameMacros(text, { char, user }) {
    if (!text.includes('{{') && !text.includes('<')) {
        return text;
    }
    return text.replace(NAME_MACRO, (_macro, curlyName, angleName) => ((curlyName ?? angleName).toLowerCase() === 'user' ? user : char));
}
