/**
 * What's New: the notes of the running major version, shown once on the start page after an
 * update to a new major version (not after minor or bug-fix releases). The first notes come with
 * version 2.0.0, so nothing is shown before. The release notes in the settings menu list all
 * versions, also the main features of version 1. Which major version a viewer
 * has seen is kept in the preferences on this device (prefs.js `whatsNewSeen`).
 *
 * Each major version with notes lists its items; an item's title and sentence are the locale
 * keys `whatsNew.<major>.<item>` and `whatsNew.<major>.<item>.text`.
 */

/** Notes by major version, e.g. { 2: ['…', '…'] }, for the card. Version 1 shows no card. */
export const RELEASE_NOTES = {
  2: ['tleEditor', 'installApp', 'columnWidths', 'mmGrid', 'thumbZoom', 'structureSearch'],
  3: ['textSelection', 'settingsMenu', 'openCopy', 'nopEditing', 'removePages', 'contentEditing', 'textEditing'],
  4: ['compareFiles', 'compareAccuracy', 'compareAreas', 'compareStructure', 'compareReport', 'pdfExport', 'manual'],
};

/** The main features of version 1, only listed in the release notes. */
const VERSION_1 = ['openFiles', 'printView', 'textSearch', 'inspect', 'structure', 'indexTables', 'resources', 'colorPicker'];

/**
 * The notes of every major version, newest first.
 * @returns {{version: string, major: string, items: string[]}[]} Notes (version as "2.0").
 */
export function releaseHistory() {
  return Object.entries({ 1: VERSION_1, ...RELEASE_NOTES })
    .sort(([a], [b]) => b - a)
    .map(([major, items]) => ({ version: `${major}.0`, major, items }));
}

/**
 * The major part of a version.
 * @param {string} version E.g. "2.1.3".
 * @returns {string} E.g. "2".
 */
export function majorOf(version) {
  return String(version).split('.')[0];
}

/**
 * The notes to show: those of the running major version, unless that major version was seen
 * already (minor and bug-fix releases of a seen major version show nothing). A stored value
 * from an older form ("1.0") counts by its major part.
 * @param {string} version Running version, e.g. "2.0.0".
 * @param {string|null} seen Major version whose notes the viewer closed, or null.
 * @param {Record<string, string[]>} [notes] Notes by major version (RELEASE_NOTES).
 * @returns {{version: string, items: string[]}|null} Notes (version as "2.0" for the title), or null.
 */
export function pendingNotes(version, seen, notes = RELEASE_NOTES) {
  const major = majorOf(version);
  const items = notes[major];
  if (!items?.length || (seen !== null && majorOf(seen) === major)) return null;
  return { version: `${major}.0`, major, items };
}
