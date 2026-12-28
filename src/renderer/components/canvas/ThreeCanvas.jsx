import React, { useEffect, useMemo, useRef, useCallback, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { useApp, getDefaultParams, stockLowerLeft } from '../../store/AppContext';
import { pickStl } from '../../cam/stlFile';
import { previewPasses } from '../../cam/cutSim';
import { buildWood, cutSteps, bitGeometry } from './woodMesh';
import { sharpen, workSoFar } from './sharpWood';
import { tBack, tLine, tText, drawColor, getTheme, useTheme } from '../../theme';

const lineColor = c => drawColor(`#${c.toString(16).padStart(6, '0')}`);

// Coordinate mapping: world (X right, Y forward, Z up) → Three.js (X right, Y up, Z toward viewer)
function wx(x) { return x; }
function wy(z) { return z ?? 0; }
function wz(y) { return -(y ?? 0); }

const COLORS = {
  get bg() { return getTheme() === 'light' ? 0xdfe2e9 : 0x0a0a1e; },
  get grid1() { return getTheme() === 'light' ? 0xc3c7d3 : 0x1a1a36; },
  get grid2() { return getTheme() === 'light' ? 0xd1d4de : 0x141428; },
  get stockFace() { return getTheme() === 'light' ? 0xc79a5a : 0x1a2a40; },
  stockEdge: 0x3355aa,
  get rapid() { return getTheme() === 'light' ? 0x8a97b4 : 0x2a3a5a; },
  plunge:    0xcc6622,
};

const OP_PALETTE = [
  0x22aaaa, 0x44cc55, 0xdd4444, 0xddcc22, 0x4488dd,
  0xcc44cc, 0xdd8822, 0x44ccaa, 0xaa55dd, 0xdd6644,
];

// ── Geometry builders ────────────────────────────────────────────────────────

// Push arc segments for a bulge-encoded polyline edge into verts array.
// bulge = tan(θ/4), positive = CCW, negative = CW (DXF convention).
function pushBulgeArc(verts, x1, y1, x2, y2, bulge, Z) {
  const dx = x2 - x1, dy = y2 - y1;
  const c = Math.sqrt(dx * dx + dy * dy);
  if (c < 1e-9) return;
  const absB  = Math.abs(bulge);
  const theta = 4 * Math.atan(absB);                   // total included angle
  const r     = c / (2 * Math.sin(theta / 2));
  const d     = r * Math.cos(theta / 2);               // negative for major arcs
  const alpha = Math.atan2(dy, dx);
  const perpA = alpha + (bulge > 0 ? Math.PI / 2 : -Math.PI / 2);
  const cx    = (x1 + x2) / 2 + d * Math.cos(perpA);
  const cy    = (y1 + y2) / 2 + d * Math.sin(perpA);
  const sa    = Math.atan2(y1 - cy, x1 - cx);
  let   ea    = Math.atan2(y2 - cy, x2 - cx);
  if (bulge > 0 && ea < sa) ea += Math.PI * 2;
  if (bulge < 0 && ea > sa) ea -= Math.PI * 2;
  const steps = Math.max(4, Math.ceil(Math.abs(ea - sa) / (Math.PI * 2) * 96));
  for (let i = 0; i < steps; i++) {
    const a0 = sa + (i / steps) * (ea - sa), a1 = sa + ((i + 1) / steps) * (ea - sa);
    verts.push(wx(cx + Math.cos(a0) * r), wy(Z), wz(cy + Math.sin(a0) * r),
               wx(cx + Math.cos(a1) * r), wy(Z), wz(cy + Math.sin(a1) * r));
  }
}

function buildEntityLines(entities, topZ) {
  if (!entities?.length) return null;
  const verts = [];
  const Z    = topZ + 0.05;
  const SEGS = 96;

  for (const e of entities) {
    switch (e.type) {
      case 'line':
        verts.push(wx(e.start.x), wy(Z), wz(e.start.y),
                   wx(e.end.x),   wy(Z), wz(e.end.y));
        break;

      case 'circle':
        for (let i = 0; i < SEGS; i++) {
          const a0 = (i / SEGS) * Math.PI * 2, a1 = ((i + 1) / SEGS) * Math.PI * 2;
          verts.push(wx(e.center.x + Math.cos(a0) * e.radius), wy(Z), wz(e.center.y + Math.sin(a0) * e.radius),
                     wx(e.center.x + Math.cos(a1) * e.radius), wy(Z), wz(e.center.y + Math.sin(a1) * e.radius));
        }
        break;

      case 'arc': {
        let sa = e.startAngle ?? 0, ea = e.endAngle ?? Math.PI * 2;
        if (ea < sa) ea += Math.PI * 2;
        const steps = Math.max(4, Math.ceil(((ea - sa) / (Math.PI * 2)) * SEGS));
        for (let i = 0; i < steps; i++) {
          const a0 = sa + (i / steps) * (ea - sa), a1 = sa + ((i + 1) / steps) * (ea - sa);
          verts.push(wx(e.center.x + Math.cos(a0) * e.radius), wy(Z), wz(e.center.y + Math.sin(a0) * e.radius),
                     wx(e.center.x + Math.cos(a1) * e.radius), wy(Z), wz(e.center.y + Math.sin(a1) * e.radius));
        }
        break;
      }

      case 'polyline': {
        const vts = e.vertices || [];
        for (let i = 0; i < vts.length - 1; i++) {
          const v1 = vts[i], v2 = vts[i + 1];
          const b  = v1.bulge ?? 0;
          if (Math.abs(b) < 1e-6)
            verts.push(wx(v1.x), wy(Z), wz(v1.y), wx(v2.x), wy(Z), wz(v2.y));
          else
            pushBulgeArc(verts, v1.x, v1.y, v2.x, v2.y, b, Z);
        }
        if (e.closed && vts.length > 1) {
          const last = vts[vts.length - 1], first = vts[0];
          const b = last.bulge ?? 0;
          if (Math.abs(b) < 1e-6)
            verts.push(wx(last.x), wy(Z), wz(last.y), wx(first.x), wy(Z), wz(first.y));
          else
            pushBulgeArc(verts, last.x, last.y, first.x, first.y, b, Z);
        }
        break;
      }

      case 'ellipse': {
        const rot = e.rotation ?? 0, cosR = Math.cos(rot), sinR = Math.sin(rot);
        for (let i = 0; i < SEGS; i++) {
          const a0 = (i / SEGS) * Math.PI * 2, a1 = ((i + 1) / SEGS) * Math.PI * 2;
          const lx0 = e.rx * Math.cos(a0), ly0 = e.ry * Math.sin(a0);
          const lx1 = e.rx * Math.cos(a1), ly1 = e.ry * Math.sin(a1);
          verts.push(wx(e.center.x + lx0 * cosR - ly0 * sinR), wy(Z), wz(e.center.y + lx0 * sinR + ly0 * cosR),
                     wx(e.center.x + lx1 * cosR - ly1 * sinR), wy(Z), wz(e.center.y + lx1 * sinR + ly1 * cosR));
        }
        break;
      }

      default: break;
    }
  }

  if (verts.length < 6) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  const lines = new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ color: 0x2255aa, opacity: 0.55, transparent: true }),
  );
  lines.userData.managed = true;
  return lines;
}

