// Geometry offset engine
// Uses Clipper (Angus Johnson's polygon clipping library) for all closed-polygon
// offsetting. Clipper correctly handles concave polygons — no spikes at reflex
// corners, and automatically splits shapes that separate under deep inset.

import ClipperLib from 'clipper-lib';

// ── Clipper coordinate helpers ────────────────────────────────────────────────
// Clipper requires integer coordinates. 1 unit = 0.001 mm (micron precision).

const SCALE = 1000;

function toClipper(pts) {
  return pts.map(p => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.y * SCALE) }));
}

function fromClipper(path) {
  return path.map(p => ({ x: p.X / SCALE, y: p.Y / SCALE }));
}

export function stripClose(pts) {
  if (pts.length > 1 &&
      Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y) < 1e-6) {
    return pts.slice(0, -1);
  }
  return pts;
}

// Clip a polygon to a boundary region using Clipper boolean intersection.
// Returns the portion of ringPts that lies inside boundaryPts.
// Both inputs may have or omit a closing point — stripClose is applied internally.
// Returns an array of polygons (WITHOUT closing point, CCW-normalised).
export function clipPolygonToRegion(ringPts, boundaryPts) {
  const ring  = stripClose([...ringPts]);
  const bound = stripClose([...boundaryPts]);
  if (ring.length < 3 || bound.length < 3) return [];
  const c = new ClipperLib.Clipper();
  c.AddPath(toClipper(ring),  ClipperLib.PolyType.ptSubject, true);
  c.AddPath(toClipper(bound), ClipperLib.PolyType.ptClip,    true);
  const solution = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctIntersection, solution);
  return solution
    .map(fromClipper)
    .filter(p => p.length >= 3)
    .map(p => isClockwise(p) ? [...p].reverse() : p);
}

// Subtract clipPaths from subjectPts using Clipper boolean difference.
// Returns array of CCW polygons representing subject MINUS all clipPaths.
// Hole boundaries in Clipper output (CW) are reversed to CCW so callers can
// iterate all results uniformly — each is a valid ring to trace.
export function differencePolygons(subjectPts, clipPtsList) {
  const subject = stripClose([...subjectPts]);
  if (subject.length < 3) return [];
  const c = new ClipperLib.Clipper();
  c.AddPath(toClipper(subject), ClipperLib.PolyType.ptSubject, true);
  for (const clipPts of clipPtsList) {
    const clip = stripClose([...clipPts]);
    if (clip.length >= 3) c.AddPath(toClipper(clip), ClipperLib.PolyType.ptClip, true);
  }
  const solution = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctDifference, solution);
  return solution
    .map(fromClipper)
    .filter(p => p.length >= 3)
    .map(p => isClockwise(p) ? [...p].reverse() : p);
}

// Union of multiple polygons. Returns array of CCW result polygons.
export function unionPolygons(ptsList) {
  const clean = ptsList.map(p => stripClose([...p])).filter(p => p.length >= 3);
  if (!clean.length) return [];
  const c = new ClipperLib.Clipper();
  for (const pts of clean) c.AddPath(toClipper(pts), ClipperLib.PolyType.ptSubject, true);
  const solution = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctUnion, solution, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return solution.map(fromClipper).filter(p => p.length >= 3).map(p => isClockwise(p) ? [...p].reverse() : p);
}

// Intersection of all polygons. Returns array of CCW result polygons.
export function intersectPolygons(ptsList) {
  const clean = ptsList.map(p => stripClose([...p])).filter(p => p.length >= 3);
  if (clean.length < 2) return clean;
  const c = new ClipperLib.Clipper();
  c.AddPath(toClipper(clean[0]), ClipperLib.PolyType.ptSubject, true);
  for (let i = 1; i < clean.length; i++) c.AddPath(toClipper(clean[i]), ClipperLib.PolyType.ptClip, true);
  const solution = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctIntersection, solution);
  return solution.map(fromClipper).filter(p => p.length >= 3).map(p => isClockwise(p) ? [...p].reverse() : p);
}

