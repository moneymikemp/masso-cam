import * as THREE from 'three';
import { createSim } from '../../cam/cutSim';

// The board for the 3D view: Cut Preview's simulator drawn as a solid block.
// The grid of cut depths is a texture that lifts the vertices of a flat mesh,
// so showing more cutting only means sending the texture again.
// World (X right, Y back, Z up) → three.js (x, z up, -y).

const MAX_CELLS = 450000;
// Light from the front left and above, where the view opens.
const L = [-0.5, -0.38, 0.78], LL = Math.hypot(...L);
const lit = nz => 0.46 + 0.62 * nz;
const LIGHT = `
  vec3 shade(vec3 n, float d) {
    float l = max(0.0, dot(normalize(n), normalize(vec3(${L.map(v => v.toFixed(2)).join(', ')}))));
    return vec3(0.87, 0.706, 0.494) * (0.46 + 0.62 * l) * (1.0 - 0.22 * min(1.0, d / uDeep));
  }`;

const topVert = `
  uniform sampler2D uDepth; uniform vec2 uCells; uniform float uThick, uBottom;
  attribute float low; varying float vD; varying vec2 vUv, vAt;
  void main() {
    vUv = uv; vAt = position.xz;
    float d = min(texture2D(uDepth, uv).r, uThick);
    vD = d;
    float down = max(d, low * uThick);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x, position.y - (uBottom > 0.5 ? uThick : down), position.z, 1.0);
  }`;
const topFrag = `
  uniform sampler2D uDepth, uHit; uniform vec2 uCells; uniform float uRes, uThick, uDeep, uBottom, uSide, uFine;
  varying float vD; varying vec2 vUv, vAt; uniform vec4 uGap;
  ${LIGHT}
  void main() {
    // A finer piece stands in here (sharpWood.js).
    if (uBottom < 0.5 && uSide < 0.5 && vAt.x > uGap.x && vAt.y > uGap.y && vAt.x < uGap.z && vAt.y < uGap.w) discard;
    float here = texture2D(uDepth, vUv).r;
    if ((uBottom > 0.5 ? here : vD) >= uThick - 0.01) discard;
    if (uSide > 0.5) { gl_FragColor = vec4(vec3(0.62, 0.49, 0.33), 1.0); return; }
    if (uBottom > 0.5) { gl_FragColor = vec4(vec3(0.5, 0.4, 0.27), 1.0); return; }
    vec2 s = 1.0 / uCells;
    // Slope over a few cells each way, so walls don't pick up the grid's stairs.
    float gx = 0.0, gy = 0.0;
    // The finer piece has small enough cells to look at the nearest ones only.
    int n = uFine > 0.5 ? 1 : 2;
    for (int k = -2; k <= 2; k++) {
      if (k < -n || k > n) continue;
      float o = float(k);
      for (int m = 1; m <= 2; m++) {
        if (m > n) break;
        float r = float(m);
        gx += texture2D(uDepth, vUv + vec2(-r, o) * s).r - texture2D(uDepth, vUv + vec2(r, o) * s).r;
        gy += texture2D(uDepth, vUv + vec2(o, -r) * s).r - texture2D(uDepth, vUv + vec2(o, r) * s).r;
      }
    }
    float sum = uFine > 0.5 ? 3.0 : 15.0;
    gx /= sum; gy /= sum;
    vec3 c = shade(vec3(-gx / (2.0 * uRes), -gy / (2.0 * uRes), 1.0), vD);
    if (texture2D(uHit, vUv).r > 0.0) c = vec3(1.0, 0.18, 0.14);
    gl_FragColor = vec4(c, 1.0);
  }`;

