// DXF Parser — converts dxf-parser (npm) output to internal geometry format.
// Falls back to a hand-rolled ASCII parser when the library is unavailable or fails.
// Supports: LINE, LWPOLYLINE, POLYLINE, CIRCLE, ARC, SPLINE, ELLIPSE

export function parseDxf(content) {
  // Read units from raw text regardless of which parser path runs
  const insUnits = readInsUnitsFromText(content);
  const dxfUnits = insUnitsToLabel(insUnits);
  let result;

  try {
    // CRA/webpack will bundle this require() at build time.
    // Handle both direct-CJS export and ESM-wrapped default export.
    const mod = require('dxf-parser');
    const DxfParser = (typeof mod === 'function') ? mod : (mod.default ?? mod.DxfParser ?? mod);
    if (typeof DxfParser !== 'function') throw new Error('dxf-parser did not export a constructor');

    const parser = new DxfParser();
    const dxf = parser.parseSync(content);

    const rawTypes = [...new Set((dxf.entities || []).map(e => e.type))];
    console.log('[DXF] Library OK — raw entities:', dxf.entities?.length, '| types:', rawTypes.join(', ') || 'none');

    result = extractGeometry(dxf);
    console.log('[DXF] Extracted:', result.entities.length, 'entities | types:',
      [...new Set(result.entities.map(e => e.type))].join(', ') || 'none');
  } catch (err) {
    console.warn('[DXF] Library path failed — using built-in fallback parser. Reason:', err.message);
    result = parseSimpleDxf(content);
    console.log('[DXF] Fallback found:', result.entities.length, 'entities | types:',
      [...new Set(result.entities.map(e => e.type))].join(', ') || 'none');
  }

  const size = { 1: 25.4, 2: 304.8, 5: 10, 6: 1000 }[insUnits]; // inches, feet, cm, meters
  if (size) result.entities = scaleEntities(result.entities, size);
  return { ...result, dxfUnits };
}

function insUnitsToLabel(insUnits) {
  if (insUnits === 1) return 'inch';
  if ([2, 4, 5, 6].includes(insUnits)) return 'mm'; // all brought to mm
  return 'unitless';
}

function readInsUnitsFromText(content) {
  const match = content.match(/^\s*\$INSUNITS\s*$[\r\n]+\s*70\s*[\r\n]+\s*(\d+)/m);
  return match ? parseInt(match[1], 10) : 0;
}

export function scaleEntities(entities, factor) {
  return entities.map(e => {
    switch (e.type) {
      case 'line':
        return { ...e,
          start: { x: e.start.x * factor, y: e.start.y * factor },
          end:   { x: e.end.x   * factor, y: e.end.y   * factor },
        };
      case 'circle':
        return { ...e,
          center: { x: e.center.x * factor, y: e.center.y * factor },
          radius: e.radius * factor,
        };
      case 'arc':
        return { ...e,
          center: { x: e.center.x * factor, y: e.center.y * factor },
          radius: e.radius * factor,
        };
      case 'polyline':
        return { ...e,
          vertices: e.vertices.map(v => ({ ...v, x: v.x * factor, y: v.y * factor })),
        };
      case 'ellipse':
        return { ...e, center: { x: e.center.x * factor, y: e.center.y * factor }, rx: e.rx * factor, ry: e.ry * factor };
      default:
        return e;
    }
  });
}

// ── dxf-parser library path ────────────────────────────────────────────────────

