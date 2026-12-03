/**
 * Lists the choices for a model input whose suggestions live in a separate `<select>`.
 * The input stays the control that a model is written to, so exact, custom and bracket-tagged IDs are kept as typed.
 * The current value comes first, and a select option with the same value is not listed twice.
 * @param {HTMLInputElement} input The control that holds the model ID.
 * @param {HTMLSelectElement | null} select The control that lists the known models, or null when it is missing.
 * @returns {HTMLOptionElement[]} Current value followed by the options of the select.
 */
export function getInputOptionsFromSelect(input, select) {
    const valueOption = new Option(input.value, input.value);
    if (!(select instanceof HTMLSelectElement)) {
        return [valueOption];
    }

    return [valueOption, ...Array.from(select.options).filter(option => option.value !== input.value)];
}