/** Wood the cuts reach, kept inside the stock: { x0, y0, x1, y1 } */
function cutArea(passes, topZ, board) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of passes) {
    for (let i = 1; i < p.moves.length; i++) {
      const a = p.moves[i - 1], b = p.moves[i], d = topZ - Math.min(a.z, b.z);
      if (d <= 0) continue;
      const r = p.cutter.reach(d) + 2;
      x0 = Math.min(x0, a.x - r, b.x - r); x1 = Math.max(x1, a.x + r, b.x + r);
      y0 = Math.min(y0, a.y - r, b.y - r); y1 = Math.max(y1, a.y + r, b.y + r);
    }
  }
  if (!isFinite(x0)) return null;
  if (!board) return { x0: x0 - 5, y0: y0 - 5, x1: x1 + 5, y1: y1 + 5 };
  const a = { x0: Math.max(x0, board.x0), y0: Math.max(y0, board.y0), x1: Math.min(x1, board.x1), y1: Math.min(y1, board.y1) };
  return a.x1 - a.x0 > 0.5 && a.y1 - a.y0 > 0.5 ? a : null;
}

/** Just the cut surface over a rectangle, for a closer look: { mesh, sim, refresh, dispose } */
export function woodPiece(area, res, { topZ, board, thick, deep }) {
  const W = Math.max(2, Math.floor((area.x1 - area.x0) / res) + 1), H = Math.max(2, Math.floor((area.y1 - area.y0) / res) + 1), n = W * H;
  const sim = createSim({ x0: area.x0, y0: area.y0, res, W, H }, topZ, board);
  const texture = (data, type) => { const t = new THREE.DataTexture(data, W, H, THREE.RedFormat, type); t.unpackAlignment = type === THREE.FloatType ? 4 : 1; return t; };
  const depthTex = texture(sim.depth, THREE.FloatType), hitTex = texture(sim.hit, THREE.UnsignedByteType);
  const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), idx = new Uint32Array((W - 1) * (H - 1) * 6);
  for (let j = 0, q = 0; j < H; j++) for (let i = 0; i < W; i++, q++) {
    pos[q * 3] = area.x0 + i * res; pos[q * 3 + 1] = topZ; pos[q * 3 + 2] = -(area.y0 + j * res);
    uv[q * 2] = (i + 0.5) / W; uv[q * 2 + 1] = (j + 0.5) / H;
  }
  for (let j = 0, k = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
    const a = j * W + i, c = a + W;
    idx[k++] = a; idx[k++] = a + 1; idx[k++] = c; idx[k++] = a + 1; idx[k++] = c + 1; idx[k++] = c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('low', new THREE.BufferAttribute(new Float32Array(n), 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    vertexShader: topVert, fragmentShader: topFrag, side: THREE.DoubleSide,
    uniforms: {
      uDepth: { value: depthTex }, uHit: { value: hitTex }, uCells: { value: new THREE.Vector2(W, H) }, uRes: { value: res },
      uThick: { value: thick }, uDeep: { value: deep }, uBottom: { value: 0 }, uSide: { value: 0 }, uFine: { value: 1 }, uGap: { value: new THREE.Vector4(0, 0, 0, 0) },
    },
  }));
  mesh.frustumCulled = false;
  return {
    mesh, sim,
    refresh() { depthTex.needsUpdate = true; hitTex.needsUpdate = true; },
    dispose() { g.dispose(); mesh.material.dispose(); depthTex.dispose(); hitTex.dispose(); },
  };
}

