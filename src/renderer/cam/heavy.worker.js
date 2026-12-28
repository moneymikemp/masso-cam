/* eslint-disable no-restricted-globals */
import { makeLane, handOver } from './heavy';

const lane = makeLane(), running = new Map();

self.onmessage = async ({ data: { id, type, data, cancel } }) => {
  if (cancel) { const c = running.get(cancel); if (c) c.stopped = true; return; }
  const ctx = { stopped: false, progress: p => self.postMessage({ id, progress: p }, p.depth ? [p.depth.buffer] : []) };
  running.set(id, ctx);
  try {
    const result = await lane(type, data, ctx);
    self.postMessage({ id, result }, handOver(type, result));
  } catch (e) { self.postMessage({ id, error: e.message || String(e) }); }
  running.delete(id);
};
self.postMessage({ ready: true });
