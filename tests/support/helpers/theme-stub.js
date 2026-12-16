/**
 * The settings patch of a bootApp() `settings` list that gives the account the palette of one bundled theme, as if the
 * user had picked it. It reads the palette from the `themes` of the settings answer. The settings save stays the caller's
 * business.
 * @param {string} themeName The `name` of a file in `default/content/themes`.
 * @param {{ tint?: string }} [options] `tint` replaces the chat tint of the palette.
 * @returns {(settings: Record<string, any>, answer: Record<string, any>) => void}
 */
export function themeSettings(themeName, { tint } = {}) {
    return (settings, answer) => {
        const palette = { ...answer.themes.find(entry => entry.name === themeName) };
        delete palette.name;
        if (tint) {
            palette.chat_tint_color = tint;
        }
        settings.power_user = { ...settings.power_user, ...palette, theme: themeName, world_import_dialog: false };
        settings.extension_settings = settings.extension_settings || {};
    };
}
