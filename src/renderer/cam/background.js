// Hands slow work to background workers so the window stays usable. Where
// workers aren't allowed, the same work runs in the window, a slice at a time.

import { makeLane } from './heavy';

const lanes = new Map(); // name → { worker | run, waiting, ready }
let seq = 0, allowed = typeof Worker !== 'undefined';

function open(name) {
  let lane = lanes.get(name);
  if (lane) return lane;
  lane = { waiting: new Map(), ready: false };
  lanes.set(name, lane);
  if (allowed) {
    try {
      lane.worker = new Worker(/* webpackEntryOptions: { publicPath: '../../' } */ new URL('./heavy.worker.js', import.meta.url));
      lane.worker.onmessage = ({ data: m }) => {
        if (m.ready) { lane.ready = true; return; }
        const w = lane.waiting.get(m.id);
        if (!w) return;
        if (m.progress) { w.onProgress?.(m.progress); return; }
        lane.waiting.delete(m.id);
        if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
      };
      // It never got going (not allowed here): do its work in the window instead.
      lane.worker.onerror = e => {
        if (lane.ready) { console.error('Background work failed', e.message); return; }
        allowed = false;
        lane.worker = null;
        lane.run = makeLane();
        for (const [id, w] of lane.waiting) runHere(lane, id, w);
      };
      return lane;
    } catch { allowed = false; }
  }
  lane.run = makeLane();
  return lane;
}

async function runHere(lane, id, w) {
  await new Promise(r => setTimeout(r, 30)); // let "Calculating…" show first
  w.ctx = { stopped: false, progress: p => w.onProgress?.(p) };
  try { w.resolve(await lane.run(w.type, w.data, w.ctx)); } catch (e) { w.reject(e); }
  lane.waiting.delete(id);
}

/** Runs a task (see heavy.js) in a lane. Returns { done: promise, cancel }. A cancelled task gives null. */
export function run(name, type, data, { onProgress, transfer = [] } = {}) {
  const lane = open(name), id = ++seq;
  const w = { type, data, onProgress };
  const done = new Promise((resolve, reject) => { w.resolve = resolve; w.reject = reject; });
  lane.waiting.set(id, w);
  if (lane.worker) lane.worker.postMessage({ id, type, data }, lane.ready ? transfer : []); // kept until the worker is known to work
  else runHere(lane, id, w);
  const cancel = () => {
    if (!lane.waiting.has(id)) return;
    w.onProgress = null;
    if (lane.worker) lane.worker.postMessage({ cancel: id }); else if (w.ctx) w.ctx.stopped = true;
  };
  return { done, cancel };
}

/** Drops a lane and whatever it is doing, for work that can't stop itself. */
export function close(name) {
  const lane = lanes.get(name);
  if (!lane) return;
  lanes.delete(name);
  lane.worker?.terminate();
  for (const w of lane.waiting.values()) { w.onProgress = null; w.resolve(null); }
}