function buildStockMesh(stockConfig) {
  const { width, length, thickness, topZ, datum,
          stockOriginX: ox = 0, stockOriginY: oy = 0 } = stockConfig;
  if (!width || !length || !thickness) return null;

  const xFrac = datum[1] === 'l' ? 0 : datum[1] === 'c' ? 0.5 : 1;
  const yFrac = datum[0] === 'b' ? 0 : datum[0] === 'm' ? 0.5 : 1;
  const minX  = ox - xFrac * width,  maxX = minX + width;
  const minY  = oy - yFrac * length, maxY = minY + length;
  const minZ  = topZ - thickness,    maxZ = topZ;

  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const geo  = new THREE.BoxGeometry(width, thickness, length);
  const mat  = new THREE.MeshBasicMaterial({ color: COLORS.stockFace, opacity: 0.18, transparent: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(wx(cx), wy(cz), wz(cy));

  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geo),
    new THREE.LineBasicMaterial({ color: COLORS.stockEdge, opacity: 0.6, transparent: true }),
  );
  edges.position.copy(mesh.position);

  const group = new THREE.Group();
  group.add(mesh); group.add(edges);
  group.userData.managed = true;
  return { group, bounds: { minX, maxX, minY, maxY, minZ, maxZ } };
}

function computeZLevels(operations) {
  const zSet = new Set();
  for (const op of operations) {
    if (!op.enabled || !op.toolpath) continue;
    const moveLists = op.toolpath.subToolpaths?.length
      ? op.toolpath.subToolpaths.map(st => st.moves) : [op.toolpath.moves];
    for (const moves of moveLists) {
      if (!moves) continue;
      let curZ = 0;
      for (const m of moves) {
        if (m.z !== undefined) curZ = m.z;
        if (m.type === 'feed') zSet.add(Math.round(curZ * 1000) / 1000);
      }
    }
  }
  return [...zSet].sort((a, b) => b - a);
}

