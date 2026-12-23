// CAM Toolpath Engine - all 2.5D operations

import { offsetPolyline, generateRasterPasses, polygonArea, isClockwise, stripClose, pointInPolygon } from './offset.js';
import { circleToPoints, chordsFor, arcToPoints, polylineToPoints } from '../dxf/parser.js';
import { generatePlasma, chainPieces } from './plasmaToolpath.js';
import { dropCopies, dropOverlaps } from './duplicates.js';
import { vcarveLoops, vBit, buildCenterline, trimGraph, routeGraph } from './vcarveEngine.js';
import { toRegion, fromPath, insetRegion, subtractRegion, intersectRegion, sweptRegion, regionArea, ringPasses, passesNear, measured, cutPath, emitPasses, squareRapids, quickDown, thin } from './clearing.js';

// â”€â”€ Entry point â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// Centerline of the V-carve shapes, for the Show Skeleton overlay.
export function computeVCarveMedialAxis(op, entities, context) {
  if (!op.selectedIds?.length) return { polylines: [] };
  const { nodes } = buildCenterline(vcarveArea(op, entities, context).loops);
  const seen = new Set(), polylines = [];
  for (const n of nodes) {
    seen.add(n);
    for (const m of n.adj) if (!seen.has(m)) polylines.push([{ x: n.x, y: n.y }, { x: m.x, y: m.y }]);
  }
  return { polylines };
}

// Every router toolpath leaves through here, so two rules hold for all of them:
// the safe height is really above the stock, and rapids never cut corners.
export function generateToolpath(operation, entities, context = {}) {
  if (operation.type === 'plasma') return buildToolpath(operation, entities, context);
  let op = operation, note = null;
  const p = operation.params || {}, top = p.topZ ?? 0, safe = p.safeZ ?? null;
  if (safe !== null && safe < top + 1) {
    const raised = top + 5;
    op = { ...operation, params: { ...p, safeZ: raised } };
    note = `Safe Z (${safe}mm) is not above the stock top (${top}mm). Using ${raised}mm for this operation.`;
  }
  const r = buildToolpath(op, entities, context);
  // V-carves and inlays lift hundreds of times, so coming down quickly saves minutes.
  const tidy = list => (['vcarve5', 'taperedpocket', 'taperedplug'].includes(op.type) ? quickDown(squareRapids(list || []), top + 2.5) : squareRapids(list || []));
  const out = { ...r, moves: tidy(r.moves) };
  if (r.subToolpaths) {
    out.subToolpaths = r.subToolpaths.map(s => ({ ...s, moves: tidy(s.moves) }));
    if (r.subToolpaths.length) out.moves = out.subToolpaths.flatMap(s => s.moves);
  }
  if (note) out.warnings = [note, ...(r.warnings || [])];
  return out;
}

function buildToolpath(operation, entities, context) {
  const { type } = operation;
  switch (type) {
    case 'contour':   return generateContour(operation, entities);
    case 'plasma':    return generatePlasma(operation, plasmaShapes(entities, operation.selectedIds));
    case 'pocket':    return generatePocket(operation, entities, context);
    case 'adaptive':  return generateAdaptive(operation, entities, context);
    case 'face':      return generateFace(operation, entities);
    case 'drill':     return generateDrill(operation, entities);
    case 'bore':      return generateBore(operation, entities);
    case 'circular':  return generateCircular(operation, entities);
    case 'engrave':   return generateEngrave(operation, entities);
    case 'trace':     return generateEngrave(operation, entities);
    case 'slot':      return generateSlot(operation, entities);
    case 'chamfer':      return generateChamfer(operation, entities);
    case 'thread':       return generateThread(operation, entities);
    case 'taperedpocket': return generateTaperedPocket(operation, entities, context);
    case 'taperedplug':   return generateTaperedPlug(operation, entities, context);
    case 'vcarve5':       return generateVCarve(operation, entities, context);
    case 'cornerlift':    return generateCornerLift(operation, entities, context);
    case 'dogbone':       return generateDogbone(operation, entities);
    case 'text':          return generateText(operation, entities);
    case 'stlraster': {
      const hm = context.stlHeightmap;
      if (!hm) return { moves: [], warnings: ['STL heightmap not available â€” re-generate from the 3D view'] };
      return generateSTLRaster(hm, operation.params);
    }
    default:             return { moves: [], warnings: ['Unknown operation: ' + type] };
  }
}

// â”€â”€ Tab engine â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// Returns evenly-spaced tab centre t-values [0,1) for automatic placement.
export function computeAutoTabPositions(tabCount) {
  return Array.from({ length: tabCount }, (_, i) => (i + 0.5) / tabCount);
}

// ── Contour ─────────────────────────────────────────────────────────────────

const LEAD_CLEAR = 0.02; // mm — how much an arc lead-in may shave the wall

function generateContour(op, entities) {
  const moves = [], warnings = [];
  const p = op.params;
  const toolR = (p.toolDiameter || 6.35) / 2;
  const cutSide = p.cutSide || 'outside';
  const offset = cutSide === 'center' ? 0 : toolR + (p.stockToLeave || 0);
  const style = p.leadInStyle ?? (p.rampEntry ? 'ramp' : 'plunge');
  const safeZ = p.safeZ || 25, topZ = p.topZ ?? 0;
  const feed = p.feedRate || 1500, plunge = p.plungeRate || 500;

  const selected = getSelectedEntities(entities, op.selectedIds);
  if (!selected.length) return { moves: [], warnings: ['No entities selected'], contours: [] };

  const tabsOn = !!(p.tabs && (p.tabWidth || 0) > 0 && (p.tabHeight || 0) > 0);
  const tabTopZ = topZ - (p.totalDepth || 10) + (p.tabHeight || 1.5);
  const tabTValues = tabsOn
    ? (p.tabMode === 'manual' ? (p.tabPositions || []) : computeAutoTabPositions(p.tabCount || 4))
    : [];

  const { loops, openPaths } = closedOutlines(selected);
  const paths = []; // { pts, closed, wall }
  for (const loop of loops) {
    const ccw = isClockwise(loop) ? [...loop].reverse() : loop;
    if (offset === 0) { paths.push({ pts: stripClose([...ccw]), closed: true }); continue; }
    const rings = offsetPolyline(ccw, cutSide === 'inside' ? offset : -offset, true).filter(r => r.length >= 4);
    if (!rings.length) {
      warnings.push(`Skipped a shape the ${(toolR * 2).toFixed(2)}mm tool does not fit inside`);
      continue;
    }
    for (const r of (cutSide === 'inside' ? rings : rings.slice(0, 1))) paths.push({ pts: stripClose([...r]), closed: true, wall: ccw });
  }
  for (const o of openPaths) paths.push({ pts: o, closed: false });
  if (openPaths.length && cutSide !== 'center') {
    warnings.push(`${openPaths.length} open line${openPaths.length > 1 ? 's' : ''} cut on the line: ${cutSide} needs a closed shape`);
  }

  const contours = [];
  const levels = buildZPasses(topZ, p.totalDepth || 10, p.depthPerPass || 3);
  for (const { pts: ccwPts, closed, wall } of paths) {
    // Climb keeps the material on the right: CCW inside a shape, CW around the outside.
    const wantCCW = (cutSide !== 'outside') === (p.climb !== false);
    const pts = closed && !wantCCW ? [...ccwPts].reverse() : ccwPts;
    if (closed) contours.push(pts);
    const fwd = measured(pts, closed);
    if (!(fwd.len > 1e-3)) continue;
    const back = p.climb === 'both' ? measured([pts[0], ...pts.slice(1).reverse()], closed) : null;
    let at = null, prev = topZ;

    for (let zi = 0; zi < levels.length; zi++) {
      const z = levels[zi];
      const reversed = !!back && zi % 2 === 1;
      const path = reversed && closed ? back : reversed ? measured([...pts].reverse(), false) : fwd;
      const tabs = tabsOn && closed && z < tabTopZ - 1e-6
        ? tabHeights(path.len, reversed ? tabTValues.map(t => 1 - t) : tabTValues, p.tabWidth || 6, tabTopZ, z, p.tabProfile || 'flat', toolR)
        : null;

      let start = 0, lead = null;
      if (style === 'arc' && closed) {
        lead = arcLead(path, cutSide, p.leadInArcRadius || toolR, wall, offset);
        if (lead) start = lead.s;
      }
      const s0 = path.at(start);
      const stayDown = p.keepDown && closed && at && Math.hypot(at.x - s0.x, at.y - s0.y) < 1e-6 && !lead;
      if (!stayDown) {
        if (at) moves.push({ type: 'rapid', x: at.x, y: at.y, z: safeZ });
        if (lead) {
          moves.push({ type: 'rapid', x: lead.pts[0].x, y: lead.pts[0].y, z: safeZ });
          moves.push({ type: 'feed', x: lead.pts[0].x, y: lead.pts[0].y, z, f: plunge });
          for (const q of lead.pts.slice(1)) moves.push({ type: 'feed', x: q.x, y: q.y, z, f: feed });
        } else {
          moves.push({ type: 'rapid', x: s0.x, y: s0.y, z: safeZ });
        }
      }
      const end = cutPath(moves, path, start, z, lead ? z : prev, {
        ramp: style === 'ramp' ? (p.rampAngle || 3) : 0, feed, plunge,
        keepAbove: tabs?.zAt, stops: tabs?.stops,
      });
      at = path.at(end);
      prev = z;
    }
    if (at) moves.push({ type: 'rapid', x: at.x, y: at.y, z: safeZ });
  }
  return { moves, warnings, contours, tabTValues };
}

// Holding tabs along a closed path: the height to stay above at distance s.
// The tool cuts a radius ahead of and behind its center, so it has to rise that
// much sooner and drop that much later to leave `width` of actual wood.
function tabHeights(len, tValues, width, topZ, cutZ, profile, toolR) {
  const w = Math.min(width + toolR * 2, len * 0.9);
  const mids = tValues.map(t => (((t % 1) + 1) % 1) * len);
  const EDGE = 0.001; // flat tabs step up over this distance
  const zAt = s => {
    let z = cutZ;
    for (const m of mids) {
      let d = Math.abs((((s - m) % len) + len) % len);
      d = Math.min(d, len - d);
      if (d > w / 2 + EDGE / 2) continue;
      const f = Math.min(1, Math.max(0, (w / 2 - d) / Math.max(0.01, w / 2 - toolR))); // 0 at the edge, 1 in the middle
      const k = profile === 'flat' ? 1 : profile === 'dmd' ? Math.sin(Math.PI * f / 2) ** 2 : f;
      z = Math.max(z, cutZ + (topZ - cutZ) * k);
    }
    return z;
  };
  const stops = [];
  for (let lap = 0; lap < 200; lap++) for (const m of mids) {
    const a = lap * len + m - w / 2, b = a + w;
    if (profile === 'flat') stops.push(a - EDGE, a, b, b + EDGE);
    else { const n = Math.max(8, Math.ceil(w / 0.25)); for (let i = 0; i <= n; i++) stops.push(a + w * i / n); }
  }
  return { zAt, stops };
}

// A quarter-circle entry from the waste side, placed on the longest straight
// run so it never swings into a corner. Shrinks to fit; null if none does.
function arcLead(path, cutSide, radius, wall, clearance) {
  let best = null;
  const marks = [0, ...path.between(0, path.len), path.len];
  for (let i = 1; i < marks.length; i++) if (!best || marks[i] - marks[i - 1] > best.l) best = { l: marks[i] - marks[i - 1], s: (marks[i] + marks[i - 1]) / 2 };
  const P = path.at(best.s), Q = path.at(best.s + Math.min(0.05, best.l / 4)), l = Math.hypot(Q.x - P.x, Q.y - P.y) || 1;
  const tx = (Q.x - P.x) / l, ty = (Q.y - P.y) / l;
  for (let R = radius, k = 0; k < 5; k++, R /= 2) {
    for (const side of [1, -1]) { // 1: waste on the left
      const cx = P.x - side * ty * R, cy = P.y + side * tx * R;
      const pts = [];
      for (let i = 0; i <= 12; i++) {
        const a = (i / 12 - 1) * Math.PI / 2;
        pts.push({ x: cx + side * ty * R * Math.cos(a) + tx * R * Math.sin(a), y: cy - side * tx * R * Math.cos(a) + ty * R * Math.sin(a) });
      }
      const ok = !wall || pts.every(q => pointInPolygon(q, wall) === (cutSide === 'inside') && distToOutline(q, wall) >= clearance - LEAD_CLEAR);
      if (ok) return { s: best.s, pts };
    }
  }
  return null;
}

function distToOutline(q, poly) {
  let best = Infinity;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(a.x + t * dx - q.x, a.y + t * dy - q.y));
  }
  return best;
}

// ── Pocket ──────────────────────────────────────────────────────────────────

// Area to clear: inside the shapes, or (boss mode) everything around them out
// to the boundary or stock.
function clearingArea(op, entities, context, selected, toolR) {
  const p = op.params;
  const { loops, openPaths } = closedOutlines(selected);
  const warnings = [];
  if (openPaths.length) warnings.push(`Ignored ${openPaths.length} open line${openPaths.length > 1 ? 's' : ''}: clearing needs closed shapes`);
  if (!loops.length) return { warnings: ['No closed shapes selected'] };
  const shapes = toRegion(loops);
  if (p.cutSide !== 'outside') return { warnings, area: shapes, centersFor: r => insetRegion(shapes, r) };
  let bound = getStockBoundary(context, op, context.allEntities);
  if (!bound) {
    const b = getEntityBounds(selected), m = toolR * 6;
    bound = [{ x: b.minX - m, y: b.minY - m }, { x: b.maxX + m, y: b.minY - m }, { x: b.maxX + m, y: b.maxY + m }, { x: b.minX - m, y: b.maxY + m }];
    warnings.push('No stock size or boundary set: clearing three tool widths around the shape');
  }
  const outer = toRegion([bound]);
  return { warnings, area: subtractRegion(outer, shapes), centersFor: r => subtractRegion(outer, insetRegion(shapes, -r)) };
}

