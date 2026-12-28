// The slow work, in pieces that can be stopped and that say how far they are.
// Runs in a background worker (heavy.worker.js), or in the window when there
// is no worker (background.js).

import { createSim, makeCutter } from './cutSim';
import { Steps, packToolpath, unpackToolpath, buffersOf } from './steps';
import { calculateOperation, shortBits } from './calculate';
import { watchRelief } from './relief';

const turn = () => new Promise(r => setTimeout(r, 0));

/** Rough cost of a step, for an even percentage. */
function workOf(job, res, view) {
  const { steps, cutters, topZ } = job, sum = new Float64Array(steps.n + 1), p = steps.p;
  for (let i = 0; i < steps.n; i++) {
    const k = i * 6, c = cutters[steps.pass[i]], deep = topZ - Math.min(p[k + 2], p[k + 5]);
    let w = 0.02;
    if (deep > 0 && (!view || near(p, k, Math.min(c.R, 60), view))) { const r = Math.min(c.reach(deep), 60) + res; w += (steps.cum[i] - steps.before(i) + 2 * r) * 2 * r / (res * res) * 0.01 + 1; }
    sum[i + 1] = sum[i] + w;
  }
  return sum;
}
const near = (p, k, r, v) => Math.max(p[k], p[k + 3]) + r > v.x0 && Math.min(p[k], p[k + 3]) - r < v.x1 && Math.max(p[k + 1], p[k + 4]) + r > v.y0 && Math.min(p[k + 1], p[k + 4]) - r < v.y1;

/** Carves steps [0, to) into sim. want(i) false skips a step. Returns false when stopped. */
async function carve(job, sim, to, { ctx, view, want, onStep, work, slice = 30 }) {
  const { steps, cutters } = job, a = {}, b = {}, p = steps.p;
  let last = performance.now();
  for (let i = 0; i < to; i++) {
    if ((i & 63) === 0 && performance.now() - last > slice) {
      ctx.progress({ pct: Math.min(99, Math.floor(100 * work[i] / work[to])) });
      await turn();
      if (ctx.stopped) return false;
      last = performance.now();
    }
    const c = cutters[steps.pass[i]];
    if (view && !near(p, i * 6, Math.min(c.R, 60), view)) continue;
    if (!want || want(i)) {
      steps.ends(i, a, b);
      const had = sim.hits.length;
      sim.carve(a, b, c, !!steps.rapid[i]);
      // A long move is carved in pieces; report it once, at its worst.
      if (sim.hits.length > had + 1) sim.hits.push(sim.hits.splice(had).reduce((q, h) => (h.deep > q.deep ? h : q)));
    }
    onStep?.(i + 1);
  }
  return true;
}

/**
 * Rapids that run through wood. Only the wood near a rapid that goes below the
 * top of the board matters, and only up to that rapid, so no more than that is
 * carved, on a fine grid.
 */
