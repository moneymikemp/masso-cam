// A job as straight steps in typed arrays. A detailed 3D carving has over a
// million of them: as objects they take seconds to make and to hand to the
// background worker, like this a few hundredths of one.

export class Steps {
  constructor(raw) {
    if (raw) { Object.assign(this, raw); return; }
    this.n = 0;
    this.p = new Float64Array(6 * 1024);  // from x y z, to x y z
    this.cum = new Float64Array(1024);    // distance travelled at the end of each step
    this.pass = new Uint16Array(1024);
    this.rapid = new Uint8Array(1024);
  }

  get length() { return this.n; }
  get total() { return this.n ? this.cum[this.n - 1] : 0; }
  before(i) { return i > 0 ? this.cum[i - 1] : 0; }

  push(fx, fy, fz, tx, ty, tz, pass = 0, rapid = false, least = 1e-6) {
    const d = Math.hypot(tx - fx, ty - fy, tz - fz);
    if (d < least) return;
    if (this.n === this.cum.length) {
      const bigger = (a, k = 1) => { const b = new a.constructor(this.n * 2 * k); b.set(a); return b; };
      this.p = bigger(this.p, 6); this.cum = bigger(this.cum); this.pass = bigger(this.pass); this.rapid = bigger(this.rapid);
    }
    const i = this.n++, k = i * 6, p = this.p;
    p[k] = fx; p[k + 1] = fy; p[k + 2] = fz; p[k + 3] = tx; p[k + 4] = ty; p[k + 5] = tz;
    this.cum[i] = this.before(i) + d;
    this.pass[i] = pass; this.rapid[i] = rapid ? 1 : 0;
  }

  /** Puts the ends of step i into a and b. */
  ends(i, a, b) { const k = i * 6, p = this.p; a.x = p[k]; a.y = p[k + 1]; a.z = p[k + 2]; b.x = p[k + 3]; b.y = p[k + 4]; b.z = p[k + 5]; }

  /** The step that is under way at a distance along the job. */
  find(dist) {
    let lo = 0, hi = this.n - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.cum[mid] < dist) lo = mid + 1; else hi = mid; }
    return lo;
  }

  /** Where the bit is at a distance along the job, or null. */
  place(dist) {
    if (!this.n) return null;
    const i = this.find(dist), a = {}, b = {}, len = this.cum[i] - this.before(i);
    this.ends(i, a, b);
    const t = len > 0 ? Math.max(0, Math.min(1, (dist - this.before(i)) / len)) : 0;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
  }

  /** A copy to post to a worker, without the spare room. */
  raw() { const n = this.n; return { n, p: this.p.slice(0, n * 6), cum: this.cum.slice(0, n), pass: this.pass.slice(0, n), rapid: this.rapid.slice(0, n) }; }
}

/** Steps of previewPasses(). ends = distance at the end of each pass, last = number of steps up to there. */
export function stepsOf(passes) {
  const steps = new Steps(), ends = [], last = [];
  passes.forEach((p, pass) => {
    for (let i = 1; i < p.moves.length; i++) { const a = p.moves[i - 1], b = p.moves[i]; steps.push(a.x, a.y, a.z, b.x, b.y, b.z, pass, b.rapid); }
    ends.push(steps.total); last.push(steps.n);
  });
  return { steps, ends, last };
}

// ── Toolpaths ────────────────────────────────────────────────────────────────

const TYPES = ['rapid', 'feed'];

function packMoves(moves) {
  const n = moves.length, v = new Float64Array(n * 4), t = new Uint8Array(n), odd = [];
  for (let i = 0; i < n; i++) {
    const m = moves[i], k = TYPES.indexOf(m.type);
    let keys = 0;
    for (const key in m) if (key !== 'type' && key !== 'x' && key !== 'y' && key !== 'z' && key !== 'f') keys++;
    if (k < 0 || keys) { t[i] = 9; odd.push([i, m]); continue; }
    t[i] = k;
    v[i * 4] = m.x ?? NaN; v[i * 4 + 1] = m.y ?? NaN; v[i * 4 + 2] = m.z ?? NaN; v[i * 4 + 3] = m.f ?? NaN;
  }
  return { n, v, t, odd };
}
function unpackMoves({ n, v, t, odd }) {
  const out = new Array(n);
  for (let i = 0, k = 0; i < n; i++, k += 4) {
    if (t[i] === 9) continue;
    const x = v[k], y = v[k + 1], z = v[k + 2], f = v[k + 3];
    let m;
    if (x === x && y === y && z === z) m = f === f ? { type: TYPES[t[i]], x, y, z, f } : { type: TYPES[t[i]], x, y, z }; // eslint-disable-line no-self-compare
    else { m = { type: TYPES[t[i]] }; if (!Number.isNaN(x)) m.x = x; if (!Number.isNaN(y)) m.y = y; if (!Number.isNaN(z)) m.z = z; if (!Number.isNaN(f)) m.f = f; }
    out[i] = m;
  }
  for (const [i, m] of odd) out[i] = m;
  return out;
}

/** A toolpath as typed arrays, and back. */
export function packToolpath(tp) {
  if (!tp) return tp;
  const subs = tp.subToolpaths?.length ? tp.subToolpaths : null;
  // The whole list is usually just the passes one after another.
  const joined = !!subs && subs.reduce((n, s) => n + s.moves.length, 0) === tp.moves.length && subs[0].moves[0] === tp.moves[0];
  return { ...tp, moves: joined ? 'joined' : packMoves(tp.moves || []), subToolpaths: subs ? subs.map(s => ({ ...s, moves: packMoves(s.moves) })) : tp.subToolpaths };
}
export function unpackToolpath(tp) {
  if (!tp) return tp;
  const subs = tp.subToolpaths?.map(s => ({ ...s, moves: unpackMoves(s.moves) }));
  return { ...tp, moves: tp.moves === 'joined' ? subs.flatMap(s => s.moves) : unpackMoves(tp.moves), ...(subs ? { subToolpaths: subs } : {}) };
}
/** The memory a packed toolpath sits in, to hand over instead of copying. */
export const buffersOf = tp => (tp ? [tp.moves, ...(tp.subToolpaths || []).map(s => s.moves)].filter(m => m?.v).flatMap(m => [m.v.buffer, m.t.buffer]) : []);