function generatePocket(op, entities, context = {}) {
  const p = op.params;
  const toolR = (p.toolDiameter || 6.35) / 2;
  const topZ = p.topZ ?? 0, safeZ = p.safeZ || 25;
  const feed = p.feedRate || 1500, plunge = p.plungeRate || 500;
  const selected = getSelectedEntities(entities, op.selectedIds);
  if (!selected.length) return { moves: [], warnings: ['No entities selected'] };
  const { area, centersFor, warnings } = clearingArea(op, entities, context, selected, toolR);
  if (!area) return { moves: [], warnings };

  const step = Math.max(0.05, toolR * 2 * Math.min(0.95, p.stepover || 0.45));
  const finish = !!p.finishPass;
  const allowance = finish ? (p.finishAllowance ?? 0.2) : 0;
  const wallCenters = centersFor(toolR);
  if (!wallCenters.length) return { moves: [], warnings: [...warnings, `Nothing here is wide enough for the ${(toolR * 2).toFixed(2)}mm tool`] };
  const roughCenters = centersFor(toolR + allowance);

  let passes = ringPasses(roughCenters, step, p.climb);
  let wallPasses = finish ? ringPasses(wallCenters, 1e6, p.climb) : [];
  if (p.restMachining && p.previousToolDiameter > 0) {
    const prevR = p.previousToolDiameter / 2;
    const need = insetRegion(subtractRegion(area, sweptRegion(centersFor(prevR), prevR)), 0.01);
    passes = passesNear(passes, need, toolR);
    wallPasses = passesNear(wallPasses, need, toolR);
    if (!passes.length && !wallPasses.length) return { moves: [], warnings: [...warnings, 'The previous tool already reached everything this tool can'] };
  }
  // Rounded corners are normal; only report strips and necks the tool can't enter.
  const missed = regionArea(insetRegion(subtractRegion(area, sweptRegion(wallCenters, toolR)), toolR * 0.25));
  if (missed > 0.01) warnings.push('Some areas are too narrow for this tool and are left uncut');

  const moves = [];
  const levels = buildZPasses(topZ, p.totalDepth || 10, p.depthPerPass || 3);
  const style = p.leadInStyle || 'plunge';
  const common = { topZ, safeZ, plunge, toolR, entry: style === 'arc' ? 'ramp' : style, ramp: p.rampAngle || 3, helixR: p.leadInArcRadius ?? toolR * 0.5 };
  emitPasses(moves, passes, roughCenters, { ...common, levels, feed, insideOut: !!p.startFromCenter, alternate: p.climb === 'both' });
  // The floor is clear by now, so the wall pass goes round at each level too.
  if (wallPasses.length) emitPasses(moves, wallPasses, wallCenters, { ...common, levels, feed: feed * 0.7 });
  return { moves, warnings };
}

// ── Adaptive ────────────────────────────────────────────────────────────────

function generateAdaptive(op, entities, context = {}) {
  const p = op.params;
  const toolR = (p.toolDiameter || 6.35) / 2;
  const topZ = p.topZ ?? 0, safeZ = p.safeZ || 25;
  const feed = p.feedRate || 2000, plunge = p.plungeRate || 500;
  const selected = getSelectedEntities(entities, op.selectedIds);
  if (!selected.length) return { moves: [], warnings: ['No entities selected'] };
  const { area, centersFor, warnings } = clearingArea(op, entities, context, selected, toolR);
  if (!area) return { moves: [], warnings };
  warnings.push('Adaptive: trochoidal approximation');

  // The loops swing trochR to each side, so their center line stays that much
  // further from every wall. A plain pass then finishes the wall.
  const trochR = toolR * (p.optimalLoad || 0.3);
  const step = Math.max(0.05, toolR * 2 * Math.min(0.95, p.stepover || 0.35));
  const wallCenters = centersFor(toolR);
  if (!wallCenters.length) return { moves: [], warnings: [`Nothing here is wide enough for the ${(toolR * 2).toFixed(2)}mm tool`] };
  const loopCenters = centersFor(toolR + trochR);
  let passes = ringPasses(loopCenters, step, p.climb).reverse();
  let wallPasses = ringPasses(wallCenters, 1e6, p.climb);
  if (p.restMachining && p.previousToolDiameter > 0) {
    const prevR = p.previousToolDiameter / 2;
    const need = insetRegion(subtractRegion(area, sweptRegion(centersFor(prevR), prevR)), 0.01);
    passes = passesNear(passes, need, toolR);
    wallPasses = passesNear(wallPasses, need, toolR);
  }

  const moves = [], dir = p.climb === false ? -1 : 1;
  let prev = topZ;
  for (const z of buildZPasses(topZ, p.totalDepth || 15, p.depthPerPass || 5)) {
    for (const pass of passes) {
      const path = measured(pass.pts, pass.closed);
      if (!(path.len > 1e-3)) continue;
      const a = path.at(0);
      moves.push({ type: 'rapid', x: a.x, y: a.y, z: safeZ });
      // Ramp in along the loop, then trochoid round it.
      const drop = prev - z, need = Math.max(drop / Math.tan((p.rampAngle || 2) * Math.PI / 180), 1);
      moves.push({ type: 'feed', x: a.x, y: a.y, z: prev, f: plunge });
      const total = need + path.len, pitch = Math.max(0.2, trochR * 0.6), n = Math.ceil(total / pitch) * 12;
      for (let i = 1; i <= n; i++) {
        let s = total * i / n;
        const zz = s < need ? prev - drop * s / need : z;
        if (!path.closed) { const w = s % (2 * path.len); s = w > path.len ? 2 * path.len - w : w; }
        const c = path.at(s), t = dir * i * Math.PI / 6, r = trochR * Math.min(1, i / 12);
        moves.push({ type: 'feed', x: c.x + Math.cos(t) * r, y: c.y + Math.sin(t) * r, z: zz, f: s < need ? plunge : feed });
      }
      const last = moves[moves.length - 1];
      moves.push({ type: 'rapid', x: last.x, y: last.y, z: safeZ });
    }
    emitPasses(moves, wallPasses, wallCenters, { levels: [z], topZ: prev, safeZ, feed, plunge, toolR, entry: 'ramp', ramp: p.rampAngle || 2 });
    prev = z;
  }
  return { moves, warnings };
}


// â”€â”€ Face â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function generateFace(op, entities) {
  const moves = [];
  const p = op.params;
  const toolR = (p.toolDiameter || 25.4) / 2;
  const safeZ = p.safeZ || 25;
  const selected = getSelectedEntities(entities, op.selectedIds);
  const bounds = selected.length ? getEntityBounds(selected) : { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const expanded = { minX: bounds.minX - (p.stockLeft || 2), minY: bounds.minY - (p.stockFront || 2), maxX: bounds.maxX + (p.stockRight || 2), maxY: bounds.maxY + (p.stockBack || 2) };
  const passes = buildZPasses(p.topZ ?? 0, p.totalDepth || 3, p.depthPerPass || 1);

  for (const z of passes) {
    const rasterPasses = generateRasterPasses(expanded, p.angle || 0, p.stepover || 0.75, toolR);
    if (!rasterPasses.length) continue;
    // Every pass starts clear of the stock, so straight down is safe.
    moves.push({ type: 'rapid', x: rasterPasses[0][0].x, y: rasterPasses[0][0].y, z: safeZ });
    for (const pass of rasterPasses) {
      moves.push({ type: 'rapid', x: pass[0].x, y: pass[0].y, z: z + 0.2 });
      moves.push({ type: 'feed', x: pass[0].x, y: pass[0].y, z, f: (p.feedRate || 3000) * 0.5 });
      moves.push({ type: 'feed', x: pass[1].x, y: pass[1].y, z, f: p.feedRate || 3000 });
    }
  }
  moves.push({ type: 'rapid', x: 0, y: 0, z: p.safeZ || 25 });
  return { moves, warnings: [] };
}

// â”€â”€ Drill â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function generateDrill(op, entities) {
  const moves = [];
  const p = op.params;
  const safeZ = p.safeZ || 25;
  const topZ = p.topZ ?? 0;
  const targetZ = topZ - Math.abs(p.totalDepth || 20);
  const retractZ = topZ + Math.abs(p.retractHeight || 2);

  const selected = getSelectedEntities(entities, op.selectedIds);
  if (!selected.length) return { moves: [], warnings: ['No entities selected'] };

  for (const entity of selected) {
    let cx, cy;
    if (entity.type === 'circle' || entity.type === 'arc') {
      cx = entity.center.x; cy = entity.center.y;
    } else {
      const pts = entityToProfile(entity);
      if (!pts) continue;
      cx = pts.reduce((s, pt) => s + pt.x, 0) / pts.length;
      cy = pts.reduce((s, pt) => s + pt.y, 0) / pts.length;
    }

    moves.push({ type: 'rapid', x: cx, y: cy, z: safeZ });
    moves.push({ type: 'rapid', x: cx, y: cy, z: retractZ });

    if (p.peckDepth > 0) {
      let curZ = topZ;
      while (curZ > targetZ) {
        const nextZ = Math.max(targetZ, curZ - p.peckDepth);
        moves.push({ type: 'feed', x: cx, y: cy, z: nextZ, f: p.feedRate || 300 });
        if (p.chipBreak) {
          moves.push({ type: 'feed', x: cx, y: cy, z: nextZ + 0.5, f: (p.feedRate || 300) * 3 });
        } else {
          moves.push({ type: 'rapid', x: cx, y: cy, z: retractZ });
        }
        curZ = nextZ;
        if (curZ <= targetZ) break;
      }
    } else {
      moves.push({ type: 'feed', x: cx, y: cy, z: targetZ, f: p.feedRate || 300 });
    }

    if (p.dwellTime > 0) moves.push({ type: 'dwell', p: p.dwellTime * 1000 });
    moves.push({ type: 'rapid', x: cx, y: cy, z: safeZ });
  }
  return { moves, warnings: [] };
}

// ── Bore ────────────────────────────────────────────────────────────────────

// Helix down, then a full lap at the bottom starting where the helix ended.
function helixDown(moves, c, r, topZ, depth, pitch, dir, feed, bottomFeed) {
  const turns = depth / pitch, n = Math.max(36, Math.ceil(turns * 36)), end = turns * Math.PI * 2 * dir;
  for (let i = 1; i <= n; i++) moves.push({ type: 'feed', x: c.x + Math.cos(end * i / n) * r, y: c.y + Math.sin(end * i / n) * r, z: topZ - depth * i / n, f: feed });
  for (let i = 1; i <= 36; i++) { const a = end + dir * i * Math.PI / 18; moves.push({ type: 'feed', x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r, z: topZ - depth, f: bottomFeed }); }
}

function generateBore(op, entities) {
  const moves = [], warnings = [];
  const p = op.params;
  const toolR = (p.toolDiameter || 6.35) / 2;
  const topZ = p.topZ ?? 0, safeZ = p.safeZ || 25, depth = Math.abs(p.totalDepth || 20), feed = p.feedRate || 600;
  // Climb inside a hole is CCW.
  const dir = p.direction === 'conventional' ? -1 : 1;
  for (const entity of getSelectedEntities(entities, op.selectedIds)) {
    if (entity.type !== 'circle') { warnings.push('Bore: skipped a shape that is not a circle'); continue; }
    const c = entity.center, wallR = entity.radius - toolR;
    if (wallR <= 0.01) { warnings.push(`Bore: a ${(entity.radius * 2).toFixed(2)}mm hole is too small for the ${(toolR * 2).toFixed(2)}mm tool`); continue; }
    // Work outward from the middle so no core is left standing.
    const radii = [];
    for (let r = Math.min(wallR, toolR * 0.9); r < wallR - 1e-6; r += toolR * 0.9) radii.push(r);
    radii.push(wallR);
    for (const r of radii) {
      moves.push({ type: 'rapid', x: c.x + r, y: c.y, z: safeZ });
      moves.push({ type: 'feed', x: c.x + r, y: c.y, z: topZ, f: p.plungeRate || 200 });
      helixDown(moves, c, r, topZ, depth, p.helicalPitch || 1.5, dir, feed, feed * 0.7);
      const last = moves[moves.length - 1];
      const k = Math.max(0, r - Math.min(0.5, r)) / r; // ease off the wall before lifting
      const off = { x: c.x + (last.x - c.x) * k, y: c.y + (last.y - c.y) * k };
      moves.push({ type: 'feed', x: off.x, y: off.y, z: topZ - depth, f: feed });
      moves.push({ type: 'rapid', x: off.x, y: off.y, z: safeZ });
    }
  }
  return { moves, warnings };
}


