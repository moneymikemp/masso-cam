// Turns runs of short straight cuts that lie on a circle back into arcs
// (G2/G3), just before a plasma program is written. Tables run one arc far
// smoother than a string of chords, and the part comes out round.
//
// Only feed moves with the same feed are joined; anything else (torch, THC
// switches, rapids) ends a run. Every point, and the middle of every chord,
// stays within `tol` mm of the arc. No arc is longer than about half a turn, which
// some controllers have trouble with.

const TURN = Math.PI * 2;

function circle(a, b, c) {
  const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y, d = 2 * (bx * cy - by * cx);
  if (Math.abs(d) < 1e-9) return null;
  const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ux = (cy * b2 - by * c2) / d, uy = (bx * c2 - cx * b2) / d;
  return { x: a.x + ux, y: a.y + uy, r: Math.hypot(ux, uy) };
}

// The arc through pts[i..j], or null if they are not on one.
function arcThrough(pts, i, j, tol) {
  // Ends nearly meeting (a whole circle) say little about where its center is.
  const n = j - i, near = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y) < Math.hypot(pts[i + (n >> 1)].x - pts[i].x, pts[i + (n >> 1)].y - pts[i].y);
  const c = near ? circle(pts[i], pts[i + Math.round(n / 3)], pts[i + Math.round(2 * n / 3)]) : circle(pts[i], pts[i + (n >> 1)], pts[j]);
  if (!c || c.r < 0.3 || c.r > 20000) return null;
  let sweep = 0, dir = 0;
  for (let k = i; k < j; k++) {
    const p = pts[k], q = pts[k + 1];
    if (Math.abs(Math.hypot(q.x - c.x, q.y - c.y) - c.r) > tol) return null;
    if (Math.abs(Math.hypot((p.x + q.x) / 2 - c.x, (p.y + q.y) / 2 - c.y) - c.r) > tol * 1.5) return null;
    let t = Math.atan2(q.y - c.y, q.x - c.x) - Math.atan2(p.y - c.y, p.x - c.x);
    if (t > Math.PI) t -= TURN; else if (t < -Math.PI) t += TURN;
    if (!dir) dir = Math.sign(t);
    if (Math.sign(t) !== dir || Math.abs(t) > 0.8) return null;
    sweep += t;
  }
  return { ...c, sweep };
}

export function fitArcs(moves, tol = 0.013) {
  const out = [];
  let at = null, run = [], f0;
  const flush = () => {
    let i = 0;
    while (i < run.length - 1) {
      let best = null, bj = i;
      // Grow while it fits; three chords is the least worth calling an arc.
      for (let j = i + 3; j < run.length; j++) { const a = arcThrough(run, i, j, tol); if (!a) break; best = a; bj = j; }
      if (best && best.r * Math.abs(best.sweep) > 0.5) {
        // Share it into even pieces, each its own exact circle so both ends sit on it.
        const parts = Math.ceil(Math.abs(best.sweep) / (Math.PI * 0.95));
        for (let k = 0, from = i; k < parts; k++) {
          const to = i + Math.round((bj - i) * (k + 1) / parts), p = run[from], q = run[to];
          const c = to - from > 1 && circle(p, run[(from + to) >> 1], q);
          if (c) out.push({ ...q.m, type: best.sweep > 0 ? 'arc_ccw' : 'arc_cw', x: q.x, y: q.y, i: c.x - p.x, j: c.y - p.y });
          else for (let m = from + 1; m <= to; m++) out.push(run[m].m);
          from = to;
        }
        i = bj;
      } else { out.push(run[i + 1].m); i++; }
    }
    run = [];
  };
  for (const m of moves) {
    const line = m.type === 'feed' && (m.x !== undefined || m.y !== undefined) && m.z === undefined && at;
    if (!line || (run.length && m.f !== f0)) flush();
    const to = m.x !== undefined || m.y !== undefined ? { x: m.x ?? at?.x ?? 0, y: m.y ?? at?.y ?? 0 } : at;
    if (line) {
      if (Math.hypot(to.x - at.x, to.y - at.y) < 1e-6) { at = to; continue; }
      if (!run.length) { run.push({ ...at }); f0 = m.f; }
      run.push({ ...to, m });
    } else out.push(m);
    at = to;
  }
  flush();
  return out;
}
