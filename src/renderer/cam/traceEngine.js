// Image trace: a picture's dark/light edges → closed outlines of lines and arcs.
//
//  1. Grey levels, lightly blurred. The edge is where the grey crosses the
//     threshold, found between pixels: soft edge pixels say where it really is.
//  2. Follow each edge all the way round. Every loop closes, also at the picture's rim.
//  3. Find the sharp corners and put back the point the blur rounded off.
//  4. Between corners, the fewest lines and arcs that stay within tolerance. Each
//     starts exactly where the last ended, so an outline is one closed polyline.
//
// Works in pixels with Y up, scaled to mm at the very end.

const hyp = Math.hypot;

export function blur(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 2.5)), k = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-i * i / (2 * sigma * sigma)); k.push(v); sum += v; }
  const pass = (a, dx, dy) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += k[i + r] * a[Math.max(0, Math.min(h - 1, y + i * dy)) * w + Math.max(0, Math.min(w - 1, x + i * dx))];
      out[y * w + x] = s / sum;
    }
    return out;
  };
  return pass(pass(src, 1, 0), 0, 1);
}

/** The grey level (0..1) that best splits a picture into dark and light (Otsu). */
export function autoThreshold(gray) {
  const hist = new Float64Array(256);
  for (const v of gray) hist[Math.max(0, Math.min(255, Math.round(v * 255)))]++;
  let all = 0;
  for (let i = 0; i < 256; i++) all += i * hist[i];
  let n0 = 0, s0 = 0, best = -1, from = 128, to = 128;
  for (let i = 0; i < 255; i++) {
    n0 += hist[i]; s0 += i * hist[i];
    const n1 = gray.length - n0;
    if (!n0 || !n1) continue;
    const d = s0 / n0 - (all - s0) / n1, v = n0 * n1 * d * d;
    if (v > best * (1 + 1e-9)) { best = v; from = to = i; } else if (v >= best * (1 - 1e-9)) to = i; // flat top: take its middle
  }
  return Math.max(0.05, Math.min(0.95, (from + to + 1) / 2 / 255));
}

// Closed loops where the grey crosses `iso`.
export function edgeLoops(g, w, h, iso) {
  const next = new Map(), at = new Map();
  const cross = (a, b) => Math.max(0.001, Math.min(0.999, (iso - a) / (b - a)));
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const i = y * w + x, a = g[i], b = g[i + 1], c = g[i + w + 1], d = g[i + w];
    const code = (a < iso ? 8 : 0) | (b < iso ? 4 : 0) | (c < iso ? 2 : 0) | (d < iso ? 1 : 0);
    if (code === 0 || code === 15) continue;
    // Edges of the cell: top, right, bottom, left. Each crossing has one id shared by both cells.
    const id = [2 * i, 2 * (i + 1) + 1, 2 * (i + w), 2 * i + 1];
    const put = e => { if (!at.has(id[e])) at.set(id[e], e === 0 ? { x: x + cross(a, b), y } : e === 1 ? { x: x + 1, y: y + cross(b, c) } : e === 2 ? { x: x + cross(d, c), y: y + 1 } : { x, y: y + cross(a, d) }); };
    const go = (e, f) => { put(e); put(f); next.set(id[e], id[f]); }; // dark stays on the same side
    const mid = (a + b + c + d) / 4 < iso;
    switch (code) {
      case 1: go(3, 2); break; case 2: go(2, 1); break; case 3: go(3, 1); break; case 4: go(1, 0); break;
      case 5: if (mid) { go(3, 0); go(1, 2); } else { go(3, 2); go(1, 0); } break;
      case 6: go(2, 0); break; case 7: go(3, 0); break; case 8: go(0, 3); break; case 9: go(0, 2); break;
      case 10: if (mid) { go(0, 1); go(2, 3); } else { go(0, 3); go(2, 1); } break;
      case 11: go(0, 1); break; case 12: go(1, 3); break; case 13: go(1, 2); break; default: go(2, 3);
    }
  }
  const loops = [];
  for (const start of [...next.keys()]) {
    if (!next.has(start)) continue;
    const loop = [];
    let k = start;
    while (next.has(k)) { const n = next.get(k); next.delete(k); loop.push(at.get(k)); k = n; }
    if (loop.length > 3) loops.push(loop);
  }
  return loops;
}

const areaOf = p => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j].x * p[i].y - p[i].x * p[j].y; return s / 2; };