// â”€â”€ Circular Pocket â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function generateCircular(op, entities) {
  const moves = [];
  const p = op.params;
  const toolR = (p.toolDiameter || 6.35) / 2;
  const stepover = p.stepover || 0.4;
  const selected = getSelectedEntities(entities, op.selectedIds);

  for (const entity of selected) {
    if (entity.type !== 'circle') continue;
    const { center, radius } = entity;
    const passes = buildZPasses(p.topZ ?? 0, p.totalDepth || 10, p.depthPerPass || 3);

    for (const z of passes) {
      const step = toolR * 2 * stepover;
      const restR = p.restMachining && (p.previousToolDiameter || 0) > 0
        ? Math.max(toolR, radius - p.previousToolDiameter / 2) : toolR;
      // leadInStyle controls entry: 'plunge' = straight down, anything else = helical.
      // Falls back to legacy helicalEntry boolean when leadInStyle is not set.
      const circLeadIn = p.leadInStyle ?? (p.helicalEntry !== false ? 'ramp' : 'plunge');
      if (restR > toolR) {
        moves.push({ type: 'rapid', x: center.x + restR, y: center.y, z: p.safeZ || 25 });
        moves.push({ type: 'feed',  x: center.x + restR, y: center.y, z, f: p.plungeRate || 400 });
      } else if (circLeadIn === 'plunge') {
        moves.push({ type: 'rapid', x: center.x, y: center.y, z: p.safeZ || 25 });
        moves.push({ type: 'feed',  x: center.x, y: center.y, z, f: p.plungeRate || 400 });
      } else {
        moves.push({ type: 'rapid', x: center.x, y: center.y, z: p.safeZ || 25 });
        moves.push(...buildHelicalEntry(center, toolR * 0.5, p.topZ ?? 0, z, p.plungeRate || 400));
      }

      const circDir = p.climb === false ? -1 : 1;
      let r = restR;
      while (r <= radius - toolR) {
        const segs = Math.max(24, Math.ceil(r * 2 * Math.PI / (toolR * 0.5)));
        for (let i = 0; i <= segs; i++) {
          const a = circDir * (i / segs) * Math.PI * 2;
          moves.push({ type: 'feed', x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r, z, f: p.feedRate || 1200 });
        }
        r += step;
      }

      // Final finish circle
      const finR = radius - toolR;
      if (finR > 0) {
        for (let i = 0; i <= 72; i++) {
          const a = circDir * (i / 72) * Math.PI * 2;
          moves.push({ type: 'feed', x: center.x + Math.cos(a) * finR, y: center.y + Math.sin(a) * finR, z, f: (p.feedRate || 1200) * 0.7 });
        }
      }
    }
    moves.push({ type: 'rapid', x: center.x, y: center.y, z: p.safeZ || 25 });
  }
  return { moves, warnings: [] };
}

// â”€â”€ Engrave / Trace â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function generateEngrave(op, entities) {
  const moves = [];
  const p = op.params;
  const z = (p.topZ ?? 0) - Math.abs(p.depth || 1.5);
  const safeZ = p.safeZ || 25;
  const selected = getSelectedEntities(entities, op.selectedIds);

  for (let ei = 0; ei < selected.length; ei++) {
    const entity = selected[ei];
    let profile = entityToProfile(entity);
    if (!profile || profile.length < 2) continue;
    if (p.climb === false || (p.climb === 'both' && ei % 2 === 1)) profile = [...profile].reverse();
    moves.push({ type: 'rapid', x: profile[0].x, y: profile[0].y, z: safeZ });
    moves.push({ type: 'feed', x: profile[0].x, y: profile[0].y, z, f: p.plungeRate || 300 });
    for (let i = 1; i < profile.length; i++) {
      moves.push({ type: 'feed', x: profile[i].x, y: profile[i].y, z, f: p.feedRate || 800 });
    }
    if (isEntityClosed(entity)) {
      moves.push({ type: 'feed', x: profile[0].x, y: profile[0].y, z, f: p.feedRate || 800 });
    }
    moves.push({ type: 'rapid', x: profile[0].x, y: profile[0].y, z: safeZ });
  }
  return { moves, warnings: [] };
}

// ── Slot ────────────────────────────────────────────────────────────────────

function generateSlot(op, entities) {
  const moves = [];
  const p = op.params;
  const safeZ = p.safeZ || 25, topZ = p.topZ ?? 0;
  const { loops, openPaths } = closedOutlines(getSelectedEntities(entities, op.selectedIds));
  const all = [...loops.map(l => ({ pts: stripClose([...l]), closed: true })), ...openPaths.map(o => ({ pts: o, closed: false }))];
  for (const { pts: raw, closed } of all) {
    const base = p.climb === false ? [...raw].reverse() : raw;
    let at = null, prev = topZ;
    buildZPasses(topZ, p.totalDepth || 10, p.depthPerPass || 3).forEach((z, zi) => {
      const path = measured(p.climb === 'both' && zi % 2 === 1 ? [...base].reverse() : base, closed);
      if (!(path.len > 1e-3)) return;
      const a = path.at(0);
      if (at) moves.push({ type: 'rapid', x: at.x, y: at.y, z: safeZ });
      moves.push({ type: 'rapid', x: a.x, y: a.y, z: safeZ });
      at = path.at(cutPath(moves, path, 0, z, prev, { ramp: p.rampEntry ? (p.rampAngle || 3) : 0, feed: p.feedRate || 1000, plunge: p.plungeRate || 300 }));
      prev = z;
    });
    if (at) moves.push({ type: 'rapid', x: at.x, y: at.y, z: safeZ });
  }
  return { moves, warnings: [] };
}

// ── Chamfer ─────────────────────────────────────────────────────────────────

function generateChamfer(op, entities) {
  const moves = [], warnings = [];
  const p = op.params;
  const width = p.chamferWidth || 1, safeZ = p.safeZ || 25;
  const tipZ = (p.topZ ?? 0) - width * Math.tan(((p.chamferAngle || 45) * Math.PI) / 180);
  const cutSide = p.cutSide || 'outside', leave = p.stockToLeave || 0;
  const { loops, openPaths } = closedOutlines(getSelectedEntities(entities, op.selectedIds));
  const paths = openPaths.map(o => ({ pts: o, closed: false }));
  for (const loop of loops) {
    // The tip runs down the edge itself; the bit's flank then reaches exactly
    // `width` over the top of the part.
    const ccw = isClockwise(loop) ? [...loop].reverse() : loop;
    const rings = leave ? offsetPolyline(ccw, cutSide === 'inside' ? leave : -leave, true).filter(r => r.length >= 4) : [ccw];
    if (!rings.length) warnings.push('Chamfer: a shape is too small for this stock to leave');
    for (const r of rings) {
      const pts = stripClose([...r]);
      paths.push({ pts: (cutSide === 'inside') === (p.climb !== false) ? pts : pts.reverse(), closed: true });
    }
  }
  for (const { pts, closed } of paths) {
    const path = measured(pts, closed), a = path.at(0);
    moves.push({ type: 'rapid', x: a.x, y: a.y, z: safeZ });
    const end = path.at(cutPath(moves, path, 0, tipZ, tipZ, { feed: p.feedRate || 800, plunge: p.plungeRate || 300 }));
    moves.push({ type: 'rapid', x: end.x, y: end.y, z: safeZ });
  }
  return { moves, warnings };
}


// â”€â”€ Thread â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function generateThread(op, entities) {
  const moves = [];
  const p = op.params;
  const toolR = (p.toolDiameter || 6.35) / 2;
  const selected = getSelectedEntities(entities, op.selectedIds);

  for (const entity of selected) {
    if (entity.type !== 'circle') continue;
    const { center, radius } = entity;
    const threadR = radius - toolR;
    if (threadR <= 0) continue;
    const targetZ = (p.topZ ?? 0) - Math.abs(p.totalDepth || 15);
    const turns = Math.abs(p.totalDepth || 15) / (p.pitch || 1.25);
    const steps = Math.ceil(turns * 36);
    const dir = p.direction === 'left' ? 1 : -1;

    moves.push({ type: 'rapid', x: center.x + threadR, y: center.y, z: p.safeZ || 25 });
    moves.push({ type: 'rapid', x: center.x + threadR, y: center.y, z: p.topZ ?? 0 });

    for (let i = 1; i <= steps; i++) {
      const angle = (i / steps) * turns * Math.PI * 2 * dir;
      const z = (p.topZ ?? 0) - (i / steps) * Math.abs(p.totalDepth || 15);
      moves.push({ type: 'feed', x: center.x + Math.cos(angle) * threadR, y: center.y + Math.sin(angle) * threadR, z, f: p.feedRate || 400 });
    }
    for (let i = 0; i <= 36; i++) {
      const angle = (i / 36) * Math.PI * 2 * dir;
      moves.push({ type: 'feed', x: center.x + Math.cos(angle) * threadR, y: center.y + Math.sin(angle) * threadR, z: targetZ, f: (p.feedRate || 400) * 0.6 });
    }
    moves.push({ type: 'rapid', x: center.x, y: center.y, z: targetZ });
    moves.push({ type: 'rapid', x: center.x, y: center.y, z: p.safeZ || 25 });
  }
  return { moves, warnings: [] };
}

// â”€â”€ Tapered Pocket / Tapered Plug â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
// Each operation has four independently-enabled passes:
//   Taper Contour  â€” V-bit traces the exact profile at full depth (defines walls)
//   Taper Cleanup  â€” V-bit concentric clearing of floor area near walls
//   Detail Endmill â€” small endmill clears medium-detail areas
//   Bulk Endmill   â€” large endmill removes remaining bulk
//
// cutSide 'inside'  (pocket default): clears inside the profile boundary.
// cutSide 'outside' (plug default):   clears outside the profile boundary.
//   For outside cuts the taper-contour tip is offset outward by depthÃ—tan(halfAngle)
//   so the taper wall intersects the profile edge exactly at the top surface.
//
// Plug raises the effective topZ by fitTolerance/tan(halfAngle) so the plug
// engages the pocket walls fractionally higher, leaving a controlled fit gap.
//
// Wall-clearance formula used by all concentric-clearing passes:
//   wallLeave = depth Ã— tan(halfAngle) + wallStock
// Inside: outer boundary inset by (toolR + wallLeave); islands outset by same.
// Outside: profile outset by (toolR + wallLeave) becomes the exclusion island;
//          stock bounding box is the outer clearing boundary.

// Mirror entities across the X axis (reflect Y around the centroid Y of all profiles).
// Used to generate a plug toolpath that is a mirror image of the pocket so the plug
// fits when physically flipped over and glued in.
// Chains LINE/ARC segments first (same as buildPocketProfiles) so the centroid is
// computed from the closed profile, not individual segment midpoints.
export function mirrorEntitiesX(entities) {
  const profiles = buildPocketProfiles(entities);
  if (!profiles.length) return entities;

  // Strip closing points before centroid computation â€” polylineToPoints adds
  // a duplicate closing vertex for closed polylines, biasing the vertex average
  // toward the first vertex and shifting the mirrored geometry off-center.
  const cleanProfiles = profiles.map(p => stripClose([...p]));
  const allPts = cleanProfiles.flat();
  if (!allPts.length) return entities;

  // Use bounding box center as the mirror axis, NOT the vertex average.
  // Arc tessellation (circleToPoints / polylineToPoints bulge expansion) creates
  // many densely-packed points along curves and only 2 points per straight segment.
  // The vertex average drifts toward arc-heavy regions; the bounding box center
  // is stable and matches what the user sees as the shape's position on canvas.
  // Mirroring around bbox-center-Y also preserves minY/maxY exactly, so the
  // plug profile's Y extents are identical to the pocket's.
  const minX = allPts.reduce((m, p) => Math.min(m, p.x), Infinity);
  const maxX = allPts.reduce((m, p) => Math.max(m, p.x), -Infinity);
  const minY = allPts.reduce((m, p) => Math.min(m, p.y), Infinity);
  const maxY = allPts.reduce((m, p) => Math.max(m, p.y), -Infinity);
  const origCx = (minX + maxX) / 2;
  const origCy = (minY + maxY) / 2;
  console.log('[mirrorEntitiesX] bbox:', minX.toFixed(4), minY.toFixed(4), 'to', maxX.toFixed(4), maxY.toFixed(4),
    '| bbox center (mirror axis):', origCx.toFixed(4), origCy.toFixed(4));

  const mirrored = cleanProfiles.map(pts =>
    pts.map(pt => ({ x: pt.x, y: 2 * origCy - pt.y }))
  );

  // Verify: bbox center of mirrored profiles should equal origCy exactly.
  const mirPts = mirrored.flat();
  const mirMinY = mirPts.reduce((m, p) => Math.min(m, p.y), Infinity);
  const mirMaxY = mirPts.reduce((m, p) => Math.max(m, p.y), -Infinity);
  const mirCy   = (mirMinY + mirMaxY) / 2;
  const dy = origCy - mirCy;  // should be ~0
  const mirMinX = mirPts.reduce((m, p) => Math.min(m, p.x), Infinity);
  const mirMaxX = mirPts.reduce((m, p) => Math.max(m, p.x), -Infinity);
  const mirCx   = (mirMinX + mirMaxX) / 2;
  const dx = origCx - mirCx;  // should be ~0
  console.log('[mirrorEntitiesX] post-mirror bbox center:', mirCx.toFixed(4), mirCy.toFixed(4),
    '| correction dx:', dx.toFixed(6), 'dy:', dy.toFixed(6));

  return mirrored.map((pts, i) => ({
    id: `__mirror_${i}`,
    type: 'polyline',
    vertices: pts.map(pt => ({ x: pt.x + dx, y: pt.y + dy, bulge: 0 })),
    closed: true,
  }));
}

// Mirror entities across the Y axis (reflect X around the centroid X of all profiles).
// Same logic as mirrorEntitiesX but flips left-right instead of top-bottom.
export function mirrorEntitiesY(entities) {
  const profiles = buildPocketProfiles(entities);
  if (!profiles.length) return entities;
  const cleanProfiles = profiles.map(p => stripClose([...p]));
  const allPts = cleanProfiles.flat();
  if (!allPts.length) return entities;
  const minX = allPts.reduce((m, p) => Math.min(m, p.x), Infinity);
  const maxX = allPts.reduce((m, p) => Math.max(m, p.x), -Infinity);
  const minY = allPts.reduce((m, p) => Math.min(m, p.y), Infinity);
  const maxY = allPts.reduce((m, p) => Math.max(m, p.y), -Infinity);
  const origCx = (minX + maxX) / 2;
  const origCy = (minY + maxY) / 2;
  const mirrored = cleanProfiles.map(pts =>
    pts.map(pt => ({ x: 2 * origCx - pt.x, y: pt.y }))
  );
  const mirPts = mirrored.flat();
  const mirMinX = mirPts.reduce((m, p) => Math.min(m, p.x), Infinity);
  const mirMaxX = mirPts.reduce((m, p) => Math.max(m, p.x), -Infinity);
  const mirMinY = mirPts.reduce((m, p) => Math.min(m, p.y), Infinity);
  const mirMaxY = mirPts.reduce((m, p) => Math.max(m, p.y), -Infinity);
  const dx = origCx - (mirMinX + mirMaxX) / 2;
  const dy = origCy - (mirMinY + mirMaxY) / 2;
  return mirrored.map((pts, i) => ({
    id: `__mirror_${i}`,
    type: 'polyline',
    vertices: pts.map(pt => ({ x: pt.x + dx, y: pt.y + dy, bulge: 0 })),
    closed: true,
  }));
}

