/**
 * The dialog that changes the text of a NOP (FR-020), shared by the NOP browser and the structure
 * view: it reads the NOP's text as it is, control characters written as escapes, and keeps the
 * bytes the user does not touch.
 */

import { t } from './i18n/i18n.js';
import { formDialog } from './components/edit-dialog.js';
import { escapeControls, unescapeControls, hasControls } from './control-escapes.js';

/**
 * Opens the dialog.
 * @param {import('./worker-client.js').WorkerClient} client Worker client.
 * @param {string} fileId File id.
 * @param {number|string} id NOP (field row, or key of an added NOP).
 * @param {(text: string) => Promise<void>} save Stores the new text (setNopText; may throw, the
 *   dialog then shows the message and stays open).
 * @returns {Promise<boolean>} True when saved.
 * @throws {Error} The worker's error when the text cannot be read.
 */
export async function nopTextDialog(client, fileId, id, save) {
  const current = await client.call('getNopText', fileId, id);
  const controls = hasControls(current.text);
  const intro = [
    t('nopEdit.oneIntro', { codePage: current.codePage }),
    !current.exact ? t('nopEdit.placeholderNote') : controls ? t('nopEdit.escapeNote') : '',
  ].filter(Boolean).join(' ');
  return formDialog({
    title: t('nopEdit.setTextTitle'),
    intro,
    fields: [{ key: 'text', label: t('nopEdit.text'), type: 'text', value: current.exact ? escapeControls(current.text) : '' }],
    submit: async (v) => {
      const text = unescapeControls(v.text);
      if (current.exact && text === current.text) return;
      await save(text);
    },
  });
}