// Evenly spaced points round a loop.
function resample(loop, step) {
  let len = 0;
  const cum = [0], n = loop.length;
  for (let i = 0; i < n; i++) { const a = loop[i], b = loop[(i + 1) % n]; len += hyp(b.x - a.x, b.y - a.y); cum.push(len); }
  const m = Math.max(8, Math.round(len / step)), out = [];
  for (let k = 0, i = 0; k < m; k++) {
    const s = len * k / m;
    while (i < n - 1 && cum[i + 1] <= s) i++;
    const a = loop[i], b = loop[(i + 1) % n], t = (s - cum[i]) / (cum[i + 1] - cum[i] || 1);
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

// Straight line through some points: { x, y, ux, uy }, pointing from first to last.
function lineThrough(pts) {
  let x = 0, y = 0, xx = 0, xy = 0, yy = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  x /= pts.length; y /= pts.length;
  for (const p of pts) { xx += (p.x - x) ** 2; xy += (p.x - x) * (p.y - y); yy += (p.y - y) ** 2; }
  const t = Math.atan2(2 * xy, xx - yy) / 2, f = pts[0], l = pts[pts.length - 1];
  let ux = Math.cos(t), uy = Math.sin(t);
  if (ux * (l.x - f.x) + uy * (l.y - f.y) < 0) { ux = -ux; uy = -uy; }
  return { x, y, ux, uy };
}

// Sharp corners of a loop: [{ i, x, y }], x/y being the true point of the corner.
function findCorners(p, step, sigma, minTurn) {
  const n = p.length, gap = Math.max(1, Math.round((0.5 + 0.7 * sigma) / step)), arm = gap + Math.max(3, Math.round(2 / step)); // short arms: square ends only a few pixels wide have two corners
  if (n < arm * 3) return [];
  const at = i => p[((i % n) + n) % n], sides = [];
  for (let i = 0; i < n; i++) {
    const a = [], b = [];
    for (let k = arm; k >= gap; k--) a.push(at(i - k));
    for (let k = gap; k <= arm; k++) b.push(at(i + k));
    const A = lineThrough(a), B = lineThrough(b);
    sides.push({ A, B, turn: Math.abs(Math.atan2(A.ux * B.uy - A.uy * B.ux, A.ux * B.ux + A.uy * B.uy)) });
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const s = sides[i];
    if (s.turn < minTurn) continue;
    let top = true;
    for (let k = 1; k <= gap + 2 && top; k++) if (sides[(i + k) % n].turn > s.turn || sides[(i - k + n) % n].turn >= s.turn) top = false;
    if (!top) continue;
    const { A, B } = s, d = A.ux * B.uy - A.uy * B.ux;
    let q = p[i];
    if (Math.abs(d) > 0.15) {
      const t = ((B.x - A.x) * B.uy - (B.y - A.y) * B.ux) / d, c = { x: A.x + A.ux * t, y: A.y + A.uy * t };
      // The blur can only have rounded off so much; farther out it is not a corner at all.
      if (hyp(c.x - q.x, c.y - q.y) < 0.4 + hyp(sigma, 0.3) / Math.max(0.25, Math.cos(s.turn / 2))) q = c;
    }
    out.push({ i, x: q.x, y: q.y });
  }
  return out;
}

// Best line or arc from pts[i] to pts[j]: { bulge, err }, or null when outside tol.
function joinOf(pts, i, j, tol) {
  const a = pts[i], b = pts[j], c = hyp(b.x - a.x, b.y - a.y) / 2;
  if (j - i < 2) return { bulge: 0, err: 0 };
  if (c < 1e-6) return null;
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, ux = (b.x - a.x) / 2 / c, uy = (b.y - a.y) / 2 / c;
  const every = Math.max(1, Math.floor((j - i) / 40)), q = [];
  let far = 0, sy = 0, num = 0, den = 0, out = 0;
  for (let k = i + 1; k < j; k += every) {
    const dx = pts[k].x - mx, dy = pts[k].y - my, x = dx * ux + dy * uy, y = dy * ux - dx * uy;
    q.push([x, y]); far = Math.max(far, Math.abs(y)); out = Math.max(out, Math.abs(x) - c);
    sy += y; num += y * (x * x + y * y - c * c); den += y * y;
  }
  if (far <= tol * 0.7 && out < tol) return { bulge: 0, err: far / tol };
  if (!(den > 0)) return null;
  const k = num / den / 2, r = hyp(c, k), side = Math.sign(sy) || 1, sag = k + side * r; // height of the arc's middle over the chord
  if (Math.abs(sag) > c * 0.95) return null; // always under half a circle: safe on any controller
  let err = 0;
  for (const [x, y] of q) { err = Math.max(err, Math.abs(hyp(x, y - k) - r), y * side < -tol ? Infinity : 0); if (err > tol) return null; }
  return { bulge: -sag / c, err: err / tol };
}

// The cheapest chain of lines and arcs through an open run of points.
function fitRun(pts, tol, hop) {
  const at = [];
  for (let i = 0; i < pts.length - 1; i += hop) at.push(i);
  if (at.length > 1 && pts.length - 1 - at[at.length - 1] < hop / 2) at.pop();
  at.push(pts.length - 1);
  const m = at.length, cost = new Array(m).fill(Infinity), from = new Array(m), how = new Array(m);
  cost[0] = 0;
  for (let s = 0; s < m - 1; s++) for (let e = s + 1, miss = 0; e < m && miss < 6; e++) {
    // The next point can always be reached by a line, so a tight hairpin never leaves the run without a way on.
    const f = joinOf(pts, at[s], at[e], tol) || (e === s + 1 ? { bulge: 0, err: 1 } : null);
    if (!f) { miss++; continue; }
    miss = 0;
    const c = cost[s] + (f.bulge ? 1.1 : 1) + 0.6 * f.err * f.err;
    if (c < cost[e]) { cost[e] = c; from[e] = s; how[e] = f.bulge; }
  }
  const out = [];
  for (let e = m - 1; e > 0; e = from[e]) out.push({ x: pts[at[from[e]]].x, y: pts[at[from[e]]].y, bulge: how[e] });
  return out.reverse(); // vertices with the bulge of the piece that follows; the end point is left to the next run
}

/**
 * gray: w*h levels, 0 black .. 1 white. Returns closed outlines in pixels, Y up:
 * [{ vertices: [{ x, y, bulge }], area }].
 *   threshold  0..1, null = automatic
 *   smooth     0..1, how much roughness to iron out
 *   speck      ignore anything smaller than this many pixels
 */
export function traceGray(gray, w, h, { threshold = null, smooth = 0.25, speck = 12 } = {}) {
  const iso = threshold ?? autoThreshold(gray), sigma = 0.5 + smooth * 1.2, tol = 0.22 + smooth * 0.8;
  // A rim of background all round, so a shape that runs off the picture still closes.
  let dark = 0, count = 0;
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { count++; if (gray[y * w + x] < iso) dark++; }
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) { count++; if (gray[y * w + x] < iso) dark++; }
  const back = dark * 2 > count ? 0 : 1, rim = 3, W = w + 2 * rim, H = h + 2 * rim;
  const big = new Float32Array(W * H).fill(back);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) big[(y + rim) * W + x + rim] = gray[y * w + x];

  const out = [], step = 0.5;
  for (const raw of edgeLoops(blur(big, W, H, sigma), W, H, iso)) {
    const loop = raw.map(q => ({ x: q.x - rim + 0.5, y: h - (q.y - rim + 0.5) })); // pixel centers are at .5
    const area = Math.abs(areaOf(loop));
    if (area < Math.max(2, speck)) continue;
    const p = resample(loop, step), n = p.length, corners = findCorners(p, step, sigma, 42 * Math.PI / 180);
    const cut = Math.round((0.4 + sigma) / step), vertices = [];
    const runs = [];
    if (!corners.length) runs.push([...p, p[0]]);
    else corners.forEach((c, k) => {
      const d = corners[(k + 1) % corners.length], len = (d.i - c.i + n) % n || n, run = [{ x: c.x, y: c.y }];
      for (let s = cut; s <= len - cut; s++) run.push(p[(c.i + s) % n]); // skip what the blur rounded off
      run.push({ x: d.x, y: d.y });
      runs.push(run);
    });
    for (const run of runs) vertices.push(...fitRun(run, tol, 2));
    if (vertices.length < 2) continue;
    out.push({ vertices, area });
  }
  return out;
}

/** An image's grey levels, see-through parts counting as white paper. */
export function imageGray(img, maxDim = 1600) {
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(2, Math.round(img.naturalWidth * scale)), h = Math.max(2, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h), gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114) / 255;
  return { gray, w, h, scale };
}

/** Outlines in mm where the reference image lies: [{ vertices, area (mm²) }]. */
export function placeTrace(outlines, scale, refImage) {
  const k = (refImage.mmPerPixel || 0.1) / scale, ox = refImage.x || 0, oy = refImage.y || 0;
  return outlines.map(o => ({ area: o.area * k * k, vertices: o.vertices.map(v => ({ x: ox + v.x * k, y: oy + v.y * k, bulge: v.bulge })) }));
}