// Apply mirror transform from op params. Supports new `mirror` string ('x'|'y'|'none')
// and old boolean `mirrorX` for backwards compatibility with saved project files.
function applyMirror(selected, p) {
  const mirror = p.mirror ?? (p.mirrorX ? 'x' : 'none');
  if (mirror === 'x') return mirrorEntitiesX(selected);
  if (mirror === 'y') return mirrorEntitiesY(selected);
  return selected;
}

// ── V-Carve ───────────────────────────────────────────────────────────────
// Geometry in, engine does the rest: see vcarveEngine.js.

// What a V-carve cuts: the inside of the selected shapes, or (carve: 'around') the
// board around them, so the shapes stand up. Returns { loops, open, note }.
function vcarveArea(op, entities, context) {
  const { loops, openPaths } = closedOutlines(getSelectedEntities(entities, op.selectedIds));
  const out = { loops, open: openPaths.length, note: null };
  if (op.params?.carve !== 'around' || !loops.length) return out;
  const sc = context?.stockConfig;
  if (!(sc?.width > 0) || !(sc?.length > 0)) return { ...out, loops: [], note: 'V-Carve: set the board size on the Stock tab first. Carving the background goes out to the edge of the board.' };
  const corners = stockCorners(sc), a = corners[0], b = corners[2], w = b.x - a.x, l = b.y - a.y;
  // A rectangle drawn the size of the board is just the old way of asking for this.
  const isBoard = pts => {
    const least = f => pts.reduce((m, q) => Math.min(m, f(q)), Infinity), near = (u, v) => Math.abs(u - v) < 0.02 * Math.max(w, l);
    const x0 = least(q => q.x), x1 = -least(q => -q.x), y0 = least(q => q.y), y1 = -least(q => -q.y);
    return near(x0, a.x) && near(x1, b.x) && near(y0, a.y) && near(y1, b.y) && regionArea(toRegion([pts])) > 0.98 * (x1 - x0) * (y1 - y0);
  };
  const shapes = toRegion(loops.filter(q => !isBoard(q)));
  // To the edge: the outline goes far enough outside the board that no slope is left on it.
  const { tan, depth } = vBit(op.params), grow = op.params.edgeBorder > 0 ? -op.params.edgeBorder : depth * tan + 0.5;
  if (w + 2 * grow <= 0 || l + 2 * grow <= 0) return { ...out, loops: [], note: 'V-Carve: the border is wider than the board.' };
  const board = toRegion([[{ x: a.x - grow, y: a.y - grow }, { x: b.x + grow, y: a.y - grow }, { x: b.x + grow, y: b.y + grow }, { x: a.x - grow, y: b.y + grow }]]);
  const over = regionArea(subtractRegion(shapes, toRegion([corners]))) > 0.5, framed = grow < 0 && regionArea(subtractRegion(shapes, board)) > 0.5;
  return { ...out, loops: subtractRegion(board, shapes).map(fromPath), note: over ? 'V-Carve: some of the shapes hang off the board. Check the size and position on the Stock tab.' : framed ? 'V-Carve: the border covers part of the design. Make the border narrower or the board bigger.' : null };
}

function generateVCarve(op, entities, context) {
  if (!op.selectedIds?.length) return { moves: [], warnings: ['Select entities before calculating V-Carve'] };
  const selected = getSelectedEntities(entities, op.selectedIds);
  if (!selected.length) return { moves: [], warnings: ['No entities found for selected IDs'] };
  const { loops, open, note } = vcarveArea(op, entities, context);
  if (note && !loops.length) return { moves: [], warnings: [note] };
  const result = flatTool(op.params) === 'endmill' ? vcarveWithEndmills(op, loops) : vcarveLoops(loops, op.params);
  if (note) result.warnings.unshift(note);
  if (open) result.warnings.push(`V-Carve: skipped ${open} open shape${open > 1 ? 's' : ''}. V-carving needs closed outlines.`);
  return result;
}

/** What clears the wide flat areas of a V-carve: 'vbit' | 'endmill' | 'none'. */
export const flatTool = p => p.flatTool ?? (p.clearFlats === false ? 'none' : 'vbit');

// V-bit for walls, corners and detail; end mills for the flat floor.
function vcarveWithEndmills(op, loops) {
  const p = op.params, { tan, tipR, depth, maxR } = vBit(p), warnings = [], mills = [];
  const topZ = p.topZ ?? 0, safeZ = p.safeZ ?? 25;
  const { bulkEndmill: be = {}, detailEndmill: de = {} } = p.passes || {};
  if (depth <= 0) return vcarveLoops(loops, p);
  const shapes = toRegion(loops), centersFor = d => insetRegion(shapes, d);
  const foot = depth * tan, floor = centersFor(foot);
  const { endmill, coveredSoFar } = endmillPasses({ centersFor, foot, floor, depth, topZ, safeZ, climb: p.climb, warnings, subToolpaths: mills, wallStock: 0.05 });
  if (regionArea(centersFor(maxR)) > 0.01) {
    endmill(be, 'Bulk Endmill', '#4499ff', 'bulkEndmill', 6.35, 762);
    endmill({ ...de, enabled: de.enabled === true }, 'Detail Endmill', '#44ff88', 'detailEndmill', 3.175, 508);
  } else warnings.push('V-Carve: nothing here is too wide for the V-bit, so the end mills have nothing to do.');

  const smallest = de.enabled === true ? de.diameter || 3.175 : be.diameter || 6.35;

  // Spots the end mills can't get into are left for the V-bit. Its tip is thin, so
  // it takes close passes there (ridges under 0.15 mm) unless there is a lot to cover.
  const covered = coveredSoFar();
  const wide = Math.max(0.05, p.flatStepover ?? 0.5), fine = Math.min(wide, Math.max(0.05, 2 * (tipR + 0.15 * tan)));
  const left = (r, extra) => {
    const need = intersectRegion(covered.length ? subtractRegion(floor, covered) : floor, centersFor(maxR + r * 0.9 + extra));
    return insetRegion(insetRegion(need, 0.03), -0.03); // drop hairline slivers
  };
  const step = Math.min(wide, Math.max(fine, regionArea(left(fine / 2, 0)) / 4000));
  const rings = ringPasses(centersNear(centersFor(maxR), left(step / 2, 0), step / 2), step, p.climb).map(q => q.pts).filter(q => q.length > 1);
  const ridge = Math.max(0, step / 2 - tipR) / tan;
  if (rings.length && ridge > 0.2) warnings.push(`V-Carve: the end mill can't reach a good part of the flat area, so the V-bit clears it and leaves ridges about ${ridge.toFixed(2)} mm (${(ridge / 25.4).toFixed(3)}in) high. Add a smaller end mill.`);

  const v = vcarveLoops(loops, p, { rings, step, until: mills.length ? foot + smallest / 2 : Infinity });
  warnings.push(...v.warnings);
  if (!mills.length) return { moves: v.moves, warnings };
  const vPass = { name: 'V-Bit', color: '#ff8844', toolKey: op.toolId ?? 'vbit', toolDesc: `V-bit ${+(2 * (p.halfAngle ?? 15)).toFixed(2)} deg`, rpm: p.spindleRpm || 18000, moves: v.moves };
  const subToolpaths = (p.flatFirst === 'endmill' ? [...mills, vPass] : [vPass, ...mills]).filter(q => q.moves.length);
  return { moves: subToolpaths.flatMap(q => q.moves), subToolpaths, warnings };
}

// ── Corner Lift diagnostic ──────────────────────────────────────────────────
// For each sharp concave corner, walks the angle bisector inward from the tip
// and computes V-bit depth at each step.  Nearby corners (same serif) are
// merged into a single Y-branch path so their walks don't cross.