function buildToolpathLines(operations, showRapids, zSliderPos) {
  const SNAP = 0.001;
  const zLevels = computeZLevels(operations);
  const filterZIndex = zSliderPos === 0 ? null : zSliderPos - 1;
  const groups = [];
  let opIdx = 0;

  for (const op of operations) {
    if (!op.enabled || !op.toolpath) continue;
    const feedColor = OP_PALETTE[opIdx % OP_PALETTE.length];
    opIdx++;

    const moveLists = op.toolpath.subToolpaths?.length
      ? op.toolpath.subToolpaths.map(st => st.moves) : [op.toolpath.moves];

    for (const moves of moveLists) {
      if (!moves?.length) continue;
      const rapidVerts = [], feedVerts = [], plungeVerts = [];
      let px = 0, py = 0, pz = 0;

      for (const m of moves) {
        const x = m.x ?? px, y = m.y ?? py, z = m.z ?? pz;
        if (m.type === 'rapid') {
          if (showRapids && filterZIndex === null)
            rapidVerts.push(wx(px), wy(pz), wz(py), wx(x), wy(z), wz(y));
        } else if (m.type === 'feed') {
          const zi = zLevels.findIndex(zl => Math.abs(zl - z) < SNAP);
          const inRange = filterZIndex === null || (zi >= 0 && zi <= filterZIndex);
          if (inRange) {
            const isPlunge = x === px && y === py && z !== pz;
            (isPlunge ? plungeVerts : feedVerts).push(wx(px), wy(pz), wz(py), wx(x), wy(z), wz(y));
          }
        }
        px = x; py = y; pz = z;
      }

      const addSegs = (verts, color) => {
        if (verts.length < 6) return;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
        const s = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: lineColor(color) }));
        s.userData.managed = true;
        groups.push(s);
      };
      addSegs(rapidVerts,  COLORS.rapid);
      addSegs(feedVerts,   feedColor);
      addSegs(plungeVerts, COLORS.plunge);
    }
  }
  return groups;
}

// Build flat waypoint list for simulation — one entry per move segment
function buildWaypoints(operations) {
  const waypoints = [];
  let cumDist = 0, px = 0, py = 0, pz = 0;

  for (const op of operations) {
    if (!op.enabled || !op.toolpath) continue;
    const moveLists = op.toolpath.subToolpaths?.length
      ? op.toolpath.subToolpaths.map(st => st.moves) : [op.toolpath.moves];

    for (const moves of moveLists) {
      if (!moves?.length) continue;
      for (const m of moves) {
        const x = m.x ?? px, y = m.y ?? py, z = m.z ?? pz;
        const segDist = Math.hypot(x - px, y - py, z - pz);
        if (segDist > 0.001) {
          cumDist += segDist;
          waypoints.push({ fx: px, fy: py, fz: pz, tx: x, ty: y, tz: z, segDist, cumDist });
        }
        px = x; py = y; pz = z;
      }
    }
  }
  return { waypoints, totalDist: cumDist };
}

// Find interpolated tool position at distance `dist` along the waypoints
function interpolatePosition(dist, waypoints) {
  if (!waypoints.length) return null;
  let lo = 0, hi = waypoints.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (waypoints[mid].cumDist < dist) lo = mid + 1; else hi = mid;
  }
  const seg = waypoints[lo];
  const t = seg.segDist > 0 ? Math.max(0, Math.min(1, (dist - (seg.cumDist - seg.segDist)) / seg.segDist)) : 0;
  return {
    x: seg.fx + (seg.tx - seg.fx) * t,
    y: seg.fy + (seg.ty - seg.fy) * t,
    z: seg.fz + (seg.tz - seg.fz) * t,
  };
}

// ── Component ────────────────────────────────────────────────────────────────

const BTN = {
  background: tBack('#111128'), border: `1px solid ${tLine('#2a2a50')}`, color: tText('#8888cc'),
  borderRadius: 3, padding: '4px 8px', fontSize: 11, cursor: 'pointer',
};
const BTN_ACTIVE = { ...BTN, background: tBack('#1a1a48'), borderColor: tLine('#5555cc'), color: tText('#bbbbff') };