// Offset a closed polygon.
// positive distance = shrink inward; negative = expand outward.
// Returns result polygons (CCW, no closing point) sorted by area descending.
// Concave shapes may split into >1 polygon when inset far enough.
function clipperClosedOffset(points, distance, miterLimit = 10.0) {
  const co = new ClipperLib.ClipperOffset(miterLimit, 0.25 * SCALE);
  co.AddPath(toClipper(points), ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const solution = new ClipperLib.Paths();
  co.Execute(solution, -distance * SCALE);
  return solution
    .map(fromClipper)
    .filter(p => p.length >= 3)
    .map(p => isClockwise(p) ? [...p].reverse() : p)
    .sort((a, b) => polygonArea(b) - polygonArea(a));
}

function clipperClosedOffsetRound(points, distance) {
  const co = new ClipperLib.ClipperOffset(2.0, 0.1 * SCALE); // arcTolerance = 0.1 mm
  co.AddPath(toClipper(points), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const solution = new ClipperLib.Paths();
  co.Execute(solution, -distance * SCALE);
  return solution
    .map(fromClipper)
    .filter(p => p.length >= 3)
    .map(p => isClockwise(p) ? [...p].reverse() : p)
    .sort((a, b) => polygonArea(b) - polygonArea(a));
}

// ── Public API ────────────────────────────────────────────────────────────────

// Offset a polyline or closed polygon by `distance`.
// For closed paths, returns an array of result polygons (usually one, but may be
// more when a concave shape splits). Callers that handle one polygon use [0].
// For open paths, returns a single offset path.
export function offsetPolyline(points, distance, closed = true, miterLimit = 10.0) {
  if (!points || points.length < 2) return [points || []];
  if (!closed) return [simpleOpenOffset(points, distance)];

  const pts = stripClose([...points]);
  if (pts.length < 3) return [pts];

  const results = clipperClosedOffset(pts, distance, miterLimit);
  if (!results.length) return [[]];

  // Add closing point to each result to match the pre-existing API contract.
  return results.map(r => [...r, { ...r[0] }]);
}

// Like offsetPolyline but uses round joins — smooth convex corners, no miter spikes.
// Ideal for outer boundary envelopes around complex shapes.
export function roundedOffsetPolyline(points, distance, closed = true) {
  if (!points || points.length < 2) return [points || []];
  if (!closed) return [simpleOpenOffset(points, distance)];
  const pts = stripClose([...points]);
  if (pts.length < 3) return [pts];
  const results = clipperClosedOffsetRound(pts, distance);
  if (!results.length) return [[]];
  return results.map(r => [...r, { ...r[0] }]);
}

// ── Geometry utilities ────────────────────────────────────────────────────────

export function isClockwise(points) {
  let sum = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += (points[j].x - points[i].x) * (points[j].y + points[i].y);
  }
  return sum > 0;
}

export function ensureWinding(points, clockwise) {
  const cw = isClockwise(points);
  if (cw !== clockwise) return [...points].reverse();
  return points;
}

export function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x, yi = polygon[i].y;
    const xj = polygon[j].x, yj = polygon[j].y;
    if (((yi > point.y) !== (yj > point.y)) &&
        (point.x < (xj - xi) * (point.y - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

export function polygonArea(points) {
  let area = 0;
  const n = points.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    area += (points[j].x + points[i].x) * (points[j].y - points[i].y);
  }
  return Math.abs(area / 2);
}

export function generateRasterPasses(bounds, angle, stepover, toolRadius) {
  const step = toolRadius * 2 * stepover;
  const passes = [];
  const rad = angle * Math.PI / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const w = (bounds.maxX - bounds.minX) / 2 + toolRadius * 2;
  const h = (bounds.maxY - bounds.minY) / 2 + toolRadius * 2;
  const r = Math.hypot(w, h);

  let y = -r, dir = 1;
  while (y <= r) {
    const px1 = -r * cos - y * sin + cx;
    const py1 = -r * sin + y * cos + cy;
    const px2 =  r * cos - y * sin + cx;
    const py2 =  r * sin + y * cos + cy;
    passes.push(dir > 0
      ? [{ x: px1, y: py1 }, { x: px2, y: py2 }]
      : [{ x: px2, y: py2 }, { x: px1, y: py1 }]);
    y += step;
    dir = -dir;
  }
  return passes;
}

// ── Open-path offset (unchanged) ──────────────────────────────────────────────

function simpleOpenOffset(points, distance) {
  const result = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    let nx, ny;
    if (i === 0) {
      const dx = points[1].x - points[0].x, dy = points[1].y - points[0].y;
      const l = Math.hypot(dx, dy);
      nx = -dy / l; ny = dx / l;
    } else if (i === n - 1) {
      const dx = points[n - 1].x - points[n - 2].x, dy = points[n - 1].y - points[n - 2].y;
      const l = Math.hypot(dx, dy);
      nx = -dy / l; ny = dx / l;
    } else {
      const d1x = points[i].x - points[i - 1].x, d1y = points[i].y - points[i - 1].y;
      const l1 = Math.hypot(d1x, d1y);
      const d2x = points[i + 1].x - points[i].x, d2y = points[i + 1].y - points[i].y;
      const l2 = Math.hypot(d2x, d2y);
      nx = (-d1y / l1 + -d2y / l2) / 2;
      ny = (d1x / l1 + d2x / l2) / 2;
    }
    result.push({ x: points[i].x + nx * distance, y: points[i].y + ny * distance });
  }
  return result;
}