function _cornerLiftPaths(op, entities) {
  const p = op.params;
  const halfAngleDeg  = Math.max(1, Math.min(89, p.halfAngle ?? 15));
  const tanAngle      = Math.tan(halfAngleDeg * Math.PI / 180);
  const tipRadius     = (p.tipDiameter ?? 0) / 2;
  const topZ          = p.topZ ?? 0;
  const maxDepth      = Math.abs(p.maxDepth ?? 15);
  const cornerThresh  = p.cornerAngle ?? 110;
  const stepSize      = 0.1;
  const minSegLen     = 0.5;
  const clusterRadius = 10.0; // corners within this distance share a Y-branch

  if (!op.selectedIds?.length) return [];
  const selected = getSelectedEntities(entities, op.selectedIds);
  if (!selected.length) return [];
  const allProfiles = buildPocketProfiles(selected);
  if (!allProfiles.length) return [];

  const ptSegDist = (px, py, ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx*dx + dy*dy;
    if (len2 < 1e-20) return Math.hypot(px-ax, py-ay);
    const t = Math.max(0, Math.min(1, ((px-ax)*dx + (py-ay)*dy) / len2));
    return Math.hypot(px - (ax + t*dx), py - (ay + t*dy));
  };

  // Returns clusters: [{ paths: [{x,y,z},...], type: 'single'|'y-branch' }]
  const clusters = [];
  console.log('[cornerlift] profiles found:', allProfiles.length);

  for (const profile of allProfiles) {
    const boundary = stripClose([...profile]);
    const nb = boundary.length;
    if (nb < 3) continue;

    const cw = isClockwise(boundary);
    console.log('[cornerlift] profile: vertices=', nb, 'isClockwise=', cw,
      'polygonArea=', polygonArea(boundary).toFixed(3));

    const stopDist = maxDepth * tanAngle + tipRadius + 1.0;

    // ── Pass 1: find qualifying corners — position + bisector direction only,
    //           no walk generated yet.  Clustering must happen before walking so
    //           paired corners can use each other's position for stopping. ─────
    const candidates = []; // { idx, cur:{x,y}, dx, dy }

    for (let i = 0; i < nb; i++) {
      const prv = boundary[(i - 1 + nb) % nb];
      const cur = boundary[i];
      const nxt = boundary[(i + 1) % nb];

      // Incoming direction: from cur back toward the previous segment.
      // If the incoming segment is an arc, use its true tangent at cur (negated
      // to point backward) instead of the chord to prv, which may be very short.
      let ax, ay, la;
      if (cur._arcTangentIn) {
        ax = -cur._arcTangentIn.dx;
        ay = -cur._arcTangentIn.dy;
        la = 1; // unit vector — bypass the minSegLen chord-length check
      } else {
        ax = prv.x - cur.x; ay = prv.y - cur.y;
        la = Math.hypot(ax, ay);
        if (la < minSegLen) continue;
      }

      // Outgoing direction: from cur toward the next segment.
      // Same logic for arc starts.
      let bx, by, lb;
      if (cur._arcTangentOut) {
        bx = cur._arcTangentOut.dx;
        by = cur._arcTangentOut.dy;
        lb = 1;
      } else {
        bx = nxt.x - cur.x; by = nxt.y - cur.y;
        lb = Math.hypot(bx, by);
        if (lb < minSegLen) continue;
      }

      const cross = ax * by - ay * bx;
      const isConcave = cw ? (cross > 0) : (cross < 0);

      const cosA = Math.max(-1, Math.min(1, (ax*bx + ay*by) / (la*lb)));
      const wedgeAngle = Math.acos(cosA) * 180 / Math.PI;

      const verdict = !isConcave ? 'skip(convex)'
        : wedgeAngle > cornerThresh ? `skip(angle>${cornerThresh}°)` : 'LIFT';
      console.log('[cornerlift] v#' + i,
        `(${cur.x.toFixed(3)},${cur.y.toFixed(3)})`,
        isConcave ? 'CONCAVE' : 'convex',
        `wedge=${wedgeAngle.toFixed(1)}°  cross=${cross.toFixed(4)}  → ${verdict}`);

      if (!isConcave || wedgeAngle > cornerThresh) continue;

      const biX = ax/la + bx/lb, biY = ay/la + by/lb;
      const biL = Math.hypot(biX, biY);
      if (biL < 1e-9) continue;

      let dx = -biX/biL, dy = -biY/biL;
      if (!pointInPolygon({ x: cur.x + dx * 0.5, y: cur.y + dy * 0.5 }, boundary)) {
        dx = -dx; dy = -dy;
      }

      candidates.push({ idx: i, cur: { x: cur.x, y: cur.y }, dx, dy });
    }

    // ── Pass 2: cluster candidates within clusterRadius ────────────────────
    const used = new Set();
    const clusterGroups = [];
    for (let a = 0; a < candidates.length; a++) {
      if (used.has(a)) continue;
      used.add(a);
      const group = [candidates[a]];
      for (let b = a + 1; b < candidates.length; b++) {
        if (used.has(b)) continue;
        if (Math.hypot(candidates[a].cur.x - candidates[b].cur.x,
            candidates[a].cur.y - candidates[b].cur.y) < clusterRadius) {
          group.push(candidates[b]);
          used.add(b);
        }
      }
      clusterGroups.push(group);
    }

    // ── Pass 3: generate walks with cluster-appropriate stopping ───────────
    //
    // Single corner: stop when wallDist peaks (crossed the stroke medial axis).
    //
    // Paired corners (same serif): each arm stops at the PERPENDICULAR BISECTOR
    // Single-corner walk: follow bisector direction, stop when wallDist peaks.
    const makeWalkSingle = (cand, boundary, nb) => {
      const path = [];
      let px = cand.cur.x, py = cand.cur.y;
      let peakWallDist = 0;
      for (let step = 0; step <= 200; step++) {
        let wallDist = Infinity;
        for (let j = 0; j < nb; j++) {
          const d = ptSegDist(px, py,
            boundary[j].x, boundary[j].y,
            boundary[(j+1)%nb].x, boundary[(j+1)%nb].y);
          if (d < wallDist) wallDist = d;
        }
        if (wallDist > peakWallDist) peakWallDist = wallDist;
        if (step > 3 && wallDist < peakWallDist - stepSize) break;
        const z = topZ - Math.max(0, Math.min(maxDepth, (wallDist - tipRadius) / tanAngle));
        path.push({ x: px, y: py, z });
        if (wallDist >= stopDist) break;
        px += cand.dx * stepSize;
        py += cand.dy * stepSize;
      }
      return path;
    };

    // Paired-corner walk: straight line from corner tip to junction.
    // The junction is pre-computed so both arms share exactly the same endpoint.
    const makeWalkToJunction = (cand, jx, jy, jz, boundary, nb) => {
      const path = [];
      const totalDist = Math.hypot(jx - cand.cur.x, jy - cand.cur.y);
      if (totalDist < stepSize) return path;
      const dirX = (jx - cand.cur.x) / totalDist;
      const dirY = (jy - cand.cur.y) / totalDist;
      const numSteps = Math.ceil(totalDist / stepSize);
      for (let step = 0; step <= numSteps; step++) {
        const t = Math.min(step * stepSize, totalDist);
        const px = cand.cur.x + dirX * t;
        const py = cand.cur.y + dirY * t;
        let wallDist = Infinity;
        for (let j = 0; j < nb; j++) {
          const d = ptSegDist(px, py,
            boundary[j].x, boundary[j].y,
            boundary[(j+1)%nb].x, boundary[(j+1)%nb].y);
          if (d < wallDist) wallDist = d;
        }
        const z = topZ - Math.max(0, Math.min(maxDepth, (wallDist - tipRadius) / tanAngle));
        path.push({ x: px, y: py, z });
      }
      // Snap last point to exact junction so both arms share the same coordinate.
      if (path.length > 0) path[path.length - 1] = { x: jx, y: jy, z: jz };
      return path;
    };

    for (const group of clusterGroups) {
      const isPaired = group.length >= 2;
      // For clusters > 2, keep the two with the most separation (widest serif).
      if (group.length > 2) {
        group.sort((a, b) => {
          const dA = Math.hypot(a.cur.x - group[0].cur.x, a.cur.y - group[0].cur.y);
          const dB = Math.hypot(b.cur.x - group[0].cur.x, b.cur.y - group[0].cur.y);
          return dB - dA;
        });
        group.splice(2);
      }

      const paths = [];

      if (!isPaired) {
        const path = makeWalkSingle(group[0], boundary, nb);
        if (path.length >= 2) {
          console.log('[cornerlift] single v#' + group[0].idx + ' steps=' + path.length,
            `tip-z=${path[0].z.toFixed(3)} end-z=${path[path.length-1].z.toFixed(3)}`);
          paths.push(path);
        }
      } else {
        const ca = group[0], cb = group[1];

        // Find junction = intersection of bisector rays from ca and cb.
        // Ray from ca: P = ca.cur + t * (ca.dx, ca.dy)
        // Ray from cb: P = cb.cur + s * (cb.dx, cb.dy)
        // Solving: t*ca.dx - s*cb.dx = ex,  t*ca.dy - s*cb.dy = ey
        // det = ca.dy*cb.dx - ca.dx*cb.dy,  t = (cb.dx*ey - cb.dy*ex) / det
        const ex = cb.cur.x - ca.cur.x, ey = cb.cur.y - ca.cur.y;
        const det = ca.dy * cb.dx - ca.dx * cb.dy;
        const midX = (ca.cur.x + cb.cur.x) / 2;
        const midY = (ca.cur.y + cb.cur.y) / 2;

        let jx = midX, jy = midY;
        if (Math.abs(det) > 1e-6) {
          const t = (cb.dx * ey - cb.dy * ex) / det;
          if (t > 0 && t < 40) {
            jx = ca.cur.x + t * ca.dx;
            jy = ca.cur.y + t * ca.dy;
          }
          // t <= 0 means rays diverge — fall back to midpoint M.
        }

        // Compute junction Z from wallDist at junction point.
        let jWallDist = Infinity;
        for (let j = 0; j < nb; j++) {
          const d = ptSegDist(jx, jy,
            boundary[j].x, boundary[j].y,
            boundary[(j+1)%nb].x, boundary[(j+1)%nb].y);
          if (d < jWallDist) jWallDist = d;
        }
        const jz = topZ - Math.max(0, Math.min(maxDepth, (jWallDist - tipRadius) / tanAngle));

        console.log('[cornerlift] Y-branch v#' + ca.idx + ' + v#' + cb.idx,
          `det=${det.toFixed(4)} junc=(${jx.toFixed(3)},${jy.toFixed(3)},${jz.toFixed(3)})`);

        for (const cand of [ca, cb]) {
          const path = makeWalkToJunction(cand, jx, jy, jz, boundary, nb);
          if (path.length >= 2) {
            console.log('[cornerlift] → v#' + cand.idx + ' steps=' + path.length,
              `tip-z=${path[0].z.toFixed(3)} junc-z=${path[path.length-1].z.toFixed(3)}`);
            paths.push(path);
          }
        }
      }

      if (paths.length === 0) continue;
      clusters.push({ paths, type: isPaired && paths.length === 2 ? 'y-branch' : 'single' });
    }
  }

  return clusters;
}

export function computeCornerLiftPolylines(op, entities) {
  // Each cluster contributes one polyline per arm so the canvas shows the full Y.
  return _cornerLiftPaths(op, entities)
    .flatMap(({ paths }) => paths.map(path => path.map(pt => ({ x: pt.x, y: pt.y }))));
}

function generateCornerLift(op, entities, context = {}) {
  const moves = [], warnings = [];
  const p = op.params;
  const safeZ      = p.safeZ ?? 25;
  const feedRate   = p.feedRate ?? 1500;
  const plungeRate = p.plungeRate ?? 300;

  const clusters = _cornerLiftPaths(op, entities);
  if (clusters.length === 0) {
    warnings.push('No sharp corners found — try raising the Corner Angle threshold');
    return { moves, warnings };
  }

  for (const { paths, type } of clusters) {
    if (type === 'single') {
      const [path] = paths;
      moves.push({ type: 'rapid', z: safeZ });
      moves.push({ type: 'rapid', x: path[0].x, y: path[0].y, z: safeZ });
      moves.push({ type: 'feed',  x: path[0].x, y: path[0].y, z: path[0].z, f: plungeRate });
      for (let i = 1; i < path.length; i++)
        moves.push({ type: 'feed', x: path[i].x, y: path[i].y, z: path[i].z, f: feedRate });
      moves.push({ type: 'rapid', z: safeZ });
    } else {
      // Y-branch: enter at corner1 tip, deepen along arm1 to junction,
      // bridge to arm2 junction, then rise along arm2 reversed to corner2 tip.
      const [path1, path2] = paths;
      const j1 = path1[path1.length - 1];
      const j2 = path2[path2.length - 1];
      moves.push({ type: 'rapid', z: safeZ });
      moves.push({ type: 'rapid', x: path1[0].x, y: path1[0].y, z: safeZ });
      moves.push({ type: 'feed',  x: path1[0].x, y: path1[0].y, z: path1[0].z, f: plungeRate });
      for (let i = 1; i < path1.length; i++)
        moves.push({ type: 'feed', x: path1[i].x, y: path1[i].y, z: path1[i].z, f: feedRate });
      // Bridge between the two arm endpoints (negligible for symmetric serifs).
      if (Math.hypot(j1.x - j2.x, j1.y - j2.y) > 0.01)
        moves.push({ type: 'feed', x: j2.x, y: j2.y, z: Math.min(j1.z, j2.z), f: feedRate });
      // Rise along arm2 reversed toward corner2 tip.
      for (let i = path2.length - 2; i >= 0; i--)
        moves.push({ type: 'feed', x: path2[i].x, y: path2[i].y, z: path2[i].z, f: feedRate });
      moves.push({ type: 'rapid', z: safeZ });
    }
  }

  return { moves, warnings };
}

// ── Tapered Pocket / Tapered Plug (inlay) ───────────────────────────────────
//
// A wedge-fit inlay cut with one tapered bit:
//   Pocket: the wall is exactly on the line at the surface and tapers in.
//   Plug:   the wall is exactly on the line at the "line depth", a set distance
//           below the surface. Above that the plug is a little smaller than the
//           line, below it a little bigger. Flipped over, it drops into the
//           pocket by the line depth and then wedges.
//
//   line depth = plug depth − saw gap − press depth
//   press depth = interference per side / tan(angle): how far the plug stands
//                 proud before it is pressed home
//   saw gap     = extra plug height left above the board for sawing it off
//
// Passes, in cutting order. Taper Contour goes first, while there is still solid
// wood behind every wall: cut it after clearing and small parts break off. It
// rises into every sharp corner. Taper Cleanup (same bit) takes only the floor
// the end mills can't reach. Then the Bulk and Detail end mills clear the rest,
// staying off the tapered wall. Depth per pass 0 = full depth in one pass.
//
// `angle` in the pass settings is the INCLUDED angle (twice the per-side one).

// Bit shape. A ball tip is tangent to the taper, so up the flank the bit is a
// little thinner than "tip radius plus taper"; tEff is that corrected radius.
function taperBit(pass) {
  const a = Math.max(0.5, (pass.angle || 10) / 2) * Math.PI / 180;
  const tipR = Math.max(0, (pass.tipDia ?? 0.5) / 2), tan = Math.tan(a);
  const ball = pass.ballTip !== false;
  return { a, tan, tipR, ball, tEff: ball ? tipR * (1 - Math.sin(a)) / Math.cos(a) : tipR };
}

function generateTaperedPocket(op, entities, context = {}) {
  return generateTapered(op, entities, context, (op.params.cutSide ?? 'inside') === 'outside');
}

function generateTaperedPlug(op, entities, context = {}) {
  return generateTapered(op, entities, context, (op.params.cutSide ?? 'outside') === 'outside');
}

// Closed and open shapes an operation cuts, as drawn on its own stock (a plug's
// are mirrored). For Cut Preview.
export function previewOutlines(op, entities) {
  if (op.type === 'text') return (op.params.textContoursRel || []).flat().map(c => [...c, c[0]].map(q => ({ x: q.x + (op.params.textX || 0), y: q.y + (op.params.textY || 0) })));
  if (!op.selectedIds?.length) return [];
  let selected = getSelectedEntities(entities, op.selectedIds);
  if (op.type === 'taperedpocket' || op.type === 'taperedplug') selected = applyMirror(selected, op.params);
  const { loops, openPaths } = closedOutlines(selected);
  return [...loops.map(l => [...l, l[0]]), ...openPaths];
}

// The heights that decide how a plug fits. Shared with the settings panel.
export function plugFit(p) {
  const tc = p.passes?.taperContour ?? p.passes?.taperCleanup ?? {};
  const { tan } = taperBit(tc);
  const depth = Math.abs(p.pocketDepth || 5);
  const sawGap = p.sawGap ?? (p.linkedOpId ? (p.plugHeightOffset ?? 1.905) : 0);
  const interference = Math.max(0, p.fitTolerance ?? 0.127);
  const press = interference / tan;
  return { depth, sawGap, interference, press, lineDepth: depth - sawGap - press };
}

// Clears a flat floor at `depth` with end mills, biggest first; each one only cuts
// what the ones before left. centersFor(d) = where a tool's center may be to stay d
// from the drawn line, foot = how far the finished wall's foot is from that line,
// floor = the flat area. Adds to subToolpaths and warnings.
function endmillPasses({ centersFor, foot, floor, depth, topZ, safeZ, climb, warnings, subToolpaths, wallStock = 0.254 }) {
  let covered = [];
  const endmill = (pass, name, color, key, dia, prevDia) => {
    if (pass.enabled === false) return;
    const r = (pass.diameter || dia) / 2, moves = [];
    const centers = centersFor(r + foot + (pass.wallStock ?? wallStock));
    // Only cut what an earlier tool left.
    let done = covered;
    if (pass.restMachining && pass.prevDiameter > 0 && !covered.length) {
      const pr = pass.prevDiameter / 2;
      done = sweptRegion(centersFor(pr + foot + 0.254), pr);
    }
    const reachable = intersectRegion(sweptRegion(centers, r), floor);
    const passes = ringPasses(done.length ? centersNear(centers, insetRegion(subtractRegion(reachable, done), 0.02), r) : centers, r * 2 * 0.45, climb);
    const step = (pass.depthPerPass ?? (pass.diameter || dia)) || depth;
    if (Math.min(step, depth) > r * 2 * 5) warnings.push(`${name}: ${(Math.min(step, depth) / 25.4).toFixed(3)}in in one pass is ${(Math.min(step, depth) / r / 2).toFixed(1)} times the width of this bit. Set a smaller Depth/Pass if it is too much for it.`);
    emitPasses(moves, passes, centers, { levels: buildZPasses(topZ, depth, step), topZ, safeZ, feed: pass.feed || prevDia, plunge: pass.plunge || 300, toolR: r, entry: pass.leadInStyle === 'helical' ? 'helical' : pass.leadInStyle || 'plunge', helixR: pass.leadInArcRadius || r * 0.5, open: covered.length ? insetRegion(covered, r + 0.02) : [] });
    if (!moves.length && covered.length) return; // the bigger tool got it all
    if (!moves.length) { warnings.push(`${name}: nothing to cut (too narrow for ⌀${(r * 2).toFixed(2)}mm, or already cleared)`); return; }
    covered = covered.length ? toUnion(covered, reachable) : reachable;
    subToolpaths.push({ name, color, toolKey: pass.toolId ?? key, toolDesc: `Endmill dia ${(r * 2).toFixed(3)}mm`, rpm: pass.rpm || 18000, moves });
  };
  return { endmill, coveredSoFar: () => covered };
}