export default function ThreeCanvas() {
  const { state, dispatch } = useApp();
  const { operations: allOperations, stockConfig, showToolpaths, showRapids, zSliderPos, entities, activeWorkspaceId, stlModel } = state;
  // Memoised: a new array each render would restart playback on every click.
  const operations = useMemo(() => allOperations.filter(op => (op.workspaceId ?? 'default') === activeWorkspaceId), [allOperations, activeWorkspaceId]);
  const passes = useMemo(() => previewPasses(operations, state.tools || []), [operations, state.tools]);
  const [view, setView] = useState('wood'); // 'wood' | 'paths'
  const wood = view === 'wood' && passes.length > 0;

  const theme = useTheme();
  const mountRef    = useRef(null);
  const rendererRef = useRef(null);
  const sceneRef    = useRef(null);
  const cameraRef   = useRef(null);
  const controlsRef = useRef(null);
  const frameRef    = useRef(null);
  const fittedRef   = useRef(false);
  const boundsRef   = useRef(null);
  const needRef     = useRef(true); // redraw on the next frame
  useEffect(() => { needRef.current = true; });

  // Simulation — all mutable state lives in a ref so the RAF loop never has stale closures
  const waypointsRef = useRef({ waypoints: [], totalDist: 0 });
  const simRef       = useRef({ playing: false, dist: 0, speed: 500 }); // speed = mm/s
  const toolSphereRef    = useRef(null);
  const lastTimeRef      = useRef(null);
  const progressBarRef   = useRef(null); // container for pointer events
  const progressFillRef  = useRef(null); // fill div — updated directly from RAF
  const progressLabelRef = useRef(null); // text label — updated directly from RAF
  const workRef          = useRef(null); // the "how far along" box, filled in from the RAF
  const isDraggingRef    = useRef(false);
  const woodRef          = useRef(null); // { ...buildWood(), i, at, snaps } — carved up to step i, distance at
  const stlMeshRef       = useRef(null);

  // React state only for UI re-renders
  const [simPlaying,  setSimPlaying]  = useState(false);
  const [simSpeed,    setSimSpeed]    = useState(500); // mm/s
  const [cutting,     setCutting]     = useState(false);
  const [passNow,     setPassNow]     = useState(-1);
  const [hasToolpath, setHasToolpath] = useState(false);

  // Keep simRef.speed in sync with slider
  useEffect(() => { simRef.current.speed = simSpeed; }, [simSpeed]);

  const fitCamera = useCallback((bounds) => {
    const camera = cameraRef.current, controls = controlsRef.current;
    if (!camera || !controls || !bounds) return;
    const cx = wx((bounds.minX + bounds.maxX) / 2);
    const cy = wy((bounds.minZ + bounds.maxZ) / 2);
    const cz = wz((bounds.minY + bounds.maxY) / 2);
    const size = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ, bounds.maxY - bounds.minY, 10);
    controls.target.set(cx, cy, cz);
    camera.position.set(cx + size * 0.22, cy + size * 1.15, cz + size * 1.0);
    controls.update();
  }, []);

  // Mount: renderer, scene, camera, controls, grid, tool sphere
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const w = mount.clientWidth || 800, h = mount.clientHeight || 600;
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 50000);
    camera.position.set(200, 200, 200);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(w, h);
    mount.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.addEventListener('change', () => { needRef.current = true; }); // the wheel moves the camera between frames
    controlsRef.current = controls;

    scene.add(new THREE.AxesHelper(25));
    scene.add(new THREE.AmbientLight(0xffffff, 0.5));
    const dir = new THREE.DirectionalLight(0xffffff, 0.7);
    dir.position.set(200, 400, 200);
    scene.add(dir);

    // The bit; its shape follows the pass being cut
    const toolViz = new THREE.Group();
    const bit = new THREE.Mesh(
      new THREE.CylinderGeometry(3, 3, 35, 16).translate(0, 17.5, 0),
      new THREE.MeshPhongMaterial({ color: 0xb8c4d0, emissive: 0x181c22, shininess: 90, side: THREE.DoubleSide }),
    );
    toolViz.add(bit);
    toolViz.userData.bit = bit;
    toolViz.visible = false;
    scene.add(toolViz);
    toolSphereRef.current = toolViz;

    lastTimeRef.current = performance.now();

    const animate = () => {
      frameRef.current = requestAnimationFrame(animate);

      const now = performance.now();
      const dt  = Math.min((now - lastTimeRef.current) / 1000, 0.1); // cap at 100ms
      lastTimeRef.current = now;

      // Advance simulation
      const sim = simRef.current;
      const { waypoints, totalDist } = waypointsRef.current;
      if (sim.playing && waypoints.length > 0) {
        sim.dist = Math.min(sim.dist + sim.speed * dt, totalDist);
        const pos = interpolatePosition(sim.dist, waypoints);
        if (pos && toolSphereRef.current) {
          toolSphereRef.current.position.set(wx(pos.x), wy(pos.z), wz(pos.y));
          toolSphereRef.current.visible = true;
        }
        if (sim.dist >= totalDist) {
          sim.playing = false;
          setSimPlaying(false);
        }
      }

      // Update progress bar DOM directly — avoid triggering React re-renders
      if (totalDist > 0) {
        const pct = Math.min(sim.dist / totalDist, 1);
        if (progressFillRef.current)
          progressFillRef.current.style.width = `${(pct * 100).toFixed(1)}%`;
        if (progressLabelRef.current) {
          const d = sim.dist, td = totalDist;
          const fmt = v => v >= 1000 ? `${(v / 1000).toFixed(2)}m` : `${v.toFixed(0)}mm`;
          progressLabelRef.current.textContent = `${(pct * 100).toFixed(0)}%  ·  ${fmt(d)} / ${fmt(td)}`;
        }
      }

      // Cut the wood up to where the bit is, a few milliseconds at a time.
      const wd = woodRef.current;
      if (wd && (wd.at !== sim.dist)) {
        if (sim.dist < wd.at) {
          let best = null;
          for (const sn of wd.snaps) if (sn.at <= sim.dist && (!best || sn.at > best.at)) best = sn;
          if (best) { wd.sim.restore(best.data); wd.i = best.i; wd.at = best.at; }
          else { wd.sim.depth.fill(0); wd.sim.hit.fill(0); wd.sim.hits.length = 0; wd.i = 0; wd.at = 0; }
        }
        const t0 = performance.now(), budget = sim.playing ? 14 : Math.min(120, Math.max(14, dt * 700));
        needRef.current = true;
        while (wd.i < waypoints.length && wd.at < sim.dist && performance.now() - t0 < budget) {
          const s = waypoints[wd.i], from = s.cumDist - s.segDist;
          const p = (wd.at - from) / s.segDist, q = Math.min(1, (sim.dist - from) / s.segDist);
          const pt = k => ({ x: s.fx + (s.tx - s.fx) * k, y: s.fy + (s.ty - s.fy) * k, z: s.fz + (s.tz - s.fz) * k });
          wd.sim.carve(pt(Math.max(0, p)), pt(q), wd.passes[s.pass].cutter, s.rapid);
          if (q < 1) { wd.at = sim.dist; break; }
          wd.i++; wd.at = s.cumDist;
          if (wd.ends.includes(wd.at) && wd.snaps.length < 12 && !wd.snaps.some(n => n.at === wd.at)) wd.snaps.push({ at: wd.at, i: wd.i, data: wd.sim.snapshot() });
        }
        if (wd.i >= waypoints.length) wd.at = Math.max(wd.at, sim.dist);
        wd.refresh();
        const behind = wd.at < sim.dist;
        if (behind !== wd.behind) { wd.behind = behind; setCutting(behind); }
      }
      // Zoomed in on finished wood: carve what is on screen again, finer.
      if (wd && sharpen(wd, { waypoints, camera, scene, height: mount.clientHeight, busy: sim.playing || wd.at !== sim.dist, now })) needRef.current = true;
      // How far along the drawing is, once it takes long enough to wonder.
      if (workRef.current) {
        const cutNow = wd && !sim.playing && wd.at < sim.dist, job = cutNow ? 'cut' : wd?.next ? 'fine' : null, w = workRef.current;
        if (job !== w.job) { w.job = job; w.since = now; }
        const show = !!job && now - w.since > 400;
        if (show !== !!w.on) { w.on = show; w.style.display = show ? 'block' : 'none'; }
        if (show) {
          if (cutNow && !wd.work) wd.work = workSoFar(waypoints, waypoints.length, wd.passes, wd.topZ, wd.res);
          const work = cutNow ? wd.work : wd.next.work, pct = Math.min(99, Math.floor(100 * work[cutNow ? wd.i : wd.next.i] / work[work.length - 1]));
          w.firstChild.textContent = `${cutNow ? 'Cutting the wood' : 'Sharpening the view'}… ${pct}%`;
          w.lastChild.firstChild.style.width = `${pct}%`;
        }
      }
      // Which pass the bit is in, and that pass's bit.
      if (waypoints.length) {
        const ends = waypointsRef.current.ends;
        const k = ends ? Math.min(ends.length - 1, ends.findIndex(e => sim.dist <= e + 1e-6)) : -1;
        if (k !== waypointsRef.current.now) {
          waypointsRef.current.now = k;
          setPassNow(k);
          const cutter = waypointsRef.current.passes?.[k]?.cutter;
          if (cutter && toolSphereRef.current) {
            const bit = toolSphereRef.current.userData.bit;
            bit.geometry.dispose();
            bit.geometry = bitGeometry(cutter);
          }
        }
        if (toolSphereRef.current && sim.dist >= totalDist && woodRef.current) toolSphereRef.current.visible = false;
      }

      // Draw only when something moved.
      if (controls.update() || sim.playing || needRef.current) {
        needRef.current = false;
        renderer.render(scene, camera);
      }
    };
    animate();

    const ro = new ResizeObserver(() => {
      const nw = mount.clientWidth, nh = mount.clientHeight;
      if (!nw || !nh) return;
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
      needRef.current = true;
    });
    ro.observe(mount);

    return () => {
      cancelAnimationFrame(frameRef.current);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement);
      woodRef.current?.dispose();
      woodRef.current = null;
      sceneRef.current = cameraRef.current = controlsRef.current = rendererRef.current = null;
      fittedRef.current = false;
    };
  }, []);

  // Background and floor grid follow the theme.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.background = new THREE.Color(COLORS.bg);
    const old = scene.children.find(c => c.userData.floor), floor = new THREE.GridHelper(1000, 50, COLORS.grid1, COLORS.grid2);
    floor.userData.floor = true;
    if (old) { floor.position.copy(old.position); scene.remove(old); old.geometry.dispose(); old.material.dispose(); }
    scene.add(floor);
    needRef.current = true;
  }, [theme]);

  // Rebuild geometry + waypoints when data changes
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    // Remove old managed objects
    const toRemove = scene.children.filter(c => c.userData.managed);
    for (const obj of toRemove) {
      scene.remove(obj);
      obj.traverse(child => {
        child.geometry?.dispose();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach(m => m?.dispose());
      });
    }

    if (woodRef.current) { scene.remove(woodRef.current.group); woodRef.current.dispose(); woodRef.current = null; }

    let firstBounds = null, block = null;
    if (wood) {
      const { width, length, thickness } = stockConfig;
      const ll = stockLowerLeft(stockConfig);
      const board = width > 0 && length > 0 ? { x0: ll.x, y0: ll.y, x1: ll.x + width, y1: ll.y + length } : null;
      const topZ = Math.max(...operations.filter(o => o.enabled).map(o => o.params?.topZ ?? 0));
      block = buildWood(passes, topZ, board, thickness) || (board && buildWood(passes, topZ, null, thickness)); // cuts are off the stock
    }
    if (block) {
      scene.add(block.group);
      firstBounds = block.bounds;
    } else {
      const stockResult = buildStockMesh(stockConfig);
      if (stockResult) { scene.add(stockResult.group); firstBounds = stockResult.bounds; }
      const entityLines = buildEntityLines(entities, stockConfig.topZ ?? 0);
      if (entityLines) scene.add(entityLines);
      if (showToolpaths) buildToolpathLines(operations, showRapids, zSliderPos).forEach(l => scene.add(l));
    }

    // Steps to play. The wood view opens on the finished cut.
    const steps = passes.length ? { ...cutSteps(passes), passes } : buildWaypoints(operations);
    waypointsRef.current = steps;
    setHasToolpath(steps.totalDist > 0);
    if (block) woodRef.current = { ...block, passes, ends: steps.ends, i: 0, at: 0, snaps: [], behind: false };
    simRef.current.dist    = block ? steps.totalDist : 0;
    simRef.current.playing = false;
    setSimPlaying(false);
    if (toolSphereRef.current) toolSphereRef.current.visible = false;

    boundsRef.current = firstBounds;
    // The grid sits under the board, not through it.
    const floor = scene.children.find(c => c.userData.floor);
    if (floor) floor.position.y = block ? block.bounds.minZ - 0.5 : 0;

    // Reframe for a different board; keep the view otherwise.
    const size = firstBounds && [firstBounds.minX, firstBounds.maxX, firstBounds.minY, firstBounds.maxY].map(Math.round).join();
    if (firstBounds && fittedRef.current !== size) {
      fittedRef.current = size;
      fitCamera(firstBounds);
    }
  }, [operations, passes, wood, stockConfig, wood ? 0 : showToolpaths, wood ? 0 : showRapids, wood ? 0 : zSliderPos, wood ? 0 : entities, wood ? 0 : theme, fitCamera]); // eslint-disable-line

  // Simulation controls
  const handlePlayPause = () => {
    const sim = simRef.current;
    const { totalDist } = waypointsRef.current;
    if (!totalDist) return;
    if (sim.dist >= totalDist) { sim.dist = 0; } // auto-rewind at end
    sim.playing = !sim.playing;
    setSimPlaying(sim.playing);
    if (sim.playing && toolSphereRef.current) toolSphereRef.current.visible = true;
  };

  const handleReset = () => {
    simRef.current.dist    = 0;
    simRef.current.playing = false;
    needRef.current = true;
    setSimPlaying(false);
    if (toolSphereRef.current) {
      const { waypoints } = waypointsRef.current;
      if (waypoints.length) {
        const p = waypoints[0];
        toolSphereRef.current.position.set(wx(p.fx), wy(p.fz), wz(p.fy));
        toolSphereRef.current.visible = true;
      } else {
        toolSphereRef.current.visible = false;
      }
    }
  };

  const seekTo = useCallback((clientX) => {
    if (!progressBarRef.current) return;
    const rect = progressBarRef.current.getBoundingClientRect();
    const pct  = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const { waypoints, totalDist } = waypointsRef.current;
    if (!totalDist) return;
    simRef.current.dist = pct * totalDist;
    needRef.current = true;
    const pos = interpolatePosition(simRef.current.dist, waypoints);
    if (pos && toolSphereRef.current) {
      toolSphereRef.current.position.set(wx(pos.x), wy(pos.z), wz(pos.y));
      toolSphereRef.current.visible = true;
    }
  }, []);

  const handleProgressPointerDown = useCallback((e) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    isDraggingRef.current = true;
    seekTo(e.clientX);
  }, [seekTo]);

  const handleProgressPointerMove = useCallback((e) => {
    if (!isDraggingRef.current) return;
    seekTo(e.clientX);
  }, [seekTo]);

  const handleProgressPointerUp = useCallback(() => {
    isDraggingRef.current = false;
  }, []);

  const handleLoadSTL = async () => {
    try { const m = await pickStl(); if (m) dispatch({ type: 'SET_STL_MODEL', payload: { ...m, drop: stlModel?.drop ?? 0 } }); }
    catch (e) { dispatch({ type: 'SET_STATUS', payload: e.message }); }
  };

  // The model, where it will be carved: centred on the board, its top at the
  // top of the wood. Hidden while the carved board is showing.
  const showModel = stlModel && !wood;
  const modelPos = stlModel?.pos; // its triangles; resizing keeps them
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !modelPos) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(modelPos, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({ color: 0x4488cc, opacity: 0.8, transparent: true, side: THREE.DoubleSide }));
    mesh.rotation.x = -Math.PI / 2; // STL Z up → Three.js Y up
    mesh.renderOrder = -1; // under the see-through board, so it shows inside it
    scene.add(mesh);
    stlMeshRef.current = mesh;
    needRef.current = true;
    return () => { scene.remove(mesh); geometry.dispose(); mesh.material.dispose(); stlMeshRef.current = null; needRef.current = true; };
  }, [modelPos]);
  useEffect(() => {
    const mesh = stlMeshRef.current;
    if (!mesh) return;
    const { x, y } = stockLowerLeft(stockConfig);
    mesh.position.set(wx(x + stockConfig.width / 2), wy((stockConfig.topZ ?? 0) - (stlModel.drop || 0)), wz(y + stockConfig.length / 2));
    mesh.scale.set(stlModel.scale, stlModel.scale, stlModel.scale * stlModel.zScale);
    mesh.visible = !!showModel;
    needRef.current = true;
  }, [stlModel, stockConfig, showModel]);

  const carveModel = () => {
    const topZ = stockConfig.topZ ?? 0;
    dispatch({ type: 'ADD_OPERATION', payload: { name: '3D Raster (STL)', type: 'stlraster', selectedIds: [], recalc: true, params: { ...getDefaultParams('stlraster'), topZ, safeZ: topZ + 6.35 } } });
    dispatch({ type: 'SET_PANEL_TAB', payload: 'operations' });
  };

  const handleFit = () => {
    if (boundsRef.current) fitCamera(boundsRef.current);
  };

  const speedLabel = simSpeed >= 1000 ? `${(simSpeed / 1000).toFixed(1)}m/s` : `${simSpeed}mm/s`;

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div ref={mountRef} style={{ width: '100%', height: '100%' }} />


      {/* Progress of the wood view */}
      <div ref={workRef} style={{ display: 'none', position: 'absolute', bottom: 40, left: '50%', transform: 'translateX(-50%)', width: 230, padding: '9px 14px 11px', textAlign: 'center',
        background: tBack('rgba(8,8,28,0.94)'), border: `1px solid ${tLine('#5555cc')}`, borderRadius: 6, color: tText('#ccccee'), fontSize: 13, pointerEvents: 'none' }}>
        <div />
        <div style={{ marginTop: 7, height: 6, borderRadius: 3, overflow: 'hidden', background: tLine('#2a2a50') }}><div style={{ width: 0, height: '100%', background: tLine('#5566ff') }} /></div>
      </div>

      {/* HUD — top right */}
      <div style={{ position: 'absolute', top: 8, right: 8, display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
        {passes.length > 0 && (
          <div style={{ display: 'flex', gap: 4 }}>
            <button onClick={() => setView('wood')} style={wood ? BTN_ACTIVE : BTN} title="The board as the bits leave it">▦ Wood</button>
            <button onClick={() => setView('paths')} style={!wood ? BTN_ACTIVE : BTN} title="Toolpath lines">⬡ Toolpaths</button>
          </div>
        )}
        <button onClick={handleFit} style={BTN} title="Fit view to stock">⊡ Fit</button>
        <button onClick={handleLoadSTL} style={BTN} title="Load a 3D model to carve. It is centred on the board">⬆ Load STL</button>
        {stlModel && <button onClick={carveModel} style={BTN} title="Add a 3D Raster cut for the loaded model">▦ Raster TP</button>}

        {/* Simulation controls */}
        <div style={{ background: tBack('rgba(8,8,28,0.92)'), border: `1px solid ${tLine('#2a2a50')}`, borderRadius: 4, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              onClick={handlePlayPause}
              style={simPlaying ? BTN_ACTIVE : BTN}
              title={simPlaying ? 'Pause simulation' : 'Play simulation'}
              disabled={!hasToolpath}
            >{simPlaying ? '⏸ Pause' : '▶ Play'}</button>
            <button onClick={handleReset} style={BTN} title="Back to the start" disabled={!hasToolpath}>⏮</button>
            {wood && <button onClick={() => { const s = simRef.current; s.playing = false; setSimPlaying(false); s.dist = waypointsRef.current.totalDist; }} style={BTN} title="Finished cut">⏭</button>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ fontSize: 9, color: tText('#555577'), width: 36 }}>Speed</span>
            <input
              type="range" min={50} max={5000} step={50}
              value={simSpeed}
              onChange={e => setSimSpeed(Number(e.target.value))}
              style={{ width: 80, accentColor: '#5566aa' }}
            />
            <span style={{ fontSize: 9, color: tText('#8888aa'), width: 40, textAlign: 'right' }}>{speedLabel}</span>
          </div>

          {passes.length > 0 && (
            <div style={{ fontSize: 10, color: tText('#9999cc'), maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {cutting && !simPlaying ? 'Cutting…' : passNow >= 0 && passes[passNow] ? `${passNow + 1}. ${passes[passNow].name}` : ''}
            </div>
          )}

          {/* Scrubable progress bar */}
          {hasToolpath && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div
                ref={progressBarRef}
                onPointerDown={handleProgressPointerDown}
                onPointerMove={handleProgressPointerMove}
                onPointerUp={handleProgressPointerUp}
                style={{ position: 'relative', width: '100%', height: 8, background: tBack('#111130'), borderRadius: 4, cursor: 'pointer', overflow: 'hidden' }}
              >
                <div
                  ref={progressFillRef}
                  style={{ position: 'absolute', left: 0, top: 0, height: '100%', width: '0%', background: tBack('#4455cc'), borderRadius: 4, pointerEvents: 'none' }}
                />
              </div>
              <div ref={progressLabelRef} style={{ fontSize: 9, color: tText('#555577'), textAlign: 'center' }}>
                0%  ·  0mm / 0mm
              </div>
            </div>
          )}

        </div>
      </div>

      {/* Legend — bottom left */}
      {!wood && <div style={{ position: 'absolute', bottom: 8, left: 8, background: tBack('rgba(8,8,24,0.75)'), border: `1px solid ${tLine('#1a1a38')}`, borderRadius: 4, padding: '5px 8px', fontSize: 10, color: tText('#666688'), lineHeight: 1.8, maxHeight: '40vh', overflowY: 'auto' }}>
        {operations.filter(op => op.enabled && op.toolpath).map((op, i) => {
          const hex = '#' + OP_PALETTE[i % OP_PALETTE.length].toString(16).padStart(6, '0');
          return (
            <div key={op.id} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ color: hex, fontSize: 13, lineHeight: 1 }}>■</span>
              <span style={{ color: tText('#8888aa') }}>{op.name || `Op ${i + 1}`}</span>
            </div>
          );
        })}
        <div style={{ borderTop: `1px solid ${tLine('#1a1a38')}`, marginTop: 3, paddingTop: 3 }}>
          <div><span style={{ color: tText('#cc6622') }}>■</span> Plunge</div>
          <div><span style={{ color: tText('#2a3a5a') }}>■</span> Rapid</div>
        </div>
      </div>}

      <div style={{ position: 'absolute', bottom: 8, right: 8, fontSize: 10, color: tText('#7777aa') }}>
        Left drag: orbit · Right drag: pan · Scroll: zoom
      </div>
    </div>
  );
}
