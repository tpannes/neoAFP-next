/**
 * Viewer start-up: loads the interface language, starts the parser worker and connects the
 * application frame (<neoafp-app>) and its screens: the AFP-Viewer, the Resource-Explorer and AFP compare.
 */

import { initI18n } from './i18n/i18n.js';
import { WorkerClient } from './worker-client.js';
import { onLaunchFiles, pickFiles } from './file-open.js';
import { t } from './i18n/i18n.js';
import { confirmDialog } from './components/edit-dialog.js';
import './components/app-shell.js';
import './views/afp-viewer.js';
import './views/resources-view.js';
import './views/compare-view.js';

/**
 * Starts the viewer.
 * @returns {Promise<void>} Resolves when the interface is ready.
 */
async function start() {
  await initI18n();
  const client = new WorkerClient();
  const app = document.querySelector('neoafp-app');
  await app.attach(client);
  const viewer = document.createElement('afp-viewer');
  app.registerScreen('viewer', viewer);
  await viewer.attach(client, app);
  app.showScreen('viewer');
  const resources = document.createElement('resources-view');
  app.registerScreen('resources', resources);
  resources.attach(client, app);
  const compare = document.createElement('compare-view');
  app.registerScreen('compare', compare);
  compare.attach(client, app, () => viewer.doc?.id ?? null, async (fileId, row) => {
    app.showScreen('viewer');
    await viewer.showField(fileId, row);
  });
  app.showScreen('viewer');
  // Files opened by double-click in the installed app (one window per launch). A single
  // resource without an AFP file opens straight in the Resource-Explorer's fullscreen view.
  const openLaunched = async (files) => {
    await app.openFiles(files, 'file');
    if ((await client.call('listDocuments')).length) return;
    const list = await client.call('getResources');
    if (list.length !== 1) return;
    app.showScreen('resources');
    await resources.openResource(list[0].id);
  };
  // Files the browser would not hand over (a policy in virtual desktops, redirected drives):
  // the file picker still works, so it is offered.
  onLaunchFiles(openLaunched, async (names) => {
    app.setStatus(t('launch.blocked', { names: names.join(', ') }));
    if (!(await confirmDialog(t('launch.blocked', { names: names.join(', ') }), t('launch.choose')))) return;
    const files = await pickFiles({ folder: false });
    if (files.length) await openLaunched(files);
  });
}

start().catch((error) => {
  document.body.textContent = `neoAFP could not start: ${error?.message ?? error}`;
});