function generateTapered(op, entities, context, boss) {
  const p = op.params, warnings = [], label = boss ? 'Tapered Plug' : 'Tapered Pocket';
  const fail = w => ({ moves: [], subToolpaths: [], warnings: [w] });
  if (!op.selectedIds?.length) return fail(`Select specific entities before calculating ${label}`);
  let selected = getSelectedEntities(entities, op.selectedIds);
  if (!selected.length) return fail('No entities found for selected IDs');
  selected = applyMirror(selected, p);
  const { loops, openPaths } = closedOutlines(selected);
  if (!loops.length) return fail(`${label}: no closed shapes selected`);
  if (openPaths.length) warnings.push(`${label}: ignored ${openPaths.length} open line${openPaths.length > 1 ? 's' : ''}`);

  const topZ = p.topZ ?? 0, safeZ = p.safeZ ?? 10, depth = Math.abs(p.pocketDepth || 5);
  const { taperContour: tc = {}, taperCleanup: tk = {}, detailEndmill: de = {}, bulkEndmill: be = {} } = p.passes || {};
  const bit = taperBit(tc.enabled !== false ? tc : tk);
  const lineDepth = boss ? plugFit(p).lineDepth : 0;
  if (boss && lineDepth <= 0) return fail('Tapered Plug: the plug is too shallow for this fit. Reduce the press depth or saw gap, or cut deeper.');

  // The bit must still be cutting, not rubbing its shank, at the surface.
  for (const pass of [tc, tk]) if (pass.enabled !== false && pass.bitDia > 0) {
    const b = taperBit(pass), needed = 2 * (b.tEff + depth * b.tan);
    if (needed > pass.bitDia + 0.02) return fail(`${label}: at ${(depth / 25.4).toFixed(3)}in deep this bit has to be at least ${(needed / 25.4).toFixed(3)}in wide, but it is ${(pass.bitDia / 25.4).toFixed(3)}in. The shank would rub. Use a wider bit or cut shallower.`);
  }

  // How far the finished wall's foot is from the drawn line, on the cut side.
  const foot = (depth - lineDepth) * bit.tan;
  const shapes = toRegion(loops);
  let bound = null, around = null;
  if (boss) {
    const b = getEntityBounds(selected);
    if (p.stockW > 0 || p.stockH > 0) {
      const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
      const hw = (p.stockW > 0 ? p.stockW : (b.maxX - b.minX) * 3) / 2, hh = (p.stockH > 0 ? p.stockH : (b.maxY - b.minY) * 3) / 2;
      bound = [{ x: cx - hw, y: cy - hh }, { x: cx + hw, y: cy - hh }, { x: cx + hw, y: cy + hh }, { x: cx - hw, y: cy + hh }];
    } else bound = getStockBoundary(context, op, context.allEntities);
    // Always clear all the way round the design, even if it hangs off the stock.
    const m = 3 * Math.max(be.enabled !== false ? be.diameter || 6.35 : 0, 6.35);
    around = [{ x: b.minX - m, y: b.minY - m }, { x: b.maxX + m, y: b.minY - m }, { x: b.maxX + m, y: b.maxY + m }, { x: b.minX - m, y: b.maxY + m }];
    if (!bound) bound = around;
    else if (![[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].every(([x, y]) => pointInPolygon({ x, y }, bound))) {
      warnings.push('The plug design is not fully inside the stock. Check the stock size and position.');
    }
  }
  const outer = boss ? toUnion(toRegion([bound]), toRegion([around])) : null;
  // Where the center of a tool may go to stay d away from the drawn line.
  const centersFor = d => (boss ? subtractRegion(outer, insetRegion(shapes, -d)) : insetRegion(shapes, d));

  const floor = centersFor(foot);
  const subToolpaths = [];
  const { endmill, coveredSoFar } = endmillPasses({ centersFor, foot, floor, depth, topZ, safeZ, climb: p.climb, warnings, subToolpaths });
  endmill(be, 'Bulk Endmill', '#4499ff', 'bulkEndmill', 6.35, 1500);
  endmill(de, 'Detail Endmill', '#44ff88', 'detailEndmill', 1.5875, 800);

  // The tapered bit's own path: walls at full depth, rising into corners.
  const cuts = taperPaths(loops, { boss, depth, lineDepth, bit });
  const bitDesc = pass => `Taper bit tip dia ${pass.tipDia ?? 0.5}mm, ${+((pass.angle || 10) / 2).toFixed(2)} deg per side`;
  // `from` = depth already cut. The bit is in solid wood here, so it eases in: from
  // the shallow end of a corner if the path has one, else sloping down along the wall.
  const run = (moves, pts, pass, from = 0) => {
    const loop = pts.length > 3 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-6;
    const deep = Math.max(...pts.map(q => q.d)), slow = pass.plunge || 300, fast = pass.feed || 1000;
    if (loop) {
      let k = 0;
      pts.forEach((q, n) => { if (q.d < pts[k].d) k = n; });
      if (pts[k].d < from + (deep - from) * 0.25) pts = [...pts.slice(k, -1), ...pts.slice(0, k), pts[k]];
      else if (deep - pts[0].d < 1e-6) {
        const need = (deep - from) / Math.tan(10 * Math.PI / 180), lead = [];
        let gone = 0;
        for (let n = 0; gone < need && n < 100000; n = (n + 1) % (pts.length - 1)) {
          const a = pts[n], b = pts[n + 1], l = Math.hypot(b.x - a.x, b.y - a.y), t = Math.min(1, (need - gone) / (l || 1));
          if (!lead.length) lead.push({ x: a.x, y: a.y, d: from });
          gone += l * t;
          lead.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, d: Math.min(b.d, from + (deep - from) * gone / need), slow: true });
          // At depth: go all the way round from here.
          if (gone >= need - 1e-9) lead.push(...(t < 1 ? [b] : []), ...pts.slice(n + 2), ...pts.slice(1, n + 1), ...(t < 1 ? [{ ...lead[lead.length - 1], slow: false }] : [pts[n + 1]]));
        }
        pts = lead;
      }
    } else if (pts[pts.length - 1].d < pts[0].d - 1e-6) pts = [...pts].reverse();
    moves.push({ type: 'rapid', x: pts[0].x, y: pts[0].y, z: safeZ });
    moves.push({ type: 'feed', x: pts[0].x, y: pts[0].y, z: topZ - pts[0].d, f: slow });
    for (let n = 1; n < pts.length; n++) moves.push({ type: 'feed', x: pts[n].x, y: pts[n].y, z: topZ - pts[n].d, f: pts[n].slow || pts[n].d > pts[n - 1].d + 1e-6 ? slow : fast });
    const l = pts[pts.length - 1];
    moves.push({ type: 'rapid', x: l.x, y: l.y, z: safeZ });
  };
  // The same path held at a shallower level, leaving out what is already cut.
  const atLevel = (pts, d, done) => {
    const runs = [];
    let cur = [];
    for (let i = 0; i < pts.length; i++) {
      const deep = Math.max(pts[i].d, pts[i - 1]?.d ?? 0, pts[i + 1]?.d ?? 0) > done + 0.01;
      if (deep) cur.push({ ...pts[i], d: Math.min(pts[i].d, d) });
      else { if (cur.length > 1) runs.push(cur); cur = []; }
    }
    if (cur.length > 1 || (pts.length === 1 && cur.length)) runs.push(cur);
    return runs;
  };
  const steps = step => buildZPasses(0, depth, step > 0 ? Math.max(step, 0.05) : depth).map(z => -z);

  if (tk.enabled !== false) {
    const moves = [], tip = taperBit(tk), leave = Math.max(0, tk.wallStock ?? 0.127);
    const flat = tip.tipR > 0 ? tip.tipR : 0.1; // floor width one trip really clears, each side
    // With no end mill in this operation, go by the bit that did (or will do) the clearing.
    const restDia = tk.prevDiameter ?? 1.5875;
    const covered = coveredSoFar();
    let cleared = covered;
    if (be.enabled === false && de.enabled === false) {
      if (restDia > 0) {
        cleared = sweptRegion(centersFor(restDia / 2 + foot + 0.254), restDia / 2);
        warnings.push(`No end mill is turned on, so the open floor is not cut. Taper Cleanup only takes what a ${(restDia / 25.4).toFixed(4)}in (${restDia.toFixed(2)}mm) bit can't reach.`);
      } else warnings.push('No end mill is turned on, so the tapered bit clears the whole floor. That is slow and hard on the bit.');
    }
    // Keep the bit's flank off the finished wall, even if it is a wider taper than the contour bit.
    const wall = foot + leave + tip.tEff + Math.max(0, depth * (tip.tan - bit.tan));
    const centers = centersFor(wall);
    let need = intersectRegion(sweptRegion(centers, flat), cleared.length ? subtractRegion(floor, cleared) : floor);
    // The contour's own trip clears a strip along the wall.
    if (tc.enabled !== false) need = intersectRegion(need, centersFor(foot + bit.tEff + bit.tipR * 0.9));
    need = insetRegion(insetRegion(need, 0.03), -0.03); // drop hairline slivers
    emitPasses(moves, ringPasses(centersNear(centers, need, flat), flat, p.climb).map(q => ({ ...q, pts: thin(q.pts, 0.01) })), centers, { levels: steps(tk.depthPerPass ?? 3.175).map(d => topZ - d), topZ, safeZ, feed: tk.feed || 1000, plunge: tk.plunge || 300, toolR: Math.max(flat, 0.3), entry: 'ramp', ramp: 5 });
    if (moves.length) subToolpaths.push({ name: 'Taper Cleanup', color: '#ffcc44', toolKey: tk.toolId ?? 'taper', toolDesc: bitDesc(tk), rpm: tk.rpm || 24000, moves });
    else warnings.push('Taper Cleanup: nothing left to clean up, so it was skipped.');
  }
  if (tc.enabled !== false) {
    const moves = [];
    let done = 0;
    for (const d of steps(tc.depthPerPass)) { for (const c of cuts) for (const r of atLevel(c, d, done)) run(moves, r, tc, done); done = d; }
    subToolpaths.push({ name: 'Taper Contour', color: '#ff8844', toolKey: tc.toolId ?? 'taper', toolDesc: bitDesc(tc), rpm: tc.rpm || 24000, moves });
  }

  // Parts of the design too thin for the bit to reach full depth.
  const minWidth = 2 * (depth * bit.tan + bit.tEff);
  if (!boss) {
    const full = insetRegion(shapes, minWidth / 2);
    const thin = regionArea(subtractRegion(shapes, insetRegion(full, -minWidth * 1.5)));
    if (thin > minWidth * minWidth) warnings.push(`Parts of this design are narrower than ${minWidth.toFixed(2)}mm, where this bit can't reach full depth. The plug may bottom out there.`);
  }
  if (boss && p.boundaryEnabled && p.boundaryOffset > 0) boundaryCut(subToolpaths, shapes, { p, be, de, depth, topZ, safeZ });
  const order = ['Taper Contour', 'Taper Cleanup', 'Bulk Endmill', 'Detail Endmill', 'Boundary Cut'];
  subToolpaths.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  return { moves: subToolpaths.flatMap(s => s.moves), subToolpaths, warnings };
}

// Tool centers that can touch `need`. Rings are only worked out here: over a
// whole plug blank they take minutes with a tip-sized stepover.
const centersNear = (centers, need, r) => (need.length ? intersectRegion(centers, insetRegion(need, -r * 0.98)) : []);

const toUnion = (a, b) => insetRegion(insetRegion([...a, ...b], -0.001), 0.001);

// Cuts the finished plug blank loose, a set distance outside the design.
function boundaryCut(subToolpaths, shapes, { p, be, de, depth, topZ, safeZ }) {
  const em = be.enabled !== false && be.diameter > 0 ? be : de;
  const r = (em.diameter || 6.35) / 2, moves = [];
  // Growing by the offset fills gaps between letters; holes don't matter here.
  const rings = insetRegion(shapes, -(p.boundaryOffset + r)).map(fromPath).filter(q => !isClockwise(q));
  for (const pts of rings) {
    const path = measured(p.climb === false ? pts : pts.reverse(), true), a = path.at(0);
    let prev = topZ;
    moves.push({ type: 'rapid', x: a.x, y: a.y, z: safeZ });
    for (const z of buildZPasses(topZ, depth, em.depthPerPass || em.diameter || 6.35)) { cutPath(moves, path, 0, z, prev, { feed: em.feed || 1500, plunge: em.plunge || 500 }); prev = z; }
    moves.push({ type: 'rapid', x: a.x, y: a.y, z: safeZ });
  }
  if (moves.length) subToolpaths.push({ name: 'Boundary Cut', color: '#cc44ff', toolKey: em.toolId ?? 'bulkEndmill', toolDesc: `Endmill dia ${(r * 2).toFixed(3)}mm`, rpm: em.rpm || 18000, moves });
}