function extractGeometry(dxf) {
  const layers = {};
  const entities = [];

  if (!dxf || !dxf.entities) return { layers: {}, entities: [] };

  // Separate first-seen flag per type — previous code shared flags across types
  // which silently suppressed LWPOLYLINE logging whenever ARC appeared first.
  const loggedFirst  = {};   // type → true once first-dump has been emitted
  const rawCounts    = {};   // type → count of raw entities from dxf-parser
  const droppedByType = {};  // type → count dropped by convertEntity

  // Blocks are opened up, so what is in them can be cut and edited.
  for (const entity of openBlocks(dxf.entities, dxf.blocks || {})) {
    rawCounts[entity.type] = (rawCounts[entity.type] || 0) + 1;

    const layer = entity.layer || '0';
    if (!layers[layer]) {
      layers[layer] = {
        name: layer,
        color: getLayerColor(dxf, layer),
        visible: true,
        locked: false,
        entityCount: 0,
      };
    }
    layers[layer].entityCount++;

    // ── FIRST-OCCURRENCE DEEP DUMP for the three problem types ────────────
    if (!loggedFirst[entity.type] && (entity.type === 'LWPOLYLINE' || entity.type === 'LINE' || entity.type === 'ARC')) {
      loggedFirst[entity.type] = true;

      if (entity.type === 'LWPOLYLINE') {
        console.log('[DXF DEBUG] First LWPOLYLINE:');
        console.log('  closed:', entity.closed, ' shape:', entity.shape, ' flags:', entity.flags);
        const vv = entity.vertices;
        if (Array.isArray(vv) && vv.length > 0) {
          console.log('  vertex count:', vv.length);
          const v0 = vv[0];
          console.log('  vertices[0] typeof:', typeof v0, Array.isArray(v0) ? '(ARRAY)' : '(object)');
          console.log('  vertices[0] keys:', v0 != null ? Object.keys(v0) : 'null');
          console.log('  vertices[0].x:', v0?.x, ' .y:', v0?.y, ' .bulge:', v0?.bulge,
                      '  v0[0]:', v0?.[0], ' v0[1]:', v0?.[1]);
          // Log all vertices so we can see exact coords and bulge values
          console.log('  ALL VERTICES:');
          vv.forEach((v, i) => console.log(`    [${i}]`, JSON.stringify(v)));
        } else {
          console.log('  vertices:', JSON.stringify(vv));
        }
      }

      if (entity.type === 'LINE') {
        console.log('[DXF DEBUG] First LINE:');
        console.log('  start:', JSON.stringify(entity.start), ' end:', JSON.stringify(entity.end));
        console.log('  vertices:', JSON.stringify(entity.vertices));
      }

      if (entity.type === 'ARC') {
        console.log('[DXF DEBUG] First ARC:');
        console.log('  center:', JSON.stringify(entity.center));
        console.log('  radius:', entity.radius);
        console.log('  startAngle:', entity.startAngle, ' endAngle:', entity.endAngle, '(radians)');
      }
    }
    // ── END FIRST-OCCURRENCE DEBUG ─────────────────────────────────────────

    const geo = entity.shape2d || flipped(convertEntity(entity), entity);
    if (geo) {
      entities.push({ ...tidied(geo), layer, id: `${entity.type}_${entities.length}` });
    } else {
      droppedByType[entity.type] = (droppedByType[entity.type] || 0) + 1;
    }
  }

  // Summary — shows exactly what dxf-parser gave us vs. what we kept
  console.log('[DXF] Raw entity counts:',     JSON.stringify(rawCounts));
  console.log('[DXF] Dropped entity counts:', JSON.stringify(droppedByType));
  console.log('[DXF] Extracted total:', entities.length,
    '| types:', [...new Set(entities.map(e => e.type))].join(', '));

  return { layers, entities, skipped: droppedByType };
}

// ── Blocks ─────────────────────────────────────────────────────────────────────

function openBlocks(list, blocks, depth = 0) {
  if (!list.some(e => e.type === 'INSERT')) return list;
  const out = [];
  for (const e of list) {
    if (e.type !== 'INSERT') { out.push(e); continue; }
    const block = blocks[e.name];
    if (!block?.entities?.length || depth > 8) { if (!block) out.push(e); continue; }
    const sx = e.xScale || 1, sy = e.yScale || 1, a = (e.rotation || 0) * Math.PI / 180, mirrored = e.extrusionDirection?.z < 0;
    const base = block.position || { x: 0, y: 0 }, at = e.position || { x: 0, y: 0 }, cos = Math.cos(a), sin = Math.sin(a);
    const inside = openBlocks(block.entities, blocks, depth + 1).map(q => ({ q, geo: q.shape2d || flipped(convertEntity(q), q) }));
    for (let row = 0; row < Math.max(1, e.rowCount || 1); row++) for (let col = 0; col < Math.max(1, e.columnCount || 1); col++) {
      const ox = col * (e.columnSpacing || 0), oy = row * (e.rowSpacing || 0);
      const move = p => {
        const x = (p.x - (base.x || 0)) * sx + ox, y = (p.y - (base.y || 0)) * sy + oy, X = at.x + x * cos - y * sin;
        return { x: mirrored ? -X : X, y: at.y + x * sin + y * cos };
      };
      for (const { q, geo } of inside) {
        const layer = !q.layer || q.layer === '0' ? e.layer : q.layer; // drawn on layer 0 = takes the block's own layer
        out.push(geo ? { type: q.type, layer, shape2d: moved(geo, move, Math.abs(sx), Math.abs(Math.abs(sx) - Math.abs(sy)) < 1e-9 * Math.abs(sx), (sx * sy < 0) !== mirrored) } : { ...q, layer });
      }
    }
  }
  return out;
}

