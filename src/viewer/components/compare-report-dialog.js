/**
 * Dialog "Save report" of AFP compare (specs/003-afp-compare, FR-050–FR-053): format, structure and
 * page pictures; says what is not compared yet. The file is built and saved on this device.
 */

import { t, currentLanguage } from '../i18n/i18n.js';
import { formDialog, shownError } from './edit-dialog.js';
import { saveBlob, tableFileName } from '../download.js';
import { pairImages } from '../compare/report-images.js';
import { reportModel, reportHtml, reportMarkdown, describedPairs, MAX_IMAGE_PAGES } from '../../lib/compare/report.js';
import { VERSION } from '../../version.js';

/** Length of all pictures of a report at most, in characters (about 45 MB of PNG). */
const MAX_IMAGE_LENGTH = 6e7;

/**
 * Opens the dialog and saves the report.
 * @param {object} o The comparison on the screen.
 * @param {import('../worker-client.js').WorkerClient} o.client Parser worker client.
 * @param {import('../render/canvas-renderer.js').CanvasRenderer} o.renderer Renderer.
 * @param {import('../compare/compare-run.js').CompareRun} o.run Page comparison.
 * @param {import('../compare/structure-run.js').StructureRun} o.structureRun Structure comparison.
 * @param {{left: object, right: object}} o.files Files (listDocuments).
 * @param {() => string|null} o.template Hands the present areas and tolerance to the page comparison and returns the
 *   name of their template.
 * @returns {Promise<boolean>} True when saved.
 */
export async function openReportDialog({ client, renderer, run, structureRun, files, template }) {
  const missing = document.createElement('p');
  missing.className = 'compare-report-note raw-note';
  const status = document.createElement('p');
  status.className = 'compare-report-note';
  status.setAttribute('role', 'status');
  const body = document.createElement('div');
  body.append(missing, status);
  const showMissing = () => {
    const { total, done } = run.counts();
    const text = done < total ? t('compare.report.incompleteAsk', { missing: total - done, count: total }) : '';
    if (missing.textContent !== text) missing.textContent = text;
  };
  showMissing();
  run.addEventListener('change', showMissing);

  const submit = async (values) => {
    const closed = () => !body.isConnected;
    // Until the pages are paired with the present settings, the results are of no use. Another
    // window can change the areas or the template meanwhile: then once more. From the last look at
    // them to the numbers taken for the report nothing can come between.
    const stopped = () => shownError(t('compare.report.stopped'));
    const sameFiles = () => run.left?.id === files.left.id && run.right?.id === files.right.id;
    let name = template();
    if (!sameFiles()) throw stopped();
    for (let compared = null; !run.matched || (values.structure && compared !== run.pairs); name = template()) {
      if (!sameFiles()) throw stopped();
      if (!run.matched) {
        await run.whenMatched(() => {
          status.textContent = t('compare.matching', { done: run.pagesRead, count: files.left.pageCount + files.right.pageCount });
        }, closed);
        if (closed()) return;
        if (!run.matched && !run.running) throw stopped();
        continue;
      }
      const { pairs } = run;
      await structureRun.finish(pairs, () => {
        status.textContent = t('compare.structure.running', { done: structureRun.done, count: structureRun.steps?.length ?? 0 });
      }, closed);
      if (closed()) return;
      if (structureRun.finished) compared = pairs;
      else if (run.matched && pairs === run.pairs) throw stopped();
    }
    // The files can have been closed or exchanged meanwhile.
    if (!sameFiles()) throw stopped();
    // The page comparison may go on: the report shows it as it is now.
    const comparison = {
      files, template: name, tolerance: run.tolerance, areas: run.areas,
      pairs: run.pairs, unaligned: run.unaligned, unread: run.unread, results: [...run.results], counts: run.counts(),
      structure: values.structure ? { sections: structureRun.sections, failed: structureRun.failed } : null,
    };
    const isHtml = values.format === 'html';
    if (isHtml && values.images) comparison.images = await images(comparison, closed);
    if (closed()) return;
    const language = currentLanguage();
    const blocks = reportModel(comparison, { t, language, version: VERSION, created: new Date() });
    const file = isHtml ? new Blob(reportHtml(blocks, language), { type: 'text/html;charset=utf-8' }) : new Blob([reportMarkdown(blocks)], { type: 'text/markdown;charset=utf-8' });
    saveBlob(file, tableFileName(files.left.name, '_compare', isHtml ? 'html' : 'md'));
  };

  /**
   * Draws the pictures of the first differing pages.
   * @param {object} c Comparison.
   * @param {() => boolean} closed Whether the dialog was closed.
   * @returns {Promise<Map<number, object[]>>} Pictures by position of the pair.
   */
  const images = async (c, closed) => {
    const out = new Map();
    const wanted = describedPairs(c).listed.filter((i) => c.results[i].state !== 'failed').slice(0, MAX_IMAGE_PAGES);
    let length = 0;
    for (const [n, i] of wanted.entries()) {
      if (closed() || length > MAX_IMAGE_LENGTH) break;
      status.textContent = t('compare.report.drawing', { done: n, count: wanted.length });
      try {
        const pictures = await pairImages({
          renderer, pair: c.pairs[i], result: c.results[i], areas: run.areasOf(c.pairs[i], c.areas),
          model: async (side, page) => (await client.request({ method: 'getComparePage', args: [files[side].id, page], priority: 'high' })).model,
        });
        out.set(i, pictures);
        length += pictures.reduce((sum, p) => sum + p.src.length, 0);
      } catch {
        // Without its picture the page is still described; the report says how many pictures it has.
      }
    }
    return out;
  };

  try {
    return await formDialog({
      title: t('compare.report.save'), intro: t('compare.report.intro'), body, okLabel: t('compare.report.ok'), submit,
      fields: [
        { key: 'format', type: 'radio', label: t('compare.report.format'), value: 'html', options: [{ value: 'html', label: t('compare.report.html') }, { value: 'markdown', label: t('compare.report.markdown') }] },
        { key: 'structure', type: 'checkbox', label: t('compare.report.structure'), value: true },
        { key: 'images', type: 'checkbox', label: t('compare.report.withImages', { max: MAX_IMAGE_PAGES }), value: false },
      ],
    });
  } finally {
    run.removeEventListener('change', showMissing);
  }
}