/** board: { x0, y0, x1, y1 } or null. Returns { group, sim, bounds, refresh, dispose } or null. */
export function buildWood(passes, topZ, board, thickness) {
  const area = cutArea(passes, topZ, board);
  if (!area) return null;
  const outer = board || area;
  let deep = 0.5;
  for (const p of passes) for (const m of p.moves) deep = Math.max(deep, topZ - m.z);
  const thick = thickness > 0 ? thickness : deep + 3;

  const w = area.x1 - area.x0, h = area.y1 - area.y0;
  const res = Math.max(0.04, Math.sqrt(w * h / MAX_CELLS), w / 4000, h / 4000);
  const W = Math.max(2, Math.round(w / res) + 1), H = Math.max(2, Math.round(h / res) + 1);
  const sim = createSim({ x0: area.x0, y0: area.y0, res, W, H }, topZ, board);
  const X1 = Math.abs(area.x0 + (W - 1) * res - area.x1) < res ? area.x1 : area.x0 + (W - 1) * res;
  const Y1 = Math.abs(area.y0 + (H - 1) * res - area.y1) < res ? area.y1 : area.y0 + (H - 1) * res;

  const px = i => (i === W - 1 ? X1 : area.x0 + i * res), py = j => (j === H - 1 ? Y1 : area.y0 + j * res);

  const depthTex = new THREE.DataTexture(sim.depth, W, H, THREE.RedFormat, THREE.FloatType);
  const hitTex = new THREE.DataTexture(sim.hit, W, H, THREE.RedFormat, THREE.UnsignedByteType);
  hitTex.unpackAlignment = 1;
  const refresh = () => { depthTex.needsUpdate = true; hitTex.needsUpdate = true; };
  refresh();

  const gap = { value: new THREE.Vector4(0, 0, 0, 0) };
  const material = (bottom, side) => new THREE.ShaderMaterial({
    vertexShader: topVert, fragmentShader: topFrag, side: THREE.DoubleSide,
    uniforms: {
      uGap: gap, uFine: { value: 0 },
      uDepth: { value: depthTex }, uHit: { value: hitTex }, uCells: { value: new THREE.Vector2(W, H) }, uRes: { value: res },
      uThick: { value: thick }, uDeep: { value: Math.min(deep, thick) }, uBottom: { value: bottom ? 1 : 0 }, uSide: { value: side ? 1 : 0 },
    },
  });
  const mesh = (pos, uv, low, index, mat) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('low', new THREE.BufferAttribute(low, 1));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    const m = new THREE.Mesh(g, mat);
    m.frustumCulled = false; // the shader moves the vertices
    return m;
  };
  const group = new THREE.Group();

  // Cut surface, and the same grid again as the underside (holes show through both).
  const n = W * H, pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), idx = new Uint32Array((W - 1) * (H - 1) * 6);
  for (let j = 0, q = 0; j < H; j++) for (let i = 0; i < W; i++, q++) {
    pos[q * 3] = px(i); pos[q * 3 + 1] = topZ; pos[q * 3 + 2] = -py(j);
    uv[q * 2] = (i + 0.5) / W; uv[q * 2 + 1] = (j + 0.5) / H;
  }
  for (let j = 0, k = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
    const a = j * W + i, c = a + W;
    idx[k++] = a; idx[k++] = a + 1; idx[k++] = c; idx[k++] = a + 1; idx[k++] = c + 1; idx[k++] = c;
  }
  const top = mesh(pos, uv, new Float32Array(n), idx, material(false, false));
  const under = new THREE.Mesh(top.geometry, material(true, false));
  under.frustumCulled = false;
  group.add(top, under);

  // Sides of the cut area, following the surface where a cut runs off the edge.
  const ring = [];
  for (let i = 0; i < W; i++) ring.push([i, 0]);
  for (let j = 1; j < H; j++) ring.push([W - 1, j]);
  for (let i = W - 2; i >= 0; i--) ring.push([i, H - 1]);
  for (let j = H - 2; j >= 0; j--) ring.push([0, j]);
  const sp = new Float32Array(ring.length * 6), su = new Float32Array(ring.length * 4), sl = new Float32Array(ring.length * 2), si = [];
  ring.forEach(([i, j], k) => {
    for (let s = 0; s < 2; s++) {
      const v = k * 2 + s;
      sp.set([px(i), topZ, -py(j)], v * 3);
      su.set([(i + 0.5) / W, (j + 0.5) / H], v * 2);
      sl[v] = s;
    }
    const next = ring[k + 1]; // only where the cut area meets the edge of the board
    const edge = next && ((i === 0 && next[0] === 0 && area.x0 - outer.x0 < 0.02) || (i === W - 1 && next[0] === W - 1 && outer.x1 - X1 < 0.02)
      || (j === 0 && next[1] === 0 && area.y0 - outer.y0 < 0.02) || (j === H - 1 && next[1] === H - 1 && outer.y1 - Y1 < 0.02));
    if (edge) si.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
  });
  group.add(mesh(sp, su, sl, new Uint32Array(si), material(false, true)));

  // The rest of the board is uncut, so plain blocks around the cut area do.
  const face = new THREE.Color().setRGB(...[0.87, 0.706, 0.494].map(v => v * lit(L[2] / LL)));
  const flat = c => new THREE.ShaderMaterial({
    uniforms: { c: { value: c } }, side: THREE.DoubleSide,
    vertexShader: 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader: 'uniform vec3 c;void main(){gl_FragColor=vec4(c,1.0);}',
  });
  const topMat = flat(face), lowMat = flat(new THREE.Color().setRGB(0.5, 0.4, 0.27)), sideMat = flat(new THREE.Color().setRGB(0.62, 0.49, 0.33));
  const none = new THREE.MeshBasicMaterial({ visible: false }); // faces inside the board
  const same = (a, b) => Math.abs(a - b) < 0.02;
  const block = (x0, y0, x1, y1) => {
    if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return;
    const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, thick, y1 - y0), [
      same(x1, outer.x1) ? sideMat : none, same(x0, outer.x0) ? sideMat : none, topMat, lowMat,
      same(y0, outer.y0) ? sideMat : none, same(y1, outer.y1) ? sideMat : none,
    ]);
    m.position.set((x0 + x1) / 2, topZ - thick / 2, -(y0 + y1) / 2);
    group.add(m);
  };
  // Lapped a cell over the uncut rim, or hairline seams show.
  block(outer.x0, outer.y0, area.x0 + (area.x0 > outer.x0 ? res : 0), outer.y1);
  block(X1 - (X1 < outer.x1 - 0.01 ? res : 0), outer.y0, outer.x1, outer.y1);
  block(area.x0, outer.y0, X1, area.y0 + (area.y0 > outer.y0 ? res : 0));
  block(area.x0, Y1 - (Y1 < outer.y1 - 0.01 ? res : 0), X1, outer.y1);

  return {
    group, sim, refresh, gap, area, res, topZ, board, thick, deep: Math.min(deep, thick),
    bounds: { minX: outer.x0, maxX: outer.x1, minY: outer.y0, maxY: outer.y1, minZ: topZ - thick, maxZ: topZ },
    dispose() {
      this.piece?.dispose(); this.next?.piece.dispose();
      group.traverse(o => { o.geometry?.dispose(); [].concat(o.material || []).forEach(m => m.dispose()); });
      depthTex.dispose(); hitTex.dispose();
    },
  };
}