// A shape put through `move`: k = how much bigger, even = same both ways, turned = mirror image.
function moved(g, move, k, even, turned) {
  if (g.type === 'line') return { ...g, start: move(g.start), end: move(g.end) };
  if (even) {
    const c = g.center && move(g.center), o = g.center && move({ x: g.center.x + 1, y: g.center.y }), a = c && Math.atan2(o.y - c.y, o.x - c.x);
    if (g.type === 'circle') return { ...g, center: c, radius: g.radius * k };
    if (g.type === 'arc') return { ...g, center: c, radius: g.radius * k, startAngle: turned ? a - g.endAngle : a + g.startAngle, endAngle: turned ? a - g.startAngle : a + g.endAngle };
    if (g.type === 'ellipse') return { ...g, center: c, rx: g.rx * k, ry: g.ry * k, rotation: turned ? a - g.rotation : a + g.rotation };
    return { ...g, vertices: g.vertices.map(v => ({ ...move(v), bulge: turned ? -(v.bulge || 0) : v.bulge || 0 })) };
  }
  // Stretched more one way: arcs are no longer arcs.
  const pts = g.type === 'polyline' ? polylineToPoints(g.vertices, g.closed) : g.type === 'arc' ? arcToPoints(g.center, g.radius, g.startAngle, g.endAngle, 90)
    : Array.from({ length: 180 }, (_, i) => { const t = i * Math.PI / 90, rx = g.radius ?? g.rx, ry = g.radius ?? g.ry, r = g.rotation || 0; return { x: g.center.x + rx * Math.cos(t) * Math.cos(r) - ry * Math.sin(t) * Math.sin(r), y: g.center.y + rx * Math.cos(t) * Math.sin(r) + ry * Math.sin(t) * Math.cos(r) }; });
  return { type: 'polyline', vertices: pts.map(q => ({ ...move(q), bulge: 0 })), closed: g.type !== 'arc' && (g.type !== 'polyline' || g.closed) };
}

// Arcs, circles and polylines drawn facing away are stored left for right.
function flipped(g, e) {
  if (!g || !(e.extrusionDirectionZ < 0 || e.extrusionDirection?.z < 0) || !['ARC', 'CIRCLE', 'LWPOLYLINE'].includes(e.type)) return g;
  return moved(g, p => ({ x: -p.x, y: p.y }), 1, true, true);
}

// Repeated points go, and an outline that ends where it began is closed, the
// same as one drawn here.
function tidied(g) {
  if (g.type !== 'polyline') return g;
  const same = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-5;
  const v = [];
  for (const q of g.vertices) { if (v.length && same(v[v.length - 1], q)) v[v.length - 1] = q; else v.push(q); }
  const meets = v.length > 2 && same(v[0], v[v.length - 1]);
  if (meets) v.pop();
  return v.length < 2 ? g : { ...g, vertices: v, closed: g.closed || meets };
}

