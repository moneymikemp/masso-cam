// Working on whole outlines: offset, weld, subtract, intersect. A shape drawn
// as loose lines and arcs counts as one outline when its ends meet, the same as
// a joined one.

import { v4 as uuid } from 'uuid';
import { closedOutlines } from '../cam/toolpath';
import { stripClose, offsetPolyline, roundedOffsetPolyline, isClockwise, pointInPolygon, unionPolygons } from '../cam/offset';
import { offsetEntity } from '../cam/offsetEngine';
import { join, offsetClosed, offsetOpen, withArcs } from './edit';

const isClosed = e => e.type === 'circle' || e.type === 'ellipse' || (e.type === 'polyline' && !!e.closed);

/** Closed outlines in the shapes, in the order given, and how many open runs were left over. */
export function outlinesOf(shapes) {
  const loose = shapes.filter(e => !isClosed(e)), joined = loose.length ? closedOutlines(loose) : { loops: [], openPaths: [] };
  const list = [];
  let placed = false;
  for (const e of shapes) {
    if (isClosed(e)) list.push(...closedOutlines([e]).loops.map(pts => ({ pts, layer: e.layer || '0', from: e })));
    else if (!placed) { placed = true; list.push(...joined.loops.map(pts => ({ pts, layer: e.layer || '0' }))); }
  }
  return { list: list.map(o => ({ ...o, pts: stripClose([...o.pts]) })).filter(o => o.pts.length >= 3), open: joined.openPaths.length };
}

/** Fully inside another one: a hole, or a letter's middle. */
export const isInside = (o, all) => {
  const step = Math.max(1, Math.floor(o.pts.length / 24)), some = o.pts.filter((_, i) => i % step === 0);
  return all.some(q => q !== o && some.every(p => pointInPolygon(p, q.pts)));
};

export const ccw = pts => (isClockwise(pts) ? [...pts].reverse() : pts);
export const shapeOf = (pts, layer = '0') => ({ id: uuid(), type: 'polyline', layer, vertices: withArcs(stripClose([...pts])), closed: true });

/** One outline grown (d > 0) or shrunk, as new shapes. round = round the outside corners. */
export function growOutline(o, d, round) {
  if (o.from?.type === 'circle') { const c = offsetEntity(o.from, d); return c ? [{ ...c, id: uuid() }] : []; }
  const rings = (round ? roundedOffsetPolyline : offsetPolyline)(ccw(o.pts), -d, true).filter(r => r?.length >= 4);
  const clean = rings.length === 1 && o.from?.type === 'polyline' && offsetClosed(o.from, d, round, stripClose([...rings[0]]));
  return clean ? [{ ...clean, layer: o.layer }] : rings.map(r => shapeOf(r, o.layer));
}

/**
 * Offset: outlines out (+) or in (−), open lines to one side (− = the other).
 * round: round the corners. merge: only the outside of what is picked, as one.
 */
export function offsetShapes(shapes, d, { round = false, merge = false } = {}) {
  // Loose lines and arcs that make an outline are offset as that outline.
  const j = join(shapes.filter(e => !isClosed(e)), 0.02);
  if (j.add.length && j.add.every(isClosed)) shapes = [...shapes.filter(e => !j.remove.includes(e.id)), ...j.add];
  const { list, open } = outlinesOf(shapes);
  if (merge) {
    const grown = list.filter(o => !isInside(o, list)).flatMap(o => growOutline(o, d, round));
    return grown.length > 1 ? unionPolygons(outlinesOf(grown).list.map(o => ccw(o.pts))).map(pts => shapeOf(pts, grown[0].layer)) : grown;
  }
  const made = list.flatMap(o => growOutline(o, d, round));
  if (!open) return made;
  // Lines that don't close: each one moved over by itself.
  const loose = shapes.filter(e => !isClosed(e) && !list.some(o => !o.from && touchesOutline(e, o)));
  return [...made, ...loose.map(e => offsetOpen(e, d)).filter(Boolean)];
}
const touchesOutline = (e, o) => {
  const p = e.start || e.vertices?.[0] || { x: e.center.x + e.radius * Math.cos(e.startAngle), y: e.center.y + e.radius * Math.sin(e.startAngle) };
  return o.pts.some(q => Math.hypot(p.x - q.x, p.y - q.y) < 0.02);
};
