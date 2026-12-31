/**
 * Dialog "Export as PDF" (specs/004-pdf-export): all pages, the current page or a page range, on
 * request as PDF/A-2b. The PDF is
 * built and saved on this device; Cancel ends a running export.
 */

import { t } from '../i18n/i18n.js';
import { formDialog, shownError } from './edit-dialog.js';
import { saveBlob } from '../download.js';
import { parseRanges, rangeText } from '../ranges.js';
import { pdfSource } from '../export/pdf-source.js';
import { exportPdf } from '../../lib/export/pdf/pdf-export.js';

/** Bytes that are collected before they go into a Blob, which the browser can keep outside of the memory. */
const PART_BYTES = 8e6;

/**
 * Names the PDF file after the AFP file, with the pages if they are not all.
 * @param {string} name Name of the AFP file.
 * @param {number[]} pages Page numbers.
 * @param {number} pageCount Pages of the file.
 * @returns {string} E.g. "statement-p1-3_7.pdf".
 */
export function pdfFileName(name, pages, pageCount) {
  const base = (name || 'file').split('/').pop().replace(/\.afp$/i, '');
  if (pages.length === pageCount) return `${base}.pdf`;
  const range = rangeText(pages).replaceAll('–', '-').replaceAll(', ', '_');
  return `${base}-p${range.length <= 40 ? range : `${pages[0]}-${pages.at(-1)}_${pages.length}`}.pdf`;
}

/**
 * Says what came out, also what is not as in the original.
 * @param {import('../../lib/export/pdf/pdf-export.js').PdfReport} report Report.
 * @returns {string} Sentences.
 */
function summary(report) {
  const out = [t('export.pdf.saved', { count: report.pages })];
  if (report.substituted.length) out.push(t('export.pdf.substituted', { names: report.substituted.join(', ') }));
  if (report.restricted.length) out.push(t('export.pdf.restricted', { names: report.restricted.join(', ') }));
  if (report.placeholders) out.push(t('export.pdf.placeholders', { count: report.placeholders }));
  for (const kind of ['drawn', 'failed']) {
    const pages = [...new Set(report[kind].map((f) => f.page))].sort((a, b) => a - b);
    if (pages.length) out.push(t(`export.pdf.${kind}`, { count: report[kind].length, pages: rangeText(pages) }));
  }
  return out.join(' ');
}

/**
 * Opens the dialog and saves the PDF.
 * @param {object} o What is shown.
 * @param {import('../worker-client.js').WorkerClient} o.client Parser worker client.
 * @param {string} o.documentId File.
 * @param {string} o.name File name.
 * @param {number} o.page Current page.
 * @param {number} o.pageCount Number of pages.
 * @param {boolean} o.hideTestPrint Whether the viewer hides the test print; then the PDF leaves it out.
 * @returns {Promise<string|null>} What to tell the user, or null when cancelled.
 */
export async function openPdfDialog({ client, documentId, name, page, pageCount, hideTestPrint }) {
  const status = document.createElement('p');
  status.className = 'compare-report-note';
  status.setAttribute('role', 'status');
  const body = document.createElement('div');
  body.append(status);
  let result = null;

  const submit = async (values) => {
    const pages = values.pages === 'all' ? Array.from({ length: pageCount }, (_, i) => i + 1)
      : values.pages === 'current' ? [page] : parseRanges(values.range, pageCount);
    if (!pages) throw shownError(t('export.pdf.badRange', { max: pageCount }));
    const show = (done) => { status.textContent = t('export.pdf.progress', { done, count: pages.length }); };
    show(0);
    const blobs = [];
    let parts = [];
    let size = 0;
    const fold = () => { blobs.push(new Blob(parts)); parts = []; size = 0; };
    try {
      const report = await exportPdf({
        pages, hideTestPrint, archive: values.archive, source: pdfSource(client), progress: show, cancelled: () => !body.isConnected,
        model: (n) => client.call('getRenderModel', documentId, n),
        sink: (bytes) => { parts.push(bytes); size += bytes.length; if (size > PART_BYTES) fold(); },
      });
      if (!report || !body.isConnected) return;
      fold();
      saveBlob(new Blob(blobs, { type: 'application/pdf' }), pdfFileName(name, pages, pageCount));
      result = summary(report);
    } finally {
      status.textContent = '';
    }
  };

  const closed = formDialog({
    title: t('export.pdf.title'), intro: t('export.pdf.intro'), body, okLabel: t('export.pdf.ok'), submit,
    fields: [
      { key: 'pages', type: 'radio', label: t('export.pdf.pages'), value: 'all', options: [
        { value: 'all', label: t('export.pdf.all', { count: pageCount }) },
        { value: 'current', label: t('export.pdf.current', { page }) },
        { value: 'range', label: t('export.pdf.range') },
      ] },
      { key: 'range', type: 'text', label: t('export.pdf.rangeHint'), value: '' },
      { key: 'archive', type: 'checkbox', label: t('export.pdf.archive'), value: false },
    ],
  });
  // Typing a range chooses it.
  const form = body.closest('form');
  form.querySelector('input[type=text]').addEventListener('input', () => { form.querySelector('input[value=range]').checked = true; });
  await closed;
  return result;
}