function convertEntity(entity) {
  switch (entity.type) {
    case 'LINE': {
      // dxf-parser stores LINE as {start:{x,y,z}, end:{x,y,z}}.
      // Older/alternate builds may put coordinates in entity.vertices[0/1] instead.
      const sx = entity.start?.x ?? entity.vertices?.[0]?.x ?? entity.vertices?.[0]?.[0] ?? 0;
      const sy = entity.start?.y ?? entity.vertices?.[0]?.y ?? entity.vertices?.[0]?.[1] ?? 0;
      const ex = entity.end?.x   ?? entity.vertices?.[1]?.x ?? entity.vertices?.[1]?.[0] ?? 0;
      const ey = entity.end?.y   ?? entity.vertices?.[1]?.y ?? entity.vertices?.[1]?.[1] ?? 0;
      return { type: 'line', start: { x: sx, y: sy }, end: { x: ex, y: ey } };
    }

    case 'CIRCLE':
      return {
        type: 'circle',
        center: { x: entity.center?.x ?? 0, y: entity.center?.y ?? 0 },
        radius: entity.radius ?? 0,
      };

    case 'ARC':
      return {
        type: 'arc',
        center: { x: entity.center?.x ?? 0, y: entity.center?.y ?? 0 },
        radius: entity.radius ?? 0,
        // dxf-parser already returns angles in radians — use them directly.
        startAngle: entity.startAngle ?? 0,
        endAngle:   entity.endAngle   ?? 0,
      };

    case 'LWPOLYLINE':
    case 'POLYLINE': {
      const rawVerts = entity.vertices;
      if (!Array.isArray(rawVerts) || rawVerts.length < 2) return null;

      const verts = rawVerts.map(v => {
        if (v == null) return { x: 0, y: 0, bulge: 0 };
        // Format A — standard dxf-parser: {x, y, bulge?}
        if (v.x !== undefined) return { x: +v.x, y: +(v.y ?? 0), bulge: +(v.bulge ?? 0) };
        // Format B — array-like vertex [x, y, bulge?] (some alternate builds)
        if (v[0] !== undefined) return { x: +v[0], y: +(v[1] ?? 0), bulge: +(v[2] ?? 0) };
        return { x: 0, y: 0, bulge: 0 };
      });

      // Closed flag can live in .closed, .shape, or bit-0 of .flags depending on version
      const closed = !!(
        entity.closed ||
        entity.shape  ||
        (entity.flags != null && (entity.flags & 1))
      );

      return { type: 'polyline', vertices: verts, closed };
    }

    case 'SPLINE': {
      if (!entity.controlPoints || entity.controlPoints.length < 2) return null;
      // dxf-parser names them knotValues / degreeOfSplineCurve. Without the
      // real knots the curve is drawn shifted and its ends miss their neighbours.
      const knots = entity.knotValues || entity.knots || [];
      const degree = entity.degreeOfSplineCurve || entity.degree || 3;
      const pts = sampleSpline(entity.controlPoints, degree, knots, Math.max(64, entity.controlPoints.length * 8));
      return { type: 'polyline', vertices: pts.map(p => ({ x: p.x, y: p.y, bulge: 0 })), closed: false };
    }

    case 'ELLIPSE': {
      const m = entity.majorAxisEndPoint || { x: 1, y: 0 }, rx = Math.hypot(m.x, m.y), ry = rx * (entity.axisRatio ?? 1), rotation = Math.atan2(m.y, m.x);
      const center = { x: entity.center?.x ?? 0, y: entity.center?.y ?? 0 }, from = entity.startAngle ?? 0;
      let sweep = (entity.endAngle ?? Math.PI * 2) - from;
      if (sweep <= 1e-9) sweep += Math.PI * 2;
      if (sweep > Math.PI * 2 - 1e-6) return { type: 'ellipse', center, rx, ry, rotation };
      const n = Math.max(24, Math.ceil(180 * sweep / (Math.PI * 2)) * 2), c = Math.cos(rotation), s = Math.sin(rotation);
      return { type: 'polyline', closed: false, vertices: Array.from({ length: n + 1 }, (_, i) => { // only part of one: open
        const t = from + sweep * i / n, x = rx * Math.cos(t), y = ry * Math.sin(t);
        return { x: center.x + x * c - y * s, y: center.y + x * s + y * c, bulge: 0 };
      }) };
    }

    default:
      return null;
  }
}

// ── Built-in fallback ASCII parser ────────────────────────────────────────────
// Handles LINE, CIRCLE, ARC, LWPOLYLINE, POLYLINE (with VERTEX sub-entities).
// Robust to blank lines, leading/trailing spaces, and \r\n line endings.

