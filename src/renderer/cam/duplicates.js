// Doubled geometry, which DXFs are full of. A second copy of an outline makes
// the plasma cut take the outside of a part for a hole and put the kerf on the
// wrong side, so copies are dropped before anything else.

const TOL = 0.05; // mm

const len = pts => { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return s; };
const box = pts => { const b = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of pts) { b[0] = Math.min(b[0], p.x); b[1] = Math.min(b[1], p.y); b[2] = Math.max(b[2], p.x); b[3] = Math.max(b[3], p.y); } return b; };

export function distToPath(p, pts) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], ex = b.x - a.x, ey = b.y - a.y, l2 = ex * ex + ey * ey;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.y - a.y) * ey) / l2)) : 0;
    best = Math.min(best, Math.hypot(a.x + t * ex - p.x, a.y + t * ey - p.y));
  }
  return best;
}

// Points spread along a path: its corners plus the middle of each run.
function samples(pts, most = 40) {
  const all = [];
  for (let i = 0; i < pts.length; i++) { all.push(pts[i]); if (i) all.push({ x: (pts[i].x + pts[i - 1].x) / 2, y: (pts[i].y + pts[i - 1].y) / 2 }); }
  const step = Math.max(1, Math.floor(all.length / most));
  return all.filter((_, i) => i % step === 0 || i === all.length - 1);
}
const liesOn = (pts, path) => samples(pts).every(p => distToPath(p, path) <= TOL);

/**
 * items: [{ pts, closed, ids, ... }] (closed ones repeat their first point).
 * Returns { kept, dropped }: exact copies are removed, however they were drawn
 * (reversed, or started somewhere else), and their ids go to the one kept.
 */
export function dropCopies(items) {
  const kept = [], buckets = new Map();
  let dropped = 0;
  for (const it of items) {
    const b = box(it.pts), l = len(it.pts), cx = Math.round((b[0] + b[2]) / 2), cy = Math.round((b[1] + b[3]) / 2);
    let twin = null;
    for (let i = -1; i <= 1 && !twin; i++) for (let j = -1; j <= 1 && !twin; j++) {
      for (const k of buckets.get(`${cx + i},${cy + j}`) || []) {
        if (k.b.every((v, n) => Math.abs(v - b[n]) <= TOL) && Math.abs(k.l - l) <= TOL * 4 + l * 1e-3 && l > TOL && liesOn(it.pts, k.it.pts) && liesOn(k.it.pts, it.pts)) { twin = k.it; break; }
      }
    }
    if (twin) { twin.ids.push(...it.ids); dropped++; if (!twin.leadAt && it.leadAt) twin.leadAt = it.leadAt; continue; }
    const me = { ...it, ids: [...it.ids] };
    kept.push(me);
    const key = `${cx},${cy}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ it: me, b, l });
  }
  return { kept, dropped };
}

/** Open leftovers that run along a closed outline (a second line over part of it). */
export function dropOverlaps(shapes) {
  const loops = shapes.filter(s => s.closed).map(s => ({ s, b: box(s.profile) }));
  let dropped = 0;
  const kept = shapes.filter(s => {
    if (s.closed || len(s.profile) < TOL) return true;
    const b = box(s.profile);
    const on = loops.find(l => b[0] >= l.b[0] - TOL && b[1] >= l.b[1] - TOL && b[2] <= l.b[2] + TOL && b[3] <= l.b[3] + TOL && liesOn(s.profile, l.s.profile));
    if (on) { on.s.ids.push(...s.ids); dropped++; }
    return !on;
  });
  return { kept, dropped };
}