// Paths for the tapered bit as [{x, y, d}], d = depth below the top.
function taperPaths(loops, { boss, depth, lineDepth, bit }) {
  const { tan, tipR, tEff, ball, a } = bit;
  const wallR = tEff + (depth - lineDepth) * tan; // center to drawn line at full depth
  // Depth that just touches a wall r away.
  const depthAt = r => {
    let d;
    if (!boss && ball && r < tipR * Math.cos(a)) d = tipR - Math.sqrt(Math.max(0, tipR * tipR - r * r));
    else d = lineDepth + (r - tEff) / tan;
    return Math.max(0, Math.min(depth, d));
  };
  // For a plug the "material removed" is everything outside the shape, out to
  // a fence far enough away not to matter.
  let all = loops, fence = null;
  if (boss) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const l of loops) for (const q of l) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
    const m = wallR * 5 + 5;
    fence = { x0: x0 - m, y0: y0 - m, x1: x1 + m, y1: y1 + m };
    all = [[{ x: fence.x0, y: fence.y0 }, { x: fence.x1, y: fence.y0 }, { x: fence.x1, y: fence.y1 }, { x: fence.x0, y: fence.y1 }], ...loops];
  }
  const nearFence = q => fence && Math.min(q.x - fence.x0, fence.x1 - q.x, q.y - fence.y0, fence.y1 - q.y) < wallR * 2;

  const rings = insetRegion(toRegion(all), wallR).map(fromPath).filter(r => !nearFence(r[0]))
    .map(r => r.map(q => ({ x: q.x, y: q.y, d: depth })));
  let { nodes } = buildCenterline(all);
  if (fence) {
    nodes = nodes.filter(n => !nearFence(n));
    const keep = new Set(nodes);
    for (const n of nodes) for (const m of [...n.adj]) if (!keep.has(m)) n.adj.delete(m);
  }
  const lo = Math.max(0, boss ? tEff - lineDepth * tan : ball ? 0 : tipR);
  const lines = routeGraph(trimGraph(nodes, lo, wallR, false).filter(n => n.adj.size || n.dot), 40, 0.002).map(pts => {
    const out = [];
    pts.forEach((q, i) => {
      const b = pts[i - 1];
      // The round tip makes depth curve near the surface; add points there.
      if (b && Math.min(b.r, q.r) < tipR) for (let k = 1; k < 6; k++) { const t = k / 6, r = b.r + (q.r - b.r) * t; out.push({ x: b.x + (q.x - b.x) * t, y: b.y + (q.y - b.y) * t, d: depthAt(r) }); }
      out.push({ x: q.x, y: q.y, d: depthAt(q.r) });
    });
    return out;
  });

  // Run corner branches out and back from the wall pass they start on, so the
  // bit doesn't lift for every corner.
  const loose = [];
  for (const line of lines) {
    const ends = [line, [...line].reverse()].filter(l => l[0].d > depth - 1e-3 && l[l.length - 1].d < depth - 1e-3);
    let hit = null;
    if (ends.length === 1) for (const ring of rings) for (let i = 0; i < ring.length; i++) {
      const d = Math.hypot(ring[i].x - ends[0][0].x, ring[i].y - ends[0][0].y);
      if (d < 0.05 && ring[i].d > depth - 1e-9 && (!hit || d < hit.d)) hit = { ring, i, d };
    }
    if (hit) hit.ring.splice(hit.i + 1, 0, ...ends[0], ...[...ends[0]].reverse(), { ...hit.ring[hit.i] });
    else loose.push(line);
  }
  return [...rings.map(r => [...r, r[0]]), ...loose].map(l => thin3(l, 0.004));
}

// Drops points within tol (mm, depth included) of the path without them, so the
// controller isn't fed thousands of hair-length moves.
function thin3(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Set([0, pts.length - 1]), stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop(), a = pts[i], b = pts[j];
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.d - a.d, l2 = ux * ux + uy * uy + uz * uz;
    let w = tol, k = -1;
    for (let n = i + 1; n < j; n++) {
      const q = pts[n], t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * ux + (q.y - a.y) * uy + (q.d - a.d) * uz) / l2)) : 0;
      const e = Math.hypot(q.x - a.x - t * ux, q.y - a.y - t * uy, q.d - a.d - t * uz);
      if (e > w) { w = e; k = n; }
    }
    if (k > 0) { keep.add(k); stack.push([i, k], [k, j]); }
  }
  return pts.filter((_, n) => keep.has(n));
}




function buildZPasses(topZ, totalDepth, depthPerPass) {
  const passes = [];
  const bottom = topZ - Math.abs(totalDepth);
  let z = topZ - Math.abs(depthPerPass);
  while (z > bottom + 1e-4) { // depth / 3 three times over is not a fourth pass
    passes.push(z);
    z -= Math.abs(depthPerPass);
  }
  passes.push(bottom);
  return passes;
}


function buildHelicalEntry(center, radius, topZ, targetZ, plungeRate) {
  const moves = [];
  const depth = topZ - targetZ;
  const steps = Math.max(18, Math.ceil(depth / 0.5));
  moves.push({ type: 'rapid', x: center.x + radius, y: center.y, z: topZ });
  for (let i = 1; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const z = topZ - (i / steps) * depth;
    moves.push({ type: 'feed', x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius, z, f: plungeRate });
  }
  return moves;
}

export function entityToProfile(entity) {
  if (!entity) return null;
  switch (entity.type) {
    case 'circle':   return circleToPoints(entity.center, entity.radius, Math.max(72, chordsFor(entity.radius, Math.PI * 2)));
    case 'arc':      return arcToPoints(entity.center, entity.radius, entity.startAngle, entity.endAngle, Math.max(36, chordsFor(entity.radius, ((entity.endAngle - entity.startAngle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2)));
    case 'polyline': return polylineToPoints(entity.vertices, entity.closed);
    case 'line':     return [entity.start, entity.end];
    case 'ellipse': {
      const { center, rx, ry, rotation = 0 } = entity;
      const cos = Math.cos(rotation), sin = Math.sin(rotation);
      const n = Math.max(64, chordsFor(Math.max(rx, ry) ** 2 / Math.max(0.01, Math.min(rx, ry)), Math.PI * 2));
      return Array.from({ length: n }, (_, i) => {
        const t = (i / n) * 2 * Math.PI;
        const lx = rx * Math.cos(t), ly = ry * Math.sin(t);
        return { x: center.x + lx * cos - ly * sin, y: center.y + lx * sin + ly * cos };
      });
    }
    default:         return null;
  }
}

function isEntityClosed(entity) {
  if (!entity) return false;
  if (entity.type === 'circle') return true;
  if (entity.type === 'arc') return false;
  if (entity.type === 'polyline') return entity.closed;
  if (entity.type === 'ellipse') return true;
  return false;
}

// Plasma Cut's shapes: closed entities as they are, loose lines/arcs joined
// into loops. A selection also takes in everything inside a selected closed
// shape — its holes, and parts nested in them — so selecting a part's
// outline cuts the whole part. Nothing selected = the whole drawing.
// Copies are ignored (see duplicates.js); `copies` says how many.
function plasmaShapes(entities, ids) {
  const { shapes: all, copies } = joinedShapes(entities);
  if (!ids || ids.length === 0) return Object.assign(all, { copies });
  // An outline drawn twice counts as picked if either copy is.
  const want = new Set(ids), hit = s => s.ids.some(id => want.has(id));
  const pickedEntities = entities.filter(e => want.has(e.id));
  const whole = all.filter(s => s.closed && hit(s));
  const covered = new Set(whole.flatMap(s => s.ids));
  const rest = joinedShapes(pickedEntities.filter(e => !covered.has(e.id))).shapes;
  const selected = [...whole, ...rest], taken = new Set(selected.flatMap(s => s.ids));
  const loops = selected.filter(s => s.closed);
  const inside = all.filter(s => !s.ids.some(id => taken.has(id)) && loops.some(l => pointInPolygon(s.profile[0], l.profile)));
  return Object.assign([...selected, ...inside], { copies });
}

// Closed entities as they are, loose lines and arcs joined end to end, copies dropped.
function joinedShapes(entities) {
  const items = [];
  for (const e of entities) {
    const pts = entityToProfile(e);
    if (!pts || pts.length < 2) continue;
    const closed = isEntityClosed(e), a = pts[0], b = pts[pts.length - 1];
    items.push({ pts: closed && Math.hypot(a.x - b.x, a.y - b.y) > 1e-9 ? [...pts, { ...a }] : pts, closed, ids: [e.id], leadAt: e.leadAt });
  }
  const once = dropCopies(items);
  const pieces = once.kept.filter(i => !i.closed);
  const chains = chainPieces(pieces).map(c => ({ pts: c.profile, closed: c.closed, ids: c.ids, leadAt: pieces.find(p => p.leadAt && c.ids.includes(p.ids[0]))?.leadAt }));
  const twice = dropCopies([...once.kept.filter(i => i.closed), ...chains]);
  const last = dropOverlaps(twice.kept.map(({ pts, ...s }) => ({ ...s, profile: pts })));
  return { shapes: last.kept, copies: once.dropped + twice.dropped + last.dropped };
}

// Parts for nesting: each outermost closed shape in the drawing is a part,
// and every other shape inside it — holes, text, parts in its holes — goes
// with it. With a selection, only the parts touched by it (so selecting just
// an outline takes the whole part). Shapes outside every outline are left
// out (`loose` counts them).
export function nestPartsFromEntities(entities, ids) {
  const { shapes } = joinedShapes(entities);
  const closed = shapes.filter(s => s.closed).map(s => ({ ...s, loop: stripClose([...s.profile]) })).filter(s => s.loop.length >= 3);
  const outlines = closed.filter(c => !closed.some(o => o !== c && pointInPolygon(c.loop[0], o.loop)));
  const parts = outlines.map(o => ({ outline: o.loop, ids: [...o.ids], outlineIds: o.ids, area: polygonArea(o.loop) }));
  const outlineIds = new Set(outlines.map(o => o.ids));
  let loose = 0;
  for (const s of shapes) {
    if (outlineIds.has(s.ids)) continue;
    const home = parts.filter(p => pointInPolygon(s.profile[0], p.outline)).sort((a, b) => a.area - b.area)[0];
    if (home) home.ids.push(...s.ids);
    else loose++;
  }
  if (!ids || !ids.length) return { parts, loose };
  const sel = new Set(ids);
  return { parts: parts.filter(p => p.ids.some(id => sel.has(id))), loose: 0 };
}

function getSelectedEntities(entities, ids) {
  if (!ids || ids.length === 0) return entities;
  return entities.filter(e => ids.includes(e.id));
}

// Every closed outline in a list of entities, plus whatever stays open. Loose
// lines and arcs are joined into as many loops as they make.
function closedOutlines(entities) {
  const TOL = 0.002; // mm — how far a flattened curve may sit off the true one
  const steps = (r, sweep) => Math.max(8, Math.ceil(sweep / (2 * Math.acos(1 - Math.min(0.5, TOL / Math.max(r, 1e-6))))));
  const loops = [], pieces = [];
  for (const e of entities) {
    let pts;
    if (e.type === 'circle') pts = circleToPoints(e.center, e.radius, steps(e.radius, 2 * Math.PI));
    else if (e.type === 'arc') {
      let sweep = e.endAngle - e.startAngle;
      if (sweep <= 0) sweep += 2 * Math.PI;
      pts = arcToPoints(e.center, e.radius, e.startAngle, e.endAngle, steps(e.radius, sweep));
    } else pts = entityToProfile(e);
    if (!pts || pts.length < 2) continue;
    if (isEntityClosed(e)) loops.push(pts); else pieces.push({ pts, ids: [e.id] });
  }
  const openPaths = [];
  for (const c of chainPieces(pieces)) {
    if (c.closed) loops.push(c.profile);
    else if (c.profile.some(q => Math.hypot(q.x - c.profile[0].x, q.y - c.profile[0].y) > 0.25)) openPaths.push(c.profile); // ignore specks
  }
  return { loops: loops.filter(l => l.length >= 3), openPaths };
}

const buildPocketProfiles = entities => closedOutlines(entities).loops;


// Returns a CCW polygon (no closing point) representing the clipping boundary:
// uses op.boundaryIds entities when set, otherwise the stock rectangle from context.stockConfig.
function getStockBoundary(context, op, allEntities) {
  if (op.boundaryIds?.length && allEntities?.length) {
    const boundEnts = allEntities.filter(e => op.boundaryIds.includes(e.id));
    if (boundEnts.length) {
      const profiles = buildPocketProfiles(boundEnts);
      if (profiles.length) {
        const p = profiles[0];
        return isClockwise(p) ? [...p].reverse() : p;
      }
    }
  }
  const sc = context?.stockConfig;
  if (!sc || !(sc.width > 0) || !(sc.length > 0)) return null;
  return stockCorners(sc);
}

// The board's corners, counter-clockwise from its lower left.
function stockCorners(sc) {
  const ox   = sc.stockOriginX ?? 0;
  const oy   = sc.stockOriginY ?? 0;
  const xOff = (sc.datum?.[1] === 'l' ? 0 : sc.datum?.[1] === 'c' ? 0.5 : 1) * sc.width;
  const yOff = (sc.datum?.[0] === 'b' ? 0 : sc.datum?.[0] === 'm' ? 0.5 : 1) * sc.length;
  const minX = ox - xOff,  maxX = minX + sc.width;
  const minY = oy - yOff,  maxY = minY + sc.length;
  // CCW rectangle (Y-up convention)
  return [
    { x: minX, y: minY }, { x: maxX, y: minY },
    { x: maxX, y: maxY }, { x: minX, y: maxY },
  ];
}

function getEntityBounds(entities) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of entities) {
    const pts = entityToProfile(e) || [];
    for (const p of pts) {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
  }
  return { minX: isFinite(minX) ? minX : 0, minY: isFinite(minY) ? minY : 0, maxX: isFinite(maxX) ? maxX : 100, maxY: isFinite(maxY) ? maxY : 100 };
}

// â”€â”€ Dogbone Fillets â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// Returns all concave (interior) corners of the selected closed geometry.
// Each corner is { x, y, bisX, bisY } where bisX/bisY is the unit vector
// pointing into the pocket interior (toward the dogbone center).
export function detectConcaveCorners(entities, selectedIds) {
  const selected = getSelectedEntities(entities, selectedIds);
  if (!selected.length) return [];
  const profiles = buildPocketProfiles(selected);
  const corners = [];

  for (const rawProfile of profiles) {
    const poly = stripClose([...rawProfile]);
    const n = poly.length;
    if (n < 3) continue;
    const cw = isClockwise(poly);

    for (let i = 0; i < n; i++) {
      const A = poly[(i - 1 + n) % n];
      const V = poly[i];
      const B = poly[(i + 1) % n];

      const ux = V.x - A.x, uy = V.y - A.y;
      const wx = B.x - V.x, wy = B.y - V.y;
      const uLen = Math.hypot(ux, uy);
      const wLen = Math.hypot(wx, wy);
      if (uLen < 1e-6 || wLen < 1e-6) continue;

      const cross = ux * wy - uy * wx;
      if (Math.abs(cross) / (uLen * wLen) < 0.05) continue; // nearly collinear

      // CW polygon: right turn (cross < 0) = interior corner needing dogbone
      // CCW polygon: left turn (cross > 0) = interior corner needing dogbone
      if (!(cw ? cross < 0 : cross > 0)) continue;

      // Bisector toward interior: average of unit vectors pointing back toward A and forward toward B
      const d1x = -ux / uLen, d1y = -uy / uLen;
      const d2x =  wx / wLen, d2y =  wy / wLen;
      const bx = d1x + d2x, by = d1y + d2y;
      const bLen = Math.hypot(bx, by);
      if (bLen < 1e-6) continue;

      corners.push({ x: V.x, y: V.y, bisX: bx / bLen, bisY: by / bLen });
    }
  }
  return corners;
}

function generateDogbone(op, entities) {
  const moves = [];
  const warnings = [];
  const p = op.params;
  const contours = buildPocketProfiles(entities);
  const candidateCorners = detectConcaveCorners(entities, op.selectedIds);

  if (!candidateCorners.length) {
    const msg = op.selectedIds?.length ? 'No sharp internal corners detected' : 'No geometry assigned';
    return { moves, warnings: [msg], candidateCorners, contours };
  }

  const toolR = (p.toolDiameter || 6.35) / 2;
  const safeZ = p.safeZ || 25;
  const passes = buildZPasses(p.topZ ?? 0, p.totalDepth || 10, p.depthPerPass || 3);
  const corners = (p.cornerMode || 'auto') === 'auto'
    ? candidateCorners
    : (p.selectedCorners || []);

  if (!corners.length) {
    warnings.push('No corners selected. Use "Select on Canvas" to pick corners.');
    return { moves, warnings, candidateCorners, contours };
  }

  for (const corner of corners) {
    const cx = corner.x + toolR * corner.bisX;
    const cy = corner.y + toolR * corner.bisY;
    moves.push({ type: 'rapid', x: cx, y: cy, z: safeZ });
    for (const z of passes) {
      moves.push({ type: 'feed', x: cx, y: cy, z, f: p.plungeRate || 500 });
    }
    moves.push({ type: 'rapid', x: cx, y: cy, z: safeZ });
  }

  return { moves, warnings, candidateCorners, contours };
}

// â”€â”€ Text Engraving â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function generateText(op) {
  const moves = [], warnings = [];
  const p = op.params;

  if (!p.textContoursRel?.length) {
    return {
      moves: [],
      warnings: ['No text geometry â€” click "Generate Geometry" in the Text Engraving params'],
      contours: [],
    };
  }

  const safeZ    = p.safeZ || 25;
  const topZ     = p.topZ ?? 0;
  const feedRate = p.feedRate || 1500;
  const plungeR  = p.plungeRate || 500;
  const toolR    = (p.toolDiameter || 6.35) / 2;
  const stepover = p.stepover || 0.45;
  const tx       = p.textX || 0;
  const ty       = p.textY || 0;
  const mode     = p.outputMode || 'engraved';
  const zPasses  = buildZPasses(topZ, Math.abs(p.totalDepth || 1.5), p.depthPerPass || 0.5);

  // Apply text placement offset to all stored relative contours
  const glyphGroups = p.textContoursRel.map(group =>
    group.map(contour => contour.map(pt => ({ x: pt.x + tx, y: pt.y + ty })))
  );
  const allContours = glyphGroups.flat();

  if (mode === 'filled') {
    const area = toRegion(allContours);
    const centers = insetRegion(area, toolR);
    if (!centers.length) warnings.push('Letters are too small for this tool diameter');
    else {
      const lost = regionArea(area) - regionArea(sweptRegion(centers, toolR));
      if (lost > regionArea(area) * 0.05) warnings.push(`${Math.round(100 * lost / regionArea(area))}% of the lettering is too thin for this tool`);
      emitPasses(moves, ringPasses(centers, toolR * 2 * stepover), centers, { levels: zPasses, topZ, safeZ, feed: feedRate, plunge: plungeR, toolR, entry: 'ramp' });
    }
  } else {
    // Engraved or Outlined: trace each closed contour at depth
    for (const group of glyphGroups) {
      for (const rawContour of group) {
        if (rawContour.length < 3) continue;

        let contour = rawContour;
        if (mode === 'outlined') {
          // Inset by toolR so cutting edge follows the letter boundary exactly
          const ccw = isClockwise(rawContour) ? [...rawContour].reverse() : rawContour;
          const offset = offsetPolyline(ccw, toolR, true)[0];
          if (offset?.length >= 3) contour = offset;
        }

        moves.push({ type: 'rapid', x: contour[0].x, y: contour[0].y, z: safeZ });
        for (const z of zPasses) {
          moves.push({ type: 'feed', x: contour[0].x, y: contour[0].y, z, f: plungeR });
          for (let i = 1; i < contour.length; i++) {
            moves.push({ type: 'feed', x: contour[i].x, y: contour[i].y, z, f: feedRate });
          }
          moves.push({ type: 'feed', x: contour[0].x, y: contour[0].y, z, f: feedRate });
        }
        moves.push({ type: 'rapid', x: contour[0].x, y: contour[0].y, z: safeZ });
      }
    }
  }

  return { moves, warnings, contours: allContours };
}