function parseSimpleDxf(content) {
  const lines = content.split(/\r?\n/);
  const entities = [];
  const layers = {};
  let pos = 0;
  let ungotGroup = null;

  function ensureLayer(name) {
    if (!layers[name]) {
      layers[name] = { name, color: '#888888', visible: true, locked: false, entityCount: 0 };
    }
    layers[name].entityCount++;
  }

  // Read the next code/value pair, skipping blank and non-numeric lines.
  function readGroup() {
    if (ungotGroup) { const g = ungotGroup; ungotGroup = null; return g; }
    while (pos < lines.length) {
      const codeLine = lines[pos++].trim();
      if (!codeLine) continue;                     // skip blank lines
      const code = parseInt(codeLine, 10);
      if (isNaN(code)) continue;                   // skip non-code lines
      // Skip blank lines between the code and its value
      while (pos < lines.length && !lines[pos].trim()) pos++;
      if (pos >= lines.length) return null;
      const value = lines[pos++].trim();
      return { code, value };
    }
    return null;
  }

  // "Push back" a group so the next readGroup() returns it.
  function unget(g) { ungotGroup = g; }

  // Read fields for the current entity until next entity boundary (code 0).
  // Returns an object shaped by the provided field-code handlers.
  function readEntityFields(handlers) {
    let g;
    while ((g = readGroup()) !== null) {
      if (g.code === 0) { unget(g); return; }
      const h = handlers[g.code];
      if (h) h(g.value);
    }
  }

  let g;
  while ((g = readGroup()) !== null) {
    if (g.code !== 0) continue;   // advance until an entity-start marker

    // ── LINE ────────────────────────────────────────────────────────────────
    if (g.value === 'LINE') {
      const d = { layer: '0', x1: NaN, y1: NaN, x2: NaN, y2: NaN };
      readEntityFields({
        8:  v => d.layer = v,
        10: v => d.x1 = parseFloat(v),
        20: v => d.y1 = parseFloat(v),
        11: v => d.x2 = parseFloat(v),
        21: v => d.y2 = parseFloat(v),
      });
      if (!isNaN(d.x1) && !isNaN(d.y1) && !isNaN(d.x2) && !isNaN(d.y2)) {
        ensureLayer(d.layer);
        entities.push({ type: 'line', layer: d.layer, id: `line_${entities.length}`,
          start: { x: d.x1, y: d.y1 }, end: { x: d.x2, y: d.y2 } });
      }

    // ── CIRCLE ──────────────────────────────────────────────────────────────
    } else if (g.value === 'CIRCLE') {
      const d = { layer: '0', cx: 0, cy: 0, r: NaN };
      readEntityFields({
        8:  v => d.layer = v,
        10: v => d.cx = parseFloat(v),
        20: v => d.cy = parseFloat(v),
        40: v => d.r  = parseFloat(v),
      });
      if (!isNaN(d.r)) {
        ensureLayer(d.layer);
        entities.push({ type: 'circle', layer: d.layer, id: `circle_${entities.length}`,
          center: { x: d.cx, y: d.cy }, radius: d.r });
      }

    // ── ARC ─────────────────────────────────────────────────────────────────
    } else if (g.value === 'ARC') {
      const d = { layer: '0', cx: 0, cy: 0, r: NaN, sa: 0, ea: 0 };
      readEntityFields({
        8:  v => d.layer = v,
        10: v => d.cx = parseFloat(v),
        20: v => d.cy = parseFloat(v),
        40: v => d.r  = parseFloat(v),
        50: v => d.sa = parseFloat(v),
        51: v => d.ea = parseFloat(v),
      });
      if (!isNaN(d.r)) {
        ensureLayer(d.layer);
        entities.push({ type: 'arc', layer: d.layer, id: `arc_${entities.length}`,
          center: { x: d.cx, y: d.cy }, radius: d.r,
          startAngle: d.sa * Math.PI / 180,
          endAngle:   d.ea * Math.PI / 180 });
      }

    // ── LWPOLYLINE ──────────────────────────────────────────────────────────
    // Vertices are inline: repeated 10(x)/20(y) pairs, optional 42(bulge).
    } else if (g.value === 'LWPOLYLINE') {
      const d = { layer: '0', flags: 0 };
      const vertices = [];
      let curX = null, curY = null, curBulge = 0;
      let g2;
      while ((g2 = readGroup()) !== null) {
        if (g2.code === 0) { unget(g2); break; }
        if      (g2.code === 8)  { d.layer = g2.value; }
        else if (g2.code === 70) { d.flags = parseInt(g2.value, 10) || 0; }
        else if (g2.code === 10) {
          // A new x signals the start of the next vertex; flush the previous one.
          if (curX !== null && curY !== null) vertices.push({ x: curX, y: curY, bulge: curBulge });
          curX = parseFloat(g2.value); curY = null; curBulge = 0;
        }
        else if (g2.code === 20) { curY    = parseFloat(g2.value); }
        else if (g2.code === 42) { curBulge = parseFloat(g2.value); }
      }
      if (curX !== null && curY !== null) vertices.push({ x: curX, y: curY, bulge: curBulge });
      if (vertices.length >= 2) {
        ensureLayer(d.layer);
        entities.push({ type: 'polyline', layer: d.layer, id: `polyline_${entities.length}`,
          vertices, closed: !!(d.flags & 1) });
      }

    // ── POLYLINE (2D polyline with separate VERTEX sub-entities) ────────────
    } else if (g.value === 'POLYLINE') {
      const d = { layer: '0', flags: 0, vertices: [] };
      let g2;
      // Read POLYLINE header fields
      while ((g2 = readGroup()) !== null) {
        if (g2.code === 0) {
          if (g2.value === 'VERTEX') {
            // Read one VERTEX sub-entity
            const vd = { x: 0, y: 0, bulge: 0 };
            let g3;
            while ((g3 = readGroup()) !== null) {
              if (g3.code === 0) { unget(g3); break; }
              if (g3.code === 10) vd.x     = parseFloat(g3.value);
              if (g3.code === 20) vd.y     = parseFloat(g3.value);
              if (g3.code === 42) vd.bulge = parseFloat(g3.value);
            }
            d.vertices.push(vd);
          } else if (g2.value === 'SEQEND') {
            // Consume SEQEND fields then stop
            let g3;
            while ((g3 = readGroup()) !== null) {
              if (g3.code === 0) { unget(g3); break; }
            }
            break;
          } else {
            unget(g2);
            break;
          }
        } else {
          if (g2.code === 8)  d.layer = g2.value;
          if (g2.code === 70) d.flags = parseInt(g2.value, 10) || 0;
        }
      }
      if (d.vertices.length >= 2) {
        ensureLayer(d.layer);
        entities.push({ type: 'polyline', layer: d.layer, id: `polyline_${entities.length}`,
          vertices: d.vertices, closed: !!(d.flags & 1) });
      }
    }
    // All other entity types (SECTION, TABLE, BLOCK, etc.) are skipped;
    // readEntityFields is not called so their fields are consumed by the outer
    // loop's single-group-at-a-time advance.
  }

  return { layers, entities };
}