async function rapidHits(job, ctx) {
  const { steps, cutters, topZ, board } = job, p = steps.p, TILE = 2;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, low = false;
  for (let i = 0, k = 0; i < steps.n; i++, k += 6) {
    const deep = topZ - Math.min(p[k + 2], p[k + 5]);
    if (deep <= 0) continue;
    const r = cutters[steps.pass[i]].reach(deep);
    x0 = Math.min(x0, p[k] - r, p[k + 3] - r); x1 = Math.max(x1, p[k] + r, p[k + 3] + r);
    y0 = Math.min(y0, p[k + 1] - r, p[k + 4] - r); y1 = Math.max(y1, p[k + 1] + r, p[k + 4] + r);
    if (risky(i)) low = true;
  }
  if (!low) return [];
  const w = x1 - x0 + 2, h = y1 - y0 + 2, res = Math.max(0.1, Math.sqrt(w * h / 2.5e6));
  const X0 = x0 - 1, Y0 = y0 - 1, tw = Math.ceil(w / TILE) + 1, th = Math.ceil(h / TILE) + 1, tiles = new Int32Array(tw * th).fill(-1); // the last rapid over each tile that could hit something
  // Straight up out of a cut, or not below the top: nothing it could hit.
  function risky(i) { const k = i * 6; return steps.rapid[i] && Math.min(p[k + 2], p[k + 5]) < topZ && !(p[k] === p[k + 3] && p[k + 1] === p[k + 4] && p[k + 5] >= p[k + 2]); }
  // Tiles under a step. Long slanted ones go piece by piece, so their box doesn't cover the whole board.
  const over = (i, fn) => {
    const k = i * 6, deep = topZ - Math.min(p[k + 2], p[k + 5]);
    if (deep <= 0) return false;
    const r = cutters[steps.pass[i]].reach(deep) + res * 2, dx = p[k + 3] - p[k], dy = p[k + 4] - p[k + 1], n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / Math.max(8, 2 * r)));
    for (let q = 0; q < n; q++) {
      const ax = p[k] + dx * q / n, bx = p[k] + dx * (q + 1) / n, ay = p[k + 1] + dy * q / n, by = p[k + 1] + dy * (q + 1) / n;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - X0) / TILE)), i1 = Math.min(tw - 1, Math.floor((Math.max(ax, bx) + r - X0) / TILE));
      const j0 = Math.max(0, Math.floor((Math.min(ay, by) - r - Y0) / TILE)), j1 = Math.min(th - 1, Math.floor((Math.max(ay, by) + r - Y0) / TILE));
      for (let j = j0; j <= j1; j++) for (let t = i0; t <= i1; t++) if (fn(j * tw + t)) return true;
    }
    return false;
  };
  for (let i = 0; i < steps.n; i++) if (risky(i)) over(i, t => { tiles[t] = i; return false; });
  const sim = createSim({ x0: X0, y0: Y0, res, W: Math.ceil(w / res), H: Math.ceil(h / res) }, topZ, board);
  const done = await carve(job, sim, steps.n, { ctx, want: i => over(i, t => tiles[t] >= i), work: workOf(job, res) });
  return done ? sim.hits : null;
}

/** One lane of work. Remembers the job (and the model) it was given last. */
export function makeLane() {
  let job = null, model = null;
  const tasks = {
    job({ steps, cutters, topZ, board }) { job = { steps: new Steps(steps), cutters: cutters.map(makeCutter), topZ, board }; },

    // The whole board, with a picture of it now and then and a copy at the end of each pass.
    async cut({ grid, last }, ctx) {
      const sim = createSim(grid, job.topZ, job.board), snaps = [];
      let shown = performance.now();
      const ok = await carve(job, sim, job.steps.n, { ctx, work: workOf(job, grid.res), onStep: n => {
        if (last.length > 1 && last.length <= 12 && last.includes(n) && n < job.steps.n) snaps.push({ i: n, at: job.steps.cum[n - 1], data: sim.snapshot() });
        if ((n & 255) === 0 && performance.now() - shown > 500) { shown = performance.now(); ctx.progress({ depth: sim.depth.slice() }); }
      } });
      return ok ? { depth: sim.depth, hit: sim.hit, hits: sim.hits, snaps } : null;
    },

    // A close-up.
    async piece({ view, W, H, count }, ctx) {
      const sim = createSim({ x0: view.x0, y0: view.y0, res: view.res, W, H }, job.topZ, job.board);
      return (await carve(job, sim, count, { ctx, view, work: workOf(job, view.res, view) })) ? { depth: sim.depth, hit: sim.hit } : null;
    },

    rapids(_, ctx) { return rapidHits(job, ctx); },

    model(m) { model = m; },
    calculate({ op, state }, ctx) {
      watchRelief(pct => ctx.progress({ pct }));
      try { return packToolpath(calculateOperation(op, opened(state))); } finally { watchRelief(null); }
    },
    shortBits({ state }) { return shortBits(opened(state)); },
  };
  const opened = s => ({ ...s, stlModel: model, operations: s.operations.map(o => ({ ...o, toolpath: unpackToolpath(o.toolpath) })) });
  return (type, data, ctx) => tasks[type](data, ctx);
}

/** What to hand over with an answer instead of copying it. */
export function handOver(type, r) {
  if (!r) return [];
  if (type === 'calculate') return buffersOf(r);
  return [r.depth, r.hit, ...(r.snaps || []).flatMap(s => [s.data.depth, s.data.hit])].filter(a => a?.buffer).map(a => a.buffer);
}
