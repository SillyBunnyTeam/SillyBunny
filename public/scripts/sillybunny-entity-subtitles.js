import { substituteNameMacros } from './sillybunny-name-macros.js';

export const SUBTITLE_NOTES_PREVIEW_LIMIT = 320;

export function personaSubtitle(descriptor) {
    const title = String(descriptor?.title ?? '');
    return title || String(descriptor?.description ?? '').split(/\r?\n/, 1)[0] || '';
}

/** The Characters list needs separate spans for the upstream version and notes hooks. */
export function characterSubtitleParts(data, user, item = data) {
    const auxText = String(data.auxFieldValue ?? item.auxFieldValue ?? data.characterVersion ?? item.characterVersion ?? '');
    const notes = String(data.creatorNotes ?? item.creatorNotes ?? '');
    const names = { char: String(data.name ?? item.name ?? ''), user: String(user ?? '') };
    return { auxText, notesText: substituteNameMacros(notes, names).slice(0, SUBTITLE_NOTES_PREVIEW_LIMIT) };
}

export function characterSubtitle(data, user) {
    const { auxText, notesText } = characterSubtitleParts(data, user);
    return [auxText, notesText].filter(Boolean).join(' · ');
}

export function groupMemberSubtitle(data, item = data) {
    return String(data?.memberNamesText ?? item?.memberNamesText ?? '').slice(0, SUBTITLE_NOTES_PREVIEW_LIMIT);
}
