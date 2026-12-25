export function createI18nMock() {
    return {
        t(strings, ...values) {
            const text = strings.reduce((result, string, index) => result + string + (values[index] !== undefined ? `\${${index}}` : ''), '');
            return text.replace(/\$\{(\d+)\}/g, (match, index) => values[index]);
        },
        translate(text) {
            return text === null || text === undefined ? '' : text;
        },
    };
}