// â”€â”€ 3D Raster (STL surface â€” ball-nose drop cutter) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// For a ball-nose cutter of radius R at (cx, cy), every heightmap cell
// (px, py, h) within lateral distance d < R forces the ball centre up to at
// least h + sqrt(RÂ²-dÂ²).  The max over all such cells, minus R, gives the
// gouge-free tool-tip Z.  When R=0 this degenerates to a nearest-cell lookup.
function dropCutterZ(cx, cy, toolRadius, heights, gridW, gridH, minX, maxX, minY, maxY) {
  const dxCell = (maxX - minX) / (gridW - 1);
  const dyCell = (maxY - minY) / (gridH - 1);
  const R  = toolRadius;
  const R2 = R * R;

  const colC = (cx - minX) / dxCell;
  const rowC = (cy - minY) / dyCell;

  if (R === 0) {
    const col = Math.max(0, Math.min(gridW - 1, Math.round(colC)));
    const row = Math.max(0, Math.min(gridH - 1, Math.round(rowC)));
    return heights[row * gridW + col];
  }

  const colSpan = Math.ceil(R / dxCell);
  const rowSpan = Math.ceil(R / dyCell);
  const colLo = Math.max(0,        Math.floor(colC - colSpan));
  const colHi = Math.min(gridW - 1, Math.ceil(colC + colSpan));
  const rowLo = Math.max(0,        Math.floor(rowC - rowSpan));
  const rowHi = Math.min(gridH - 1, Math.ceil(rowC + rowSpan));

  let ballCentreZ = -Infinity;

  for (let row = rowLo; row <= rowHi; row++) {
    const wy = minY + row * dyCell;
    const dy = wy - cy;
    const dy2 = dy * dy;
    if (dy2 >= R2) continue;                       // entire row outside circle

    for (let col = colLo; col <= colHi; col++) {
      const wx = minX + col * dxCell;
      const dx = wx - cx;
      const d2 = dx * dx + dy2;
      if (d2 >= R2) continue;                      // outside circle

      const required = heights[row * gridW + col] + Math.sqrt(R2 - d2);
      if (required > ballCentreZ) ballCentreZ = required;
    }
  }

  if (ballCentreZ === -Infinity) {
    // Fallback: no cells inside circle
    const col = Math.max(0, Math.min(gridW - 1, Math.round(colC)));
    const row = Math.max(0, Math.min(gridH - 1, Math.round(rowC)));
    return heights[row * gridW + col] - R;
  }

  return ballCentreZ - R;   // tip = centre - R
}

// Boustrophedon raster in one axis.
// axis='x' â†’ lines run along X, stepping in Y; axis='y' â†’ lines along Y, stepping in X.
function rasterLines(heightmap, rParams, axis) {
  const { heights, gridW, gridH, minX, maxX, minY, maxY } = heightmap;
  const toolRadius = (rParams.toolDiameter ?? 6.35) / 2;
  const stepover   = rParams.stepover   ?? 2;
  const safeZ      = rParams.safeZ      ?? 5;
  const feedRate   = rParams.feedRate   ?? 1500;
  const plungeRate = rParams.plungeRate ?? 500;
  const zOffset    = rParams.zOffset    ?? 0;

  function tipZ(x, y) {
    return dropCutterZ(x, y, toolRadius, heights, gridW, gridH, minX, maxX, minY, maxY) + zOffset;
  }

  const moves = [];
  let lineIdx = 0;

  if (axis === 'y') {
    // Lines run along Y, stepping in X
    const yStep = (maxY - minY) / (gridH - 1);
    for (let x = minX; x <= maxX + 1e-6; x += stepover) {
      const px  = Math.min(x, maxX);
      const rev = lineIdx % 2 === 1;
      const yStart = rev ? maxY : minY;
      const yEnd   = rev ? minY : maxY;
      const yDir   = rev ? -1   : 1;
      const ys = [yStart];
      for (let y = yStart + yDir * yStep; rev ? y >= yEnd - 1e-6 : y <= yEnd + 1e-6; y += yDir * yStep)
        ys.push(Math.max(minY, Math.min(maxY, y)));
      if (Math.abs(ys[ys.length - 1] - yEnd) > 1e-6) ys.push(yEnd);
      moves.push({ type: 'rapid', x: px, y: ys[0],             z: safeZ });
      moves.push({ type: 'feed',  x: px, y: ys[0],             z: tipZ(px, ys[0]), f: plungeRate });
      for (let i = 1; i < ys.length; i++)
        moves.push({ type: 'feed', x: px, y: ys[i],            z: tipZ(px, ys[i]), f: feedRate });
      moves.push({ type: 'rapid', x: px, y: ys[ys.length - 1], z: safeZ });
      lineIdx++;
      if (px >= maxX) break;
    }
  } else {
    // Lines run along X (default), stepping in Y
    const xStep = (maxX - minX) / (gridW - 1);
    for (let y = minY; y <= maxY + 1e-6; y += stepover) {
      const py  = Math.min(y, maxY);
      const rev = lineIdx % 2 === 1;
      const xStart = rev ? maxX : minX;
      const xEnd   = rev ? minX : maxX;
      const xDir   = rev ? -1   : 1;
      const xs = [xStart];
      for (let x = xStart + xDir * xStep; rev ? x >= xEnd - 1e-6 : x <= xEnd + 1e-6; x += xDir * xStep)
        xs.push(Math.max(minX, Math.min(maxX, x)));
      if (Math.abs(xs[xs.length - 1] - xEnd) > 1e-6) xs.push(xEnd);
      moves.push({ type: 'rapid', x: xs[0],             y: py, z: safeZ });
      moves.push({ type: 'feed',  x: xs[0],             y: py, z: tipZ(xs[0], py), f: plungeRate });
      for (let i = 1; i < xs.length; i++)
        moves.push({ type: 'feed', x: xs[i],            y: py, z: tipZ(xs[i], py), f: feedRate });
      moves.push({ type: 'rapid', x: xs[xs.length - 1], y: py, z: safeZ });
      lineIdx++;
      if (py >= maxY) break;
    }
  }

  return moves;
}

// Generate a 3D raster toolpath over a pre-computed STL heightmap.
// Supports optional rough pass (large stepover + Z allowance) followed by
// finish pass (tight stepover following the actual surface).
// direction: 'x' | 'y' | 'both' (crosshatch â€” runs both axes in sequence)
export function generateSTLRaster(heightmap, params) {
  const moves = [];

  if (params.roughEnabled) {
    const roughParams = {
      ...params,
      stepover:  params.roughStepover  ?? Math.max((params.stepover ?? 2) * 3, 6),
      zOffset:   (params.zOffset ?? 0) + (params.roughAllowance ?? 1),
      feedRate:  params.roughFeedRate  ?? params.feedRate,
    };
    const dir = params.direction ?? 'x';
    if (dir === 'both') {
      moves.push(...rasterLines(heightmap, roughParams, 'x'));
      moves.push(...rasterLines(heightmap, roughParams, 'y'));
    } else {
      moves.push(...rasterLines(heightmap, roughParams, dir));
    }
  }

  if (params.finishEnabled !== false) {
    // Use a separate finish tool diameter if one was resolved (from finishToolId).
    const finishDia = params.finishToolDiameter ?? params.toolDiameter;
    const finishParams = finishDia !== params.toolDiameter
      ? { ...params, toolDiameter: finishDia }
      : params;
    const dir = params.direction ?? 'x';
    if (dir === 'both') {
      moves.push(...rasterLines(heightmap, finishParams, 'x'));
      moves.push(...rasterLines(heightmap, finishParams, 'y'));
    } else {
      moves.push(...rasterLines(heightmap, finishParams, dir));
    }
  }

  return { moves };
}