// ── Geometry helpers ──────────────────────────────────────────────────────────

export function entitiesToSegments(entities) {
  const segments = [];
  for (const e of entities) {
    switch (e.type) {
      case 'line':
        segments.push({ points: [e.start, e.end], closed: false, source: e });
        break;
      case 'circle': {
        const pts = circleToPoints(e.center, e.radius, 72);
        segments.push({ points: pts, closed: true, source: e });
        break;
      }
      case 'arc': {
        const pts = arcToPoints(e.center, e.radius, e.startAngle, e.endAngle, 36);
        segments.push({ points: pts, closed: false, source: e });
        break;
      }
      case 'polyline': {
        const pts = polylineToPoints(e.vertices, e.closed);
        segments.push({ points: pts, closed: e.closed, source: e });
        break;
      }
    }
  }
  return segments;
}

/** Chords needed for an arc of `span` radians to stay within tol mm of round. */
export function chordsFor(radius, span, tol = 0.01) {
  return radius > tol ? Math.min(3000, Math.ceil(span / (2 * Math.acos(1 - tol / radius)))) : 1;
}

export function circleToPoints(center, radius, count = 64) {
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const a = (i / count) * Math.PI * 2;
    pts.push({ x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius });
  }
  return pts;
}

export function arcToPoints(center, radius, startAngle, endAngle, count = 32) {
  const pts = [];
  let end = endAngle;
  if (end <= startAngle) end += Math.PI * 2;
  const span = end - startAngle;
  for (let i = 0; i <= count; i++) {
    const a = startAngle + (i / count) * span;
    pts.push({ x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius });
  }
  return pts;
}

export function polylineToPoints(vertices, closed) {
  // ── DIAGNOSTIC: set true to render all segments as straight lines ──────────
  // This lets us confirm that vertex x/y positions are correct independently
  // of the bulge arc conversion.  Set back to false once verified.
  const SKIP_BULGE = false;
  // ───────────────────────────────────────────────────────────────────────────

  const pts = [];
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i];
    const pt = { x: v.x, y: v.y };

    // If the previous segment was a bulge arc ending at this vertex, attach the
    // true arc tangent so corner detection can use it instead of the short chord.
    const prevI = (i - 1 + vertices.length) % vertices.length;
    const prevV = vertices[prevI];
    const hasPrevBulge = !SKIP_BULGE && !!prevV.bulge && (i > 0 || closed);
    if (hasPrevBulge) {
      const { cx, cy } = _bulgeCenter(prevV, v, prevV.bulge);
      const t = _arcTangent(cx, cy, v.x, v.y, prevV.bulge > 0);
      if (t) pt._arcTangentIn = t;
    }

    pts.push(pt);

    // Include the last vertex's bulge when the polyline is closed — it creates
    // the arc that connects the last vertex back to vertex[0].
    const hasNext = i < vertices.length - 1 || closed;
    if (!SKIP_BULGE && !!v.bulge && hasNext) {
      const next = vertices[(i + 1) % vertices.length];

      // Attach the true outgoing arc tangent at v so corner detection works at
      // line-to-arc junctions where the first arc chord may be very short.
      const { cx, cy } = _bulgeCenter(v, next, v.bulge);
      const t = _arcTangent(cx, cy, v.x, v.y, v.bulge > 0);
      if (t) pts[pts.length - 1]._arcTangentOut = t;

      const bulgePts = bulgeToPts(v, next, v.bulge);
      pts.push(...bulgePts.slice(1, -1));
    }
  }
  if (closed && pts.length > 0) pts.push({ ...pts[0] });
  return pts;
}

