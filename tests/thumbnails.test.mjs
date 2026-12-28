import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './app-harness.mjs';

function setup(t) {
  const app = loadApp();
  t.after(() => app.cleanup());
  const queue = app.run('thumbnails');
  const calls = [];
  const file = {id: 'a', pdfDoc: {}, pdfBytes: new Uint8Array([42])};
  const units = [1, 2, 3].map(page => ({page, id: String(page), fileId: file.id}));
  const cards = units.map(({id}, index) => ({
    isConnected: true, dataset: {thumb: id},
    getBoundingClientRect: () => ({top: index * 100, bottom: index * 100 + 80}),
    getContext: () => ({drawImage() { calls.push(id); }})
  }));
  app.context.IntersectionObserver = class {
    constructor(callback) { this.notify = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const root = {getBoundingClientRect: () => ({top: 100, bottom: 190})};
  queue.observe(root, cards, units, [file]);
  return {app, queue, file, units, calls, cards};
}

test('prioritizes visible thumbnails, drops scrolled-away pages and reuses painted copies', async t => {
  const {queue, cards, calls, file, units} = setup(t);
  let finish;
  const started = [];
  queue.rasterize = (_, page) => {
    started.push(page);
    return new Promise(resolve => { finish = resolve; });
  };
  const observer = queue.observer;
  observer.notify(cards.map(target => ({target, isIntersecting: true})), observer);
  assert.deepEqual(started, [2]);
  observer.notify([{target: cards[0], isIntersecting: false}], observer);
  finish({width: 100, height: 80});
  await new Promise(setImmediate);
  assert.deepEqual(started, [2, 3]);
  finish({width: 100, height: 80});
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['2', '3']);
  await queue.paint(cards[1], units[1], file);
  assert.deepEqual(started, [2, 3]);
  assert.equal(cards[1].dataset.painted, '1');
});

test('worker initialization is ignored, export bytes survive and clear cancels old results', async t => {
  const {app, queue, file, calls, units, cards} = setup(t);
  const sources = [];
  let closed = false, terminated = false;
  app.context.OffscreenCanvas = class {};
  app.context.Worker = class {
    postMessage(message, transfer) { sources.push(structuredClone(message, {transfer}).source); }
    terminate() { terminated = true; }
  };
  const first = queue.paint(cards[0], units[0], file);
  queue.worker.onmessage({data: {action: 'ready'}});
  await new Promise(setImmediate);
  assert.deepEqual(calls, []);
  queue.worker.onmessage({data: {bitmap: {width: 100, height: 50, close() { closed = true; }}}});
  await first;
  const second = queue.paint(cards[1], units[1], file);
  assert.equal(file.pdfBytes[0], 42);
  assert.equal(sources[0][0], 42);
  assert.equal(sources[1], null);
  queue.clear();
  await second;
  assert.deepEqual(calls, ['1']);
  assert.ok(closed && terminated);
  assert.equal(queue.cache.size, 0);
});

test('fallback paints locally and limits reusable copies during long scrolls', async t => {
  const {app, queue, file, cards} = setup(t);
  app.context.document.createElement = () => ({getContext: () => ({})});
  file.pdfDoc.getPage = async () => ({
    getViewport: ({scale}) => ({width: 680 * scale, height: 440 * scale}),
    render: () => ({promise: Promise.resolve()})
  });
  for (let page = 1; page <= 36; page++) await queue.paint(cards[0], {id: '1', page}, file);
  assert.equal(cards[0].width, 340);
  assert.equal(cards[0].height, 220);
  assert.equal(queue.cache.size, 24);
});
