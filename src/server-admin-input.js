export function createHttpError(status, message) {
    return Object.assign(new Error(message), { status });
}

/**
 * Reads an optional boolean request field. Only a real boolean is accepted, so a string such as "false" cannot turn a flag on.
 * @param {unknown} value
 * @param {string} fieldName
 * @param {boolean} fallback Result for an absent field.
 * @returns {boolean}
 */
export function parseOptionalBoolean(value, fieldName, fallback) {
    if (value === undefined) {
        return fallback;
    }
    if (typeof value === 'boolean') {
        return value;
    }
    throw createHttpError(400, `${fieldName} must be a boolean.`);
}
