import * as THREE from 'three';
import { woodPiece, pieceGrid } from './woodMesh';
import { run } from '../../cam/background';

// The 3D view's board is one grid, so close up its cells show as blocks. Once
// the view is close enough for that and holds still, the part on screen (and
// some around it, for the next small move) is carved again on a finer grid.

const CELLS = 1300000, STILL = 900; // cells in the fine piece; ms without movement
const BLOCKY = 2.2;  // sharpen when a cell of the board is this many pixels wide
const AROUND = 0.25; // extra on each side, as a part of what is on screen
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
  const w = a.x1 - a.x0, h = a.y1 - a.y0, pixel = 2 * t * tan / height;
  if (!(w > 0.5 && h > 0.5) || wd.res < pixel * BLOCKY) return null;
  const b = { x0: Math.max(wd.area.x0, a.x0 - w * AROUND), y0: Math.max(wd.area.y0, a.y0 - h * AROUND), x1: Math.min(wd.area.x1, a.x1 + w * AROUND), y1: Math.min(wd.area.y1, a.y1 + h * AROUND) };
  // fine: what this view could use with nothing extra around it.
  const res = Math.max(0.015, pixel, Math.sqrt((b.x1 - b.x0) * (b.y1 - b.y0) / CELLS)), fine = Math.max(0.015, pixel, Math.sqrt(w * h / CELLS));
  return res < wd.res / 1.3 ? { ...b, res, fine, seen: a } : null;
}

const drop = wd => {
  if (!wd.piece) return false;
  wd.group.remove(wd.piece.mesh); wd.piece.dispose(); wd.piece = null;
  wd.gap.value.set(0, 0, 0, 0);
  return true;
};
const stopNext = wd => { wd.next?.task.cancel(); wd.next = null; };
const covers = (had, v) => had.res <= v.fine * 1.6 && had.x0 <= v.seen.x0 + 0.01 && had.y0 <= v.seen.y0 + 0.01 && had.x1 >= v.seen.x1 - 0.01 && had.y1 >= v.seen.y1 - 0.01;

/**
 * Call every frame with the board (buildWood's result). True when the picture
 * changed. The work is done in the background, so nothing waits for it.
 */
export function sharpen(wd, { camera, height, busy, now, redraw }) {
  if (busy) { stopNext(wd); wd.seen = null; return drop(wd); }
  // Still = moved less than anyone would notice; the view keeps gliding for a moment after a drag.
  const at = [...camera.position.toArray(), ...camera.quaternion.toArray(), height], slack = Math.abs(camera.position.y - wd.topZ) * 0.003 + 0.01;
  if (!wd.seen || at.some((v, k) => Math.abs(v - wd.seen[k]) > (k < 3 ? slack : k < 7 ? 0.002 : 0.5))) {
    wd.seen = at; wd.since = now; wd.asked = false;
    return false;
  }
  if (wd.asked || now - wd.since < STILL) return false;
  wd.asked = true;
  const v = wanted(wd, camera, height);
  if (!v || (wd.piece && covers(wd.pieceView, v)) || (wd.next && covers(wd.next.view, v))) return false;
  stopNext(wd);
  const view = { x0: v.x0, y0: v.y0, x1: v.x1, y1: v.y1, res: v.res }, { W, H } = pieceGrid(view, v.res);
  const next = wd.next = { view, task: run('wood', 'piece', { view, W, H, count: wd.i }) };
  next.task.done.then(r => {
    if (!r || wd.next !== next) return;
    wd.next = null;
    drop(wd);
    wd.piece = woodPiece(view, v.res, wd, r);
    wd.pieceView = view;
    wd.group.add(wd.piece.mesh);
    const m = view.res * 1.5; // the pieces lap a little, so no gap shows
    wd.gap.value.set(view.x0 + m, -view.y1 + m * 2, view.x1 - m * 2, -view.y0 - m);
    redraw();
  }, () => { if (wd.next === next) wd.next = null; });
  return false;
}