// Returns the arc center {cx, cy} for a bulge arc from p1 to p2.
function _bulgeCenter(p1, p2, bulge) {
  const angle = 4 * Math.atan(Math.abs(bulge));
  const dist  = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  if (dist < 1e-10) return { cx: p1.x, cy: p1.y };
  const r     = dist / (2 * Math.sin(angle / 2));
  const midX  = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const perpX = -dy / dist, perpY = dx / dist;
  const d    = Math.sqrt(Math.max(0, r * r - (dist / 2) * (dist / 2)));
  const sign = (bulge > 0 ? 1 : -1) * (Math.abs(bulge) > 1 ? -1 : 1); // past half a circle the center is on the arc's own side
  return { cx: midX + sign * d * perpX, cy: midY + sign * d * perpY };
}

// Returns the unit tangent {dx, dy} of a bulge arc at point (px, py) given arc center.
// isCCW: positive bulge → CCW travel; negative → CW.
function _arcTangent(cx, cy, px, py, isCCW) {
  const rx = px - cx, ry = py - cy, r = Math.hypot(rx, ry);
  if (r < 1e-10) return null;
  return isCCW ? { dx: -ry / r, dy: rx / r } : { dx: ry / r, dy: -rx / r };
}

function bulgeToPts(p1, p2, bulge) {
  // DXF bulge = tan(θ/4) where θ is the included arc angle.
  // Positive bulge → CCW arc from p1 to p2.
  // Negative bulge → CW arc from p1 to p2.
  const angle = 4 * Math.atan(Math.abs(bulge));
  const dist  = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const r     = dist / (2 * Math.sin(angle / 2));
  const midX  = (p1.x + p2.x) / 2;
  const midY  = (p1.y + p2.y) / 2;
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  // Left-perpendicular of the chord direction (points to the CCW side)
  const perpX = -dy / dist, perpY = dx / dist;
  const d    = Math.sqrt(Math.max(0, r * r - (dist / 2) * (dist / 2)));
  // Positive bulge: center is on the LEFT of the chord (CCW arc sweeps toward it)
  // Negative bulge: center is on the RIGHT of the chord (CW arc sweeps away from it)
  const sign = (bulge > 0 ? 1 : -1) * (Math.abs(bulge) > 1 ? -1 : 1); // past half a circle the center is on the arc's own side
  const cx   = midX + sign * d * perpX;
  const cy   = midY + sign * d * perpY;
  const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
  const endAngle   = Math.atan2(p2.y - cy, p2.x - cx);
  const segs = Math.max(4, Math.ceil(angle * 8), chordsFor(r, angle));
  // Positive bulge (CCW): arcToPoints sweeps CCW from startAngle (p1) to endAngle (p2).
  //   → result[0] ≈ p1, result[last] ≈ p2  ✓
  //
  // Negative bulge (CW): swap the angles so arcToPoints follows the same arc path
  //   but traced in the CCW sense from endAngle (p2) back to startAngle (p1).
  //   That gives result[0] ≈ p2, result[last] ≈ p1 — WRONG insertion order.
  //   .reverse() flips it so result[0] ≈ p1, result[last] ≈ p2, matching the
  //   p1→p2 direction that polylineToPoints expects.
  return bulge > 0
    ? arcToPoints({ x: cx, y: cy }, r, startAngle, endAngle, segs)
    : arcToPoints({ x: cx, y: cy }, r, endAngle,   startAngle, segs).reverse();
}

function sampleSpline(controlPoints, degree, knots, count) {
  const pts = [];
  for (let i = 0; i <= count; i++) {
    pts.push(evaluateBSpline(controlPoints, degree, knots, i / count));
  }
  return pts;
}

function evaluateBSpline(pts, degree, knots, t) {
  const n = pts.length - 1;
  const d = degree;
  if (knots.length === 0) {
    knots = [];
    for (let i = 0; i <= n + d + 1; i++) knots.push(i);
  }
  const tMin    = knots[d];
  const tMax    = knots[n + 1];
  const tScaled = tMin + t * (tMax - tMin);
  const ct      = Math.min(tScaled, tMax - 1e-9);
  let span = d;
  for (let i = d; i <= n; i++) {
    if (ct >= knots[i] && ct < knots[i + 1]) { span = i; break; }
  }
  const dpts = [];
  for (let i = 0; i <= d; i++) {
    const idx = span - d + i;
    dpts.push({ x: pts[idx]?.x ?? 0, y: pts[idx]?.y ?? 0 });
  }
  for (let r = 1; r <= d; r++) {
    for (let j = d; j >= r; j--) {
      const i     = span - d + j;
      const denom = knots[i + d - r + 1] - knots[i];
      const alpha = denom === 0 ? 0 : (ct - knots[i]) / denom;
      dpts[j] = {
        x: (1 - alpha) * dpts[j - 1].x + alpha * dpts[j].x,
        y: (1 - alpha) * dpts[j - 1].y + alpha * dpts[j].y,
      };
    }
  }
  return dpts[d];
}

