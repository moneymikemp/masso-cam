// Picking shapes with a box, as AutoCAD does: a "window" takes only what is
// completely inside it, a "crossing" box takes everything it touches.
import { circleToPoints, arcToPoints, polylineToPoints } from '../dxf/parser';
import { textIdOf } from './textBox';

/** Shapes on layers that are showing. */
export const visibleShapes = (entities, layers) => entities.filter(e => layers[e.layer]?.visible !== false);

function outlineOf(e) {
  switch (e.type) {
    case 'line': return [e.start, e.end];
    case 'circle': { const p = circleToPoints(e.center, e.radius, 72); return [...p, p[0]]; }
    case 'arc': return arcToPoints(e.center, e.radius, e.startAngle, e.endAngle, 36);
    case 'polyline': { const p = polylineToPoints(e.vertices || [], !!e.closed); return e.closed && p.length ? [...p, p[0]] : p; }
    case 'ellipse': {
      const r = e.rotation || 0;
      return Array.from({ length: 73 }, (_, i) => { const t = i * Math.PI / 36, x = e.rx * Math.cos(t), y = e.ry * Math.sin(t); return { x: e.center.x + x * Math.cos(r) - y * Math.sin(r), y: e.center.y + x * Math.sin(r) + y * Math.cos(r) }; });
    }
    default: return [];
  }
}

// Does the segment a-b touch the box? (clip it to each side in turn)
function touches(a, b, box) {
  let t0 = 0, t1 = 1;
  for (const [p, d, lo, hi] of [[a.x, b.x - a.x, box.minX, box.maxX], [a.y, b.y - a.y, box.minY, box.maxY]]) {
    if (Math.abs(d) < 1e-12) { if (p < lo || p > hi) return false; continue; }
    const u = (lo - p) / d, v = (hi - p) / d;
    t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
    if (t0 > t1) return false;
  }
  return true;
}

/** Ids picked by a box { minX, minY, maxX, maxY }. Text goes as one piece. */
export function pickInBox(shapes, box, crossing) {
  const picked = new Set(), texts = new Map();
  for (const e of shapes) {
    const pts = outlineOf(e);
    if (!pts.length) continue;
    const hit = crossing
      ? pts.some((p, i) => (i ? touches(pts[i - 1], p, box) : pts.length === 1 && touches(p, p, box)))
      : pts.every(p => p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY);
    const text = textIdOf(e);
    if (text) { const t = texts.get(text) || texts.set(text, { ids: [], hits: 0 }).get(text); t.ids.push(e.id); if (hit) t.hits++; }
    else if (hit) picked.add(e.id);
  }
  for (const t of texts.values()) if (crossing ? t.hits : t.hits === t.ids.length) t.ids.forEach(id => picked.add(id));
  return [...picked];
}
