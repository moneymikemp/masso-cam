import * as THREE from 'three';
import { woodPiece } from './woodMesh';

// The 3D view's board is one grid, so close up its cells show as blocks. When
// the view holds still, the part on screen is carved again on a finer grid and
// put in place of the coarse one, as Cut Preview does.

const CELLS = 1100000, STILL = 250; // cells in the fine piece; ms without movement
const ray = new THREE.Raycaster(), MID = new THREE.Vector2(0, 0);
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(c => new THREE.Vector2(...c));

/** The rectangle being looked at and the grid it deserves, or null when the board's own grid is good enough. */
function wanted(wd, camera, height) {
  ray.setFromCamera(MID, camera);
  const { origin: o, direction: d } = ray.ray;
  if (Math.abs(d.y) < 0.05) return null;
  let z = wd.topZ, x = 0, y = 0, t = 0;
  for (let k = 0; k < 4; k++) { // settle on the surface in the middle of the screen
    t = (z - o.y) / d.y; x = o.x + d.x * t; y = -(o.z + d.z * t);
    const i = Math.round((x - wd.area.x0) / wd.res), j = Math.round((y - wd.area.y0) / wd.res);
    z = wd.topZ - (i >= 0 && j >= 0 && i < wd.sim.W && j < wd.sim.H ? Math.min(wd.sim.depth[j * wd.sim.W + i], wd.thick) : 0);
  }
  if (t <= 0) return null;
  // Everything on screen, from the four corners down to the bottom of the wood (but not off to the horizon).
  const tan = Math.tan(camera.fov * Math.PI / 360), most = t * tan * Math.max(1, camera.aspect) * 3;
  const a = { x0: x, y0: y, x1: x, y1: y };
  for (const c of CORNERS) {
    ray.setFromCamera(c, camera);
    const q = ray.ray;
    for (const level of [wd.topZ, wd.topZ - Math.min(wd.deep, wd.thick)]) {
      const s = (level - q.origin.y) / q.direction.y, far = !(s > 0);
      const px = q.origin.x + q.direction.x * (far ? 1e6 : s), py = -(q.origin.z + q.direction.z * (far ? 1e6 : s));
      a.x0 = Math.min(a.x0, Math.max(px, x - most)); a.x1 = Math.max(a.x1, Math.min(px, x + most));
      a.y0 = Math.min(a.y0, Math.max(py, y - most)); a.y1 = Math.max(a.y1, Math.min(py, y + most));
    }
  }
  a.x0 = Math.max(wd.area.x0, a.x0); a.y0 = Math.max(wd.area.y0, a.y0); a.x1 = Math.min(wd.area.x1, a.x1); a.y1 = Math.min(wd.area.y1, a.y1);
  const w = a.x1 - a.x0, h = a.y1 - a.y0;
  if (!(w > 0.5 && h > 0.5)) return null;
  const res = Math.max(0.015, 2 * t * tan / height, Math.sqrt(w * h / CELLS));
  return res < wd.res / 1.3 ? { ...a, res } : null;
}

const touches = (s, r, v) => (s.fx < s.tx ? s.tx : s.fx) + r > v.x0 && (s.fx < s.tx ? s.fx : s.tx) - r < v.x1 && (s.fy < s.ty ? s.ty : s.fy) + r > v.y0 && (s.fy < s.ty ? s.fy : s.ty) - r < v.y1;

/** Running total of the work in each step (area swept, plus a little for every step), for an even percentage. */
export function workSoFar(waypoints, count, passes, topZ, res, view = null) {
  const sum = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) {
    const s = waypoints[i], c = passes[s.pass].cutter, deep = topZ - Math.min(s.fz, s.tz);
    let w = 0.02;
    if (deep > 0 && (!view || touches(s, Math.min(c.R, 60), view))) { const r = Math.min(c.reach(deep), 60) + res; w += (s.segDist + 2 * r) * 2 * r / (res * res) * 0.01 + 1; }
    sum[i + 1] = sum[i] + w;
  }
  return sum;
}

const drop = wd => {
  if (!wd.piece) return false;
  wd.group.remove(wd.piece.mesh); wd.piece.dispose(); wd.piece = null;
  wd.gap.value.set(0, 0, 0, 0);
  return true;
};
const stopNext = wd => { wd.next?.piece.dispose(); wd.next = null; };

/** Call every frame with the board (buildWood's result). True when the picture changed. */
export function sharpen(wd, { waypoints, camera, height, busy, now }) {
  if (busy) { stopNext(wd); wd.seen = null; return drop(wd); }
  // Still = moved less than anyone would notice; the view keeps gliding for a moment after a drag.
  const at = [...camera.position.toArray(), ...camera.quaternion.toArray(), height], slack = Math.abs(camera.position.y - wd.topZ) * 0.003 + 0.01;
  if (!wd.seen || at.some((v, k) => Math.abs(v - wd.seen[k]) > (k < 3 ? slack : k < 7 ? 0.002 : 0.5))) {
    wd.seen = at; wd.since = now; wd.asked = false;
    stopNext(wd);
    return false;
  }
  if (!wd.next) {
    if (wd.asked || now - wd.since < STILL) return false;
    wd.asked = true;
    const v = wanted(wd, camera, height);
    if (!v) return drop(wd);
    const had = wd.pieceView;
    if (wd.piece && had.res <= v.res * 1.15 && had.x0 <= v.x0 + 0.01 && had.y0 <= v.y0 + 0.01 && had.x1 >= v.x1 - 0.01 && had.y1 >= v.y1 - 0.01) return false;
    wd.next = { piece: woodPiece(v, v.res, wd), view: v, i: 0, work: workSoFar(waypoints, wd.i, wd.passes, wd.topZ, v.res, v) };
    return false;
  }
  const { piece, view } = wd.next, t0 = performance.now();
  while (wd.next.i < wd.i) {
    const s = waypoints[wd.next.i++], c = wd.passes[s.pass].cutter, r = Math.min(c.R, 60);
    if (touches(s, r, view)) {
      piece.sim.carve({ x: s.fx, y: s.fy, z: s.fz }, { x: s.tx, y: s.ty, z: s.tz }, c, s.rapid);
    }
    if ((wd.next.i & 63) === 0 && performance.now() - t0 > 45) return false;
  }
  drop(wd);
  piece.refresh();
  wd.group.add(piece.mesh);
  wd.piece = piece; wd.pieceView = view; wd.next = null;
  const m = view.res * 1.5; // the pieces lap a little, so no gap shows
  wd.gap.value.set(view.x0 + m, -view.y1 + m * 2, view.x1 - m * 2, -view.y0 - m);
  return true;
}