function getLayerColor(dxf, layerName) {
  if (!dxf.tables?.layer?.layers) return '#888888';
  const layer = dxf.tables.layer.layers[layerName];
  if (!layer) return '#888888';
  return dxfColorToHex(layer.colorIndex ?? 7);
}

const DXF_COLORS = {
  1:'#ff0000',2:'#ffff00',3:'#00ff00',4:'#00ffff',5:'#0000ff',
  6:'#ff00ff',7:'#ffffff',8:'#c0c0c0',9:'#808080',
  10:'#ff4040',11:'#ffaaaa',12:'#c06030',13:'#ffc0a0',
  14:'#808000',15:'#c0c060',16:'#408000',17:'#a0c060',
  30:'#ff8000',31:'#ffcc80',32:'#c05000',
  40:'#80ff00',41:'#ccff80',42:'#408000',
  50:'#00ff80',51:'#80ffc0',
  60:'#00ff40',70:'#80ffc0',
  130:'#0080ff',131:'#80c0ff',140:'#004080',
  150:'#0000c0',160:'#c0c0ff',
  200:'#8000ff',201:'#c080ff',
  210:'#ff00c0',211:'#ffa0e0',
};
function dxfColorToHex(index) {
  return DXF_COLORS[index] || '#888888';
}

export function getBounds(entities) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  function addPt(x, y) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  for (const e of entities) {
    if (e.type === 'line') {
      addPt(e.start.x, e.start.y);
      addPt(e.end.x,   e.end.y);

    } else if (e.type === 'circle') {
      // Full circle — all four extremes apply.
      addPt(e.center.x - e.radius, e.center.y);
      addPt(e.center.x + e.radius, e.center.y);
      addPt(e.center.x, e.center.y - e.radius);
      addPt(e.center.x, e.center.y + e.radius);

    } else if (e.type === 'arc') {
      // Tight bounding box: include the arc's start and end points, then add any
      // cardinal-direction extremes (0°, 90°, 180°, 270°) that fall inside the sweep.
      //
      // Using center ± radius (the full-circle box) massively over-estimates bounds
      // for large-radius arcs that span only a few degrees — the root cause of
      // "128 × 145 inch" bounds on small geometry.
      const { center: c, radius: r, startAngle: sa, endAngle: ea } = e;
      addPt(c.x + Math.cos(sa) * r, c.y + Math.sin(sa) * r);
      addPt(c.x + Math.cos(ea) * r, c.y + Math.sin(ea) * r);

      // Normalize end so the sweep is strictly CCW from sa to end.
      let end = ea;
      if (end <= sa) end += Math.PI * 2;

      // Test each cardinal angle.
      for (let k = 0; k < 4; k++) {
        const cardinal = k * Math.PI / 2;          // 0, π/2, π, 3π/2
        let a = cardinal;
        while (a < sa) a += Math.PI * 2;           // normalise into [sa, sa+2π)
        if (a <= end) {                             // cardinal is inside the sweep
          addPt(c.x + Math.cos(cardinal) * r, c.y + Math.sin(cardinal) * r);
        }
      }

    } else if (e.type === 'polyline') {
      for (const v of e.vertices) addPt(v.x, v.y);
      // Arc segments can bulge past their end points.
      if (e.vertices.some(v => v.bulge)) for (const q of polylineToPoints(e.vertices, e.closed)) addPt(q.x, q.y);

    } else if (e.type === 'ellipse') {
      const c = Math.cos(e.rotation || 0), s = Math.sin(e.rotation || 0);
      const hx = Math.hypot(e.rx * c, e.ry * s), hy = Math.hypot(e.rx * s, e.ry * c);
      addPt(e.center.x - hx, e.center.y - hy);
      addPt(e.center.x + hx, e.center.y + hy);
    }
  }
  if (!isFinite(minX)) return { minX: -100, minY: -100, maxX: 100, maxY: 100, width: 200, height: 200 };
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}
