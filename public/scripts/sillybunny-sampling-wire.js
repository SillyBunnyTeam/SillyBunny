export function samplingWireSubtitle(view, restrictionText = '', labels = {}) {
    if (view.reason === 'capability-forbidden') return restrictionText;
    if (view.storedState === 'omit') return labels.omitted ?? 'Omitted';
    if (view.storedState === 'include') return labels.sent ?? 'Sent';
    return '';
}
