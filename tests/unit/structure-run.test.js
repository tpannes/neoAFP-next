/** The steps of the structure comparison (src/viewer/compare/structure-run.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StructureRun } from '../../src/viewer/compare/structure-run.js';

const none = { left: 0, right: 0 };
const found = (n) => ({ differences: Array.from({ length: n }, (_, i) => ({ kind: 'nop', i })), more: 0 });

test('steps follow the page pairs; places without differences are left out', async () => {
  const asked = [];
  const run = new StructureRun(async (method, args) => {
    asked.push(args[2]);
    if (args[2].resources) return { ...found(1), page: null };
    return { ...found(args[2].to.left === 3 ? 2 : 0), page: args[2].to.left ? found(args[2].to.left === 1 ? 1 : 0) : null };
  });
  run.setFiles('a', 'b');
  await run.start();
  assert.equal(asked.length, 0, 'nothing before the pages are paired');
  run.setPairs([{ left: 1, right: 1 }, { left: 2, right: 0 }, { left: 3, right: 2 }]);
  await run.start();
  assert.deepEqual(asked, [{ resources: true }, { from: none, to: { left: 1, right: 1 } }, { from: { left: 1, right: 1 }, to: { left: 3, right: 2 } }, { from: { left: 3, right: 2 }, to: none }]);
  assert.deepEqual(run.sections.map((s) => [s.place, s.pair?.left, s.differences.length]), [['resources', undefined, 1], ['page', 1, 1], ['before', 3, 2]]);
  assert.equal(run.finished, true);
  // The same pairs from a new list: nothing is compared again; other pairs: everything is.
  run.setPairs([{ left: 1, right: 1 }, { left: 3, right: 2 }]);
  assert.equal(run.finished, true);
  run.setPairs([{ left: 1, right: 2 }]);
  assert.deepEqual([run.finished, run.sections.length, run.steps.length], [false, 0, 3]);
});

test('pausing stops between two steps and start goes on; a failed step is counted', async () => {
  let calls = 0;
  const run = new StructureRun(async () => {
    calls++;
    if (calls === 1) run.pause();
    if (calls === 3) throw new Error('broken');
    return { ...found(0), page: null };
  });
  run.setFiles('a', 'b');
  run.setPairs([{ left: 1, right: 1 }]);
  await run.start();
  assert.deepEqual([calls, run.done], [1, 0], 'the step at work is thrown away');
  await run.start();
  assert.deepEqual([calls, run.done, run.failed, run.finished], [4, 3, 1, true]);
});

test('at most 20,000 differences are kept, the others counted', async () => {
  const run = new StructureRun(async (_, [, , step]) => ({ ...found(step.resources ? 0 : 15000), page: null }));
  run.setFiles('a', 'b');
  run.setPairs([{ left: 1, right: 1 }]);
  await run.start();
  assert.deepEqual(run.sections.map((s) => [s.differences.length, s.more]), [[15000, 0], [5000, 10000]]);
});

test('comparing to the end for a report ends when stopped or cancelled (test report on beta.5, F-07)', async () => {
  const start = (onCall = () => {}) => {
    let calls = 0;
    const run = new StructureRun(async () => {
      onCall(++calls);
      return { ...found(0), page: null };
    });
    run.setFiles('a', 'b');
    return run;
  };
  const pairs = [{ left: 1, right: 1 }, { left: 2, right: 2 }];
  const whole = start();
  let steps = 0;
  await whole.finish(pairs, () => { steps++; }, () => false);
  assert.deepEqual([whole.finished, steps], [true, 3]);

  const stopped = start((n) => { if (n === 2) stopped.pause(); });
  await stopped.finish(pairs, () => {}, () => false);
  assert.deepEqual([stopped.finished, stopped.running], [false, false]);

  let closed = false;
  const cancelled = start((n) => { closed = n === 2; });
  await cancelled.finish(pairs, () => {}, () => closed);
  assert.deepEqual([cancelled.finished, cancelled.running, cancelled.done], [false, false, 2]);

  const before = start();
  before.setPairs(pairs);
  const work = before.start();
  await before.finish(pairs, () => {}, () => true);
  assert.equal(before.running, true, 'work that ran before goes on');
  await work;
  assert.equal(before.finished, true);
});

test('open objects are handed from step to step, also past a failed one (reports on beta.7, GPT 01)', async () => {
  const asked = [];
  const run = new StructureRun(async (_, [, , step]) => {
    asked.push(step.open);
    if (asked.length === 3) throw new Error('broken');
    return { ...found(0), page: null, open: step.resources || !step.to.left ? undefined : [{ left: step.to.left, right: 7 }] };
  });
  run.setFiles('a', 'b');
  run.setPairs([{ left: 1, right: 1 }, { left: 2, right: 2 }]);
  await run.start();
  assert.deepEqual(asked, [undefined, undefined, [{ left: 1, right: 7 }], [{ left: 1, right: 7 }]]);
});

test('without files nothing is asked and nobody waits (second reports on beta.7, Gemini N-01)', async () => {
  let asked = 0;
  const run = new StructureRun(async () => { asked++; });
  await run.finish([], () => {}, () => false);
  assert.deepEqual([asked, run.finished], [0, false]);
});
