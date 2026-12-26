export function createI18nMock() {
    return {
        t(strings, ...values) {
            const text = strings.reduce((result, string, index) => result + string + (values[index] !== undefined ? `\${${index}}` : ''), '');
            return text.replace(/\$\{(\d+)\}/g, (match, index) => values[index]);
        },
        translate(text, key = null) {
            const translationKey = key || text;
            return translationKey === null || translationKey === undefined ? '' : text;
        },
    };
}