/** Steps of a job in order, each knowing its cutter: [{ fx,fy,fz,tx,ty,tz, segDist, cumDist, pass, rapid }] */
export function cutSteps(passes) {
  const waypoints = [], ends = [];
  let cumDist = 0;
  passes.forEach((p, pass) => {
    for (let i = 1; i < p.moves.length; i++) {
      const a = p.moves[i - 1], b = p.moves[i], segDist = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      if (segDist < 1e-6) continue;
      cumDist += segDist;
      waypoints.push({ fx: a.x, fy: a.y, fz: a.z, tx: b.x, ty: b.y, tz: b.z, segDist, cumDist, pass, rapid: b.rapid });
    }
    ends.push(cumDist);
  });
  return { waypoints, totalDist: cumDist, ends };
}

/** The bit in its real shape, tip at the origin. */
export function bitGeometry(cutter) {
  const R = Math.min(cutter.R, 40), pts = [new THREE.Vector2(0, 0)];
  for (let i = 1; i <= 24; i++) { const e = R * i / 24; pts.push(new THREE.Vector2(e, cutter.height(e))); }
  const top = pts[pts.length - 1].y;
  pts.push(new THREE.Vector2(R, top + Math.max(12, R * 4)), new THREE.Vector2(0, top + Math.max(12, R * 4)));
  if (cutter.te > 0 && !cutter.ball) pts.splice(1, 0, new THREE.Vector2(Math.min(cutter.te, R), 0));
  return new THREE.LatheGeometry(pts.sort((a, b) => a.y - b.y || (a.y > top ? b.x - a.x : a.x - b.x)), 32);
}
