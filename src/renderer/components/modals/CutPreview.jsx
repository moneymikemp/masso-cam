import React, { useEffect, useMemo, useRef, useState } from 'react';
import { previewPasses, createSim, runSim, inlayFit } from '../../cam/cutSim';
import { stepsOf } from '../../cam/steps';
import { run } from '../../cam/background';
import { previewOutlines, plugFit } from '../../cam/toolpath';
import { stockLowerLeft } from '../../store/AppContext';
import { getTheme, tBack, tLine, tText } from '../../theme';

const MM = 25.4;
const PLAY_SECONDS = 20;

const S = {
  overlay: { position: 'fixed', inset: 0, background: tBack('#0b0b18'), zIndex: 1000, display: 'flex', flexDirection: 'column', color: tText('#ccc'), fontFamily: 'system-ui,sans-serif' },
  bar: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: `1px solid ${tLine('#2a2a50')}`, background: tBack('#14142c'), flexShrink: 0, flexWrap: 'wrap' },
  title: { fontSize: 14, fontWeight: 700, color: tText('#aaaaff'), marginRight: 8 },
  btn: { padding: '5px 12px', borderRadius: 4, cursor: 'pointer', fontSize: 11, border: `1px solid ${tLine('#3a3a60')}`, background: tBack('#22224a'), color: tText('#aaaacc') },
  on: { background: tBack('#3a3aaa'), color: tText('#fff'), borderColor: tLine('#6666cc') },
  main: { flex: 1, display: 'flex', minHeight: 0 },
  side: { width: 250, borderLeft: `1px solid ${tLine('#2a2a50')}`, background: tBack('#11112a'), padding: 12, overflowY: 'auto', fontSize: 11, flexShrink: 0 },
  sec: { fontSize: 10, color: tText('#7777bb'), textTransform: 'uppercase', letterSpacing: 1, margin: '12px 0 6px' },
  note: { fontSize: 11, lineHeight: 1.5, borderRadius: 4, padding: '7px 9px', marginBottom: 8 },
  pass: { display: 'block', width: '100%', textAlign: 'left', padding: '5px 8px', marginBottom: 3, borderRadius: 4, cursor: 'pointer', fontSize: 11, border: '1px solid transparent', background: 'transparent', color: tText('#9999bb') },
};
const good = { background: tBack('#0c2414'), color: tText('#66dd99'), border: `1px solid ${tLine('#1f5a34')}` };
const bad = { background: tBack('#2c0f0f'), color: tText('#ff8877'), border: `1px solid ${tLine('#6a2a2a')}` };
const info = { background: tBack('#10182c'), color: tText('#88aacc'), border: `1px solid ${tLine('#2a3a5a')}` };

// Wood shaded from the upper left; rapids that hit wood in red.
function paint(ctx, sim, mode, maxDepth, thickness) {
  const { W, H, res, depth, hit } = sim;
  const img = ctx.createImageData(W, H), px = img.data;
  const lx = -0.45, ly = 0.45, lz = 0.77;
  for (let j = 0; j < H; j++) {
    const row = (H - 1 - j) * W; // canvas rows run down, Y runs up
    const up = j < H - 1 ? W : 0, dn = j > 0 ? W : 0;
    for (let i = 0; i < W; i++) {
      const q = j * W + i, d = depth[q];
      const gx = (depth[i > 0 ? q - 1 : q] - depth[i < W - 1 ? q + 1 : q]) / (2 * res); // dz/dx
      const gy = (depth[q - dn] - depth[q + up]) / (2 * res);
      const l = Math.max(0, (-gx * lx - gy * ly + lz) / Math.sqrt(1 + gx * gx + gy * gy));
      let r, g, b;
      if (hit[q]) { r = 255; g = 45; b = 35; }
      else if (thickness > 0 && d >= thickness - 0.01) { r = 18; g = 20; b = 40; }
      else if (mode === 'depth') {
        const t = d <= 0 ? -1 : Math.min(1, d / maxDepth), s = 0.45 + 0.7 * l;
        if (t < 0) { r = g = b = 190 * s; } else { r = (70 + 180 * (1 - t)) * s; g = (60 + 150 * (1 - Math.abs(t - 0.4))) * s; b = (110 + 145 * t) * s; }
      } else {
        const s = (0.28 + 0.93 * l) * (1 - 0.3 * Math.min(1, d / maxDepth));
        r = 222 * s; g = 180 * s; b = 126 * s;
      }
      const o = (row + i) * 4;
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// Inlay seam once clamped: green = squeezed together, orange = squeezed hard, blue = gap.
function paintFit(ctx, sim, plug, fit) {
  const { W, H, depth } = sim;
  const img = ctx.createImageData(W, H), px = img.data;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const q = j * W + i, o = ((H - 1 - j) * W + i) * 4;
    let c = getTheme() === 'light' ? [236, 238, 243] : [60, 56, 70];
    if (depth[q] > 0.02) {
      const over = (fit.home - fit.room[q]) * fit.tan; // squeeze sideways, mm
      if (plug.depth[q] < 0.02 && over < 0) c = [120, 108, 92];       // glue space under the plug
      else if (over < -0.02) c = [60, 130, 255];
      else if (over > 0.22) c = [255, 150, 40];
      else c = [60, 200, 110];
    }
    px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function boundsOf(loops, fallback) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of loops) for (const p of l) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  return isFinite(x0) ? { x0, y0, x1, y1 } : fallback;
}

export default function CutPreview({ state, isInch, onClose }) {
  const { operations, entities, tools, stockConfig, activeWorkspaceId } = state;
  const wrapRef = useRef(null), canvasRef = useRef(null);
  const picRef = useRef(null);   // { canvas, x0, y0, res, W, H }
  const simRef = useRef(null);   // { sim, done, snaps: Map(moveCount → snapshot), key }
  const runRef = useRef(0);
  const viewRef = useRef(null);  // { cx, cy, s } s = px per mm
  const dragRef = useRef(null);
  const [size, setSize] = useState(null);
  const [tab, setTab] = useState('cut');
  const [mode, setMode] = useState('wood');
  const [showLines, setShowLines] = useState(true);
  const [target, setTarget] = useState(null); // moves done; null = all
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hits, setHits] = useState(null);     // whole job; null while checking
  const [hover, setHover] = useState(null);
  const [fit, setFit] = useState(null);
  const [tick, setTick] = useState(0);        // bumps when the view moves

  const len = (v, d) => (isInch ? `${(v / MM).toFixed(d ?? 3)}"` : `${v.toFixed(d != null ? d - 1 : 2)} mm`);

  const mine = useMemo(() => operations.filter(o => (o.workspaceId ?? 'default') === activeWorkspaceId && o.type !== 'plasma' && o.enabled), [operations, activeWorkspaceId]);
  const passes = useMemo(() => previewPasses(mine, tools || []), [mine, tools]);
  const waiting = mine.filter(o => !o.toolpath?.moves?.length).map(o => o.name);
  const total = useMemo(() => passes.reduce((n, p) => n + p.moves.length, 0), [passes]);
  const ends = useMemo(() => { let n = 0; return passes.map(p => (n += p.moves.length)); }, [passes]);
  const topZ = useMemo(() => (mine.length ? Math.max(...mine.map(o => o.params?.topZ ?? 0)) : 0), [mine]);
  const deepest = useMemo(() => { let z = 0; for (const p of passes) for (const m of p.moves) z = Math.max(z, topZ - m.z); return z || 1; }, [passes, topZ]);
  const outlines = useMemo(() => mine.flatMap(o => previewOutlines(o, entities)), [mine, entities]);
  const stock = useMemo(() => {
    if (!(stockConfig?.width > 0 && stockConfig?.length > 0)) return null;
    const ll = stockLowerLeft(stockConfig);
    return { x0: ll.x, y0: ll.y, x1: ll.x + stockConfig.width, y1: ll.y + stockConfig.length };
  }, [stockConfig]);

  // A pocket and plug that belong together, for the fit check.
  const pair = useMemo(() => {
    const here = mine.find(o => o.type === 'taperedpocket' || o.type === 'taperedplug');
    if (!here) return null;
    const isPlug = here.type === 'taperedplug';
    const has = (big, small) => small.selectedIds?.length && small.selectedIds.every(id => big.selectedIds?.includes(id));
    const other = operations.find(o => o.enabled && o.type === (isPlug ? 'taperedpocket' : 'taperedplug')
      && (o.id === here.params?.linkedOpId || o.params?.linkedOpId === here.id || (isPlug ? has(o, here) : has(here, o))));
    return other ? { pocket: isPlug ? other : here, plug: isPlug ? here : other } : null;
  }, [mine, operations]);

  const cutBounds = useMemo(() => {
    let b = boundsOf(outlines, null);
    if (!b) { b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; for (const p of passes) for (const m of p.moves) if (m.z < topZ) { b.x0 = Math.min(b.x0, m.x); b.x1 = Math.max(b.x1, m.x); b.y0 = Math.min(b.y0, m.y); b.y1 = Math.max(b.y1, m.y); } }
    return isFinite(b.x0) ? b : { x0: 0, y0: 0, x1: 100, y1: 100 };
  }, [outlines, passes, topZ]);

  const fitView = () => {
    if (!size) return;
    const m = 8, w = cutBounds.x1 - cutBounds.x0 + 2 * m, h = cutBounds.y1 - cutBounds.y0 + 2 * m;
    viewRef.current = { cx: (cutBounds.x0 + cutBounds.x1) / 2, cy: (cutBounds.y0 + cutBounds.y1) / 2, s: Math.min(size.w / w, size.h / h) };
    setTick(t => t + 1);
  };

  useEffect(() => {
    const el = wrapRef.current;
    const ro = new ResizeObserver(() => setSize({ w: Math.max(50, Math.floor(el.clientWidth)), h: Math.max(50, Math.floor(el.clientHeight)) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { if (size && !viewRef.current) fitView(); }); // first layout only
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); runRef.current++; };
  }, [onClose]);

  // ── Drawing ────────────────────────────────────────────────────────────────
  const draw = () => {
    const cv = canvasRef.current, v = viewRef.current;
    if (!cv || !v || !size) return;
    const ctx = cv.getContext('2d');
    const X = x => size.w / 2 + (x - v.cx) * v.s, Y = y => size.h / 2 - (y - v.cy) * v.s;
    ctx.fillStyle = tab === 'fit' ? (getTheme() === 'light' ? '#eceef3' : '#3c3846') : '#8f7450';
    ctx.fillRect(0, 0, size.w, size.h);
    const pic = picRef.current;
    if (pic) {
      ctx.imageSmoothingEnabled = pic.res * v.s > 1.5 ? false : true;
      const h = pic.res / 2;
      ctx.drawImage(pic.canvas, X(pic.x0 - h), Y(pic.y0 + pic.H * pic.res - h), pic.W * pic.res * v.s, pic.H * pic.res * v.s);
    }
    if (stock && tab === 'cut') {
      ctx.fillStyle = 'rgba(10,10,24,0.6)';
      ctx.beginPath(); ctx.rect(0, 0, size.w, size.h);
      ctx.rect(X(stock.x0), Y(stock.y1), (stock.x1 - stock.x0) * v.s, (stock.y1 - stock.y0) * v.s);
      ctx.fill('evenodd');
    }
    if (showLines) {
      ctx.strokeStyle = tab === 'fit' ? (getTheme() === 'light' ? '#303040' : '#ffffff') : '#0a50d0'; ctx.lineWidth = 1.2;
      const lines = tab === 'fit' && pair ? previewOutlines({ ...pair.plug, params: { ...pair.plug.params, mirror: 'none', mirrorX: false } }, entities) : outlines;
      for (const l of lines) { ctx.beginPath(); l.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y)))); ctx.stroke(); }
    }
    if (tab === 'cut' && target != null && target < total) {
      let n = target, k = 0;
      while (k < passes.length && n >= passes[k].moves.length) n -= passes[k++].moves.length;
      const m = passes[k]?.moves[Math.max(0, n - 1)];
      if (m) {
        const r = Math.max(4, passes[k].cutter.reach(Math.max(0, topZ - m.z)) * v.s);
        ctx.strokeStyle = m.rapid ? '#ff4433' : '#00e0ff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(X(m.x), Y(m.y), r, 0, 7); ctx.stroke();
      }
    }
  };
  useEffect(draw); // cheap: one image and some lines

  const showPicture = (sim, painter) => {
    const canvas = picRef.current?.canvas && picRef.current.W === sim.W && picRef.current.H === sim.H ? picRef.current.canvas : document.createElement('canvas');
    if (canvas.width !== sim.W) canvas.width = sim.W;
    if (canvas.height !== sim.H) canvas.height = sim.H;
    painter(canvas.getContext('2d'));
    picRef.current = { canvas, x0: sim.x0, y0: sim.y0, res: sim.res, W: sim.W, H: sim.H };
    draw();
  };

  // The grid covers what is on screen, one cell per pixel, so zooming in is sharper.
  const gridForView = () => {
    const v = viewRef.current, res = Math.max(1 / v.s, 0.005);
    const W = Math.ceil(size.w / v.s / res) + 2, H = Math.ceil(size.h / v.s / res) + 2;
    return { x0: v.cx - W * res / 2, y0: v.cy - H * res / 2, res, W, H };
  };

  // The background worker's copy of the job.
  const steps = useMemo(() => {
    if (!passes.length) return null;
    const { steps: all } = stepsOf(passes), raw = all.raw(), n = all.n;
    run('preview', 'job', { steps: raw, cutters: passes.map(p => p.cutter.spec), topZ, board: stock }, { transfer: [raw.p.buffer, raw.cum.buffer, raw.pass.buffer, raw.rapid.buffer] });
    return { n };
  }, [passes, topZ, stock]);

  // ── Cutting ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (tab !== 'cut' || !size || !viewRef.current || !passes.length) return undefined;
    const id = ++runRef.current;
    const stop = () => runRef.current !== id;
    const goal = target ?? total;
    const g = gridForView(), key = JSON.stringify(g);
    let away = null;
    const go = async () => {
      let cur = simRef.current;
      if (!cur || cur.key !== key || cur.passes !== passes) cur = simRef.current = { sim: createSim(g, topZ, stock), done: 0, snaps: new Map(), key, passes };
      if (cur.done > goal) { // going back: nearest saved pass end, or start again
        const at = Math.max(0, ...[...cur.snaps.keys()].filter(k => k <= goal));
        if (at) cur.sim.restore(cur.snaps.get(at)); else { cur.sim.depth.fill(0); cur.sim.hit.fill(0); cur.sim.hits.length = 0; }
        cur.done = at;
      }
      const pic = () => showPicture(cur.sim, ctx => paint(ctx, cur.sim, mode, deepest, stockConfig?.thickness));
      if (goal - cur.done > 2000) setBusy(true);
      if (goal === total && !cur.done && total > 20000) { // a big job: all of it at once, away from the window
        away = run('preview', 'piece', { view: { x0: g.x0, y0: g.y0, x1: g.x0 + g.W * g.res, y1: g.y0 + g.H * g.res, res: g.res }, W: g.W, H: g.H, count: steps.n }, { onProgress: ({ pct }) => pct != null && !stop() && setBusy(`Cutting… ${pct}%`) });
        const r = await away.done;
        if (!r || stop()) return;
        cur.sim.depth.set(r.depth); cur.sim.hit.set(r.hit); cur.done = goal;
        cur.snaps.set(goal, cur.sim.snapshot());
        pic();
        setBusy(false);
        return;
      }
      let shown = performance.now();
      const finished = await runSim(cur.sim, passes, cur.done, goal, {
        stop,
        onProgress: n => { cur.done = n + 1; if (performance.now() - shown > 250) { pic(); shown = performance.now(); } },
        onPassEnd: n => { cur.done = n; if (cur.snaps.size < 16) cur.snaps.set(n, cur.sim.snapshot()); },
      });
      if (!finished) return; // interrupted: the next run carries on from cur.done
      cur.done = goal;
      pic();
      setBusy(false);
    };
    const t = setTimeout(go, playing ? 0 : 60);
    return () => { clearTimeout(t); away?.cancel(); };
  }, [tab, size, passes, steps, target, total, tick, mode, topZ, stock]); // eslint-disable-line

  // The rapid check covers the whole job, whatever is on screen.
  useEffect(() => {
    setHits(null);
    if (!steps) return undefined;
    const check = run('preview', 'rapids', {});
    let off = false;
    check.done.then(h => { if (h && !off) setHits(h); }, () => {});
    return () => { off = true; check.cancel(); };
  }, [steps]);

  useEffect(() => {
    if (!playing) return undefined;
    const t = setInterval(() => setTarget(v => {
      const n = (v ?? 0) + Math.max(1, Math.ceil(total / (PLAY_SECONDS * 15)));
      if (n >= total) { setPlaying(false); return null; }
      return n;
    }), 1000 / 15);
    return () => clearInterval(t);
  }, [playing, total]);

  // ── Inlay fit ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (tab !== 'fit' || !pair || !size || !viewRef.current) return undefined;
    const id = ++runRef.current, stop = () => runRef.current !== id;
    const { pocket, plug } = pair;
    setFit(null);
    if (!pocket.toolpath?.moves?.length || !plug.toolpath?.moves?.length) { setFit({ error: 'Calculate both the pocket and the plug first.' }); return undefined; }
    const go = async () => {
      setBusy(true);
      const plain = previewOutlines({ ...plug, params: { ...plug.params, mirror: 'none', mirrorX: false } }, entities);
      const b = boundsOf(plain, null);
      if (!b) { setFit({ error: 'The plug shape was not found.' }); setBusy(false); return; }
      const m = 3, w = b.x1 - b.x0 + 2 * m, h = b.y1 - b.y0 + 2 * m, res = Math.max(0.03, Math.sqrt(w * h / 1.5e6));
      const g = { x0: b.x0 - m, y0: b.y0 - m, res, W: Math.ceil(w / res), H: Math.ceil(h / res) };
      const A = createSim(g, pocket.params.topZ ?? 0), B = createSim(g, plug.params.topZ ?? 0);
      const pp = previewPasses([pocket], tools || []);
      // Turning the plug over undoes its mirroring.
      const mir = plug.params.mirror ?? (plug.params.mirrorX ? 'x' : 'none'), cx = b.x0 + b.x1, cy = b.y0 + b.y1;
      const qp = previewPasses([plug], tools || []).map(p => ({ ...p, moves: p.moves.map(q => ({ ...q, x: mir === 'y' ? cx - q.x : q.x, y: mir === 'x' ? cy - q.y : q.y })) }));
      if (!(await runSim(A, pp, 0, Infinity, { stop })) || !(await runSim(B, qp, 0, Infinity, { stop }))) return;
      const pf = plugFit(plug.params), angle = plug.params.passes?.taperContour?.angle ?? 10;
      const r = inlayFit(A, B, Math.min(pf.depth - pf.sawGap, Math.abs(pocket.params.pocketDepth || 5)), Math.tan(angle / 2 * Math.PI / 180));
      showPicture(A, ctx => paintFit(ctx, A, B, r));
      setFit({ ...r, room: null, want: pf.press, squeeze: r.proud * r.tan, noMirror: mir === 'none' });
      setBusy(false);
    };
    const t = setTimeout(go, 50);
    return () => clearTimeout(t);
  }, [tab, pair, size, entities, tools]); // eslint-disable-line

  // ── Mouse ──────────────────────────────────────────────────────────────────
  const world = e => {
    const r = canvasRef.current.getBoundingClientRect(), v = viewRef.current;
    return { x: v.cx + (e.clientX - r.left - size.w / 2) / v.s, y: v.cy - (e.clientY - r.top - size.h / 2) / v.s };
  };
  useEffect(() => {
    const el = canvasRef.current;
    const wheel = e => {
      e.preventDefault();
      const v = viewRef.current, p = world(e), k = Math.exp(-e.deltaY * 0.0015), s = Math.max(0.2, Math.min(200, v.s * k));
      viewRef.current = { s, cx: p.x + (v.cx - p.x) * v.s / s, cy: p.y + (v.cy - p.y) * v.s / s };
      runRef.current += tab === 'cut' ? 1 : 0;
      setTick(t => t + 1);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  const onMove = e => {
    if (dragRef.current) {
      const d = dragRef.current, v = viewRef.current;
      viewRef.current = { ...v, cx: d.cx - (e.clientX - d.x) / v.s, cy: d.cy + (e.clientY - d.y) / v.s };
      draw();
      return;
    }
    const p = world(e), sim = simRef.current?.sim;
    let d = null;
    if (sim && tab === 'cut') {
      const i = Math.round((p.x - sim.x0) / sim.res), j = Math.round((p.y - sim.y0) / sim.res);
      if (i >= 0 && j >= 0 && i < sim.W && j < sim.H) d = sim.depth[j * sim.W + i];
    }
    setHover({ ...p, d });
  };
  const endDrag = () => { if (dragRef.current) { dragRef.current = null; setTick(t => t + 1); } };
  const goTo = h => { viewRef.current = { cx: h.x, cy: h.y, s: Math.max(viewRef.current.s, Math.min(size.w, size.h) / 30) }; setTick(t => t + 1); };

  const shown = target ?? total;
  const worst = (hits || []).reduce((m, h) => (!m || h.deep > m.deep ? h : m), null);
  const passNow = passes.length ? ends.findIndex(e => shown <= e) : -1;

  return (
    <div style={S.overlay}>
      <div style={S.bar}>
        <span style={S.title}>Cut Preview</span>
        <button style={{ ...S.btn, ...(tab === 'cut' ? S.on : {}) }} onClick={() => { setTab('cut'); picRef.current = null; setTick(t => t + 1); }}>Finished cut</button>
        {pair && <button style={{ ...S.btn, ...(tab === 'fit' ? S.on : {}) }} onClick={() => { setPlaying(false); setTab('fit'); fitView(); }}>Inlay fit</button>}
        <span style={{ width: 12 }} />
        {tab === 'cut' && <>
          <button style={{ ...S.btn, ...(mode === 'wood' ? S.on : {}) }} onClick={() => setMode('wood')}>Wood</button>
          <button style={{ ...S.btn, ...(mode === 'depth' ? S.on : {}) }} onClick={() => setMode('depth')}>Depth colors</button>
        </>}
        <label style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 }}><input type="checkbox" checked={showLines} onChange={e => setShowLines(e.target.checked)} /> Drawing lines</label>
        <button style={S.btn} onClick={fitView}>Fit view</button>
        <span style={{ fontSize: 11, color: tText('#777799') }}>{busy ? (typeof busy === 'string' ? busy : 'Cutting…') : 'Scroll to zoom, drag to move'}</span>
        <span style={{ flex: 1 }} />
        <button style={S.btn} onClick={onClose}>✕ Close</button>
      </div>
      <div style={S.main}>
        <div ref={wrapRef} style={{ flex: 1, minWidth: 0, position: 'relative', overflow: 'hidden' }}>
          <canvas ref={canvasRef} width={size?.w || 50} height={size?.h || 50} style={{ position: 'absolute', inset: 0, cursor: 'grab' }}
            onMouseDown={e => { runRef.current += tab === 'cut' ? 1 : 0; dragRef.current = { x: e.clientX, y: e.clientY, cx: viewRef.current.cx, cy: viewRef.current.cy }; }}
            onMouseMove={onMove} onMouseUp={endDrag} onMouseLeave={() => { endDrag(); setHover(null); }} />
          {hover && <div style={{ position: 'absolute', left: 8, bottom: 8, background: tBack('#0b0b18cc'), padding: '4px 8px', borderRadius: 4, fontSize: 11, pointerEvents: 'none' }}>
            X {len(hover.x)}  Y {len(hover.y)}{hover.d != null && <b style={{ color: tText('#fff') }}>  Depth {len(hover.d)}</b>}
          </div>}
        </div>
        <div style={S.side}>
          {!passes.length && <div style={{ ...S.note, ...info }}>Nothing to show yet. Calculate an operation in this workspace, then open the preview again.</div>}
          {waiting.length > 0 && <div style={{ ...S.note, ...info }}>Not calculated, so not shown: {waiting.join(', ')}</div>}
          {tab === 'cut' && passes.length > 0 && <>
            {!hits ? <div style={{ ...S.note, ...info }}>Checking rapids…</div> : (worst
              ? <div style={{ ...S.note, ...bad }}>
                  ⚠ A rapid runs through wood{hits.length > 1 ? ` in ${hits.length} moves` : ''}, up to {len(worst.deep)} deep. Shown in red.
                  <button style={{ ...S.btn, marginTop: 6, display: 'block' }} onClick={() => goTo(worst)}>Show me</button>
                </div>
              : <div style={{ ...S.note, ...good }}>✓ No rapids run through wood</div>)}
            <div style={S.sec}>Passes</div>
            {passes.map((p, i) => (
              <button key={i} style={{ ...S.pass, ...(i === passNow ? { background: tBack('#22224a'), borderColor: tLine('#4a4a88'), color: tText('#fff') } : i < passNow ? { color: tText('#ccccee') } : {}) }}
                title="Show the wood right after this pass" onClick={() => { setPlaying(false); setTarget(ends[i] >= total ? null : ends[i]); }}>{i + 1}. {p.name}</button>
            ))}
            <div style={S.sec}>Deepest cut</div>
            {len(deepest)}{stockConfig?.thickness > 0 && deepest > stockConfig.thickness ? ' (through the stock)' : ''}
          </>}
          {tab === 'fit' && (busy || !fit ? 'Fitting the plug into the pocket…' : fit.error ? <div style={{ ...S.note, ...info }}>{fit.error}</div> : <>
            <div style={S.sec}>Plug in pocket</div>
            <div style={{ marginBottom: 6 }}>Drops in by hand: <b>{len(fit.dropsIn)}</b></div>
            <div style={{ marginBottom: 6 }}>Stands proud before clamping: <b>{len(fit.proud)}</b></div>
            <div style={{ marginBottom: 10 }}>You asked for: <b>{len(fit.want)}</b></div>
            {fit.dropsIn < 0.5
              ? <div style={{ ...S.note, ...bad }}>⚠ The plug does not go in. Check the bit size and that both use the same bit.</div>
              : fit.proud > fit.want * 1.5 + 0.1
                ? <div style={{ ...S.note, ...info }}>Some spots touch early, usually sharp corners or thin strokes. They are orange when they get squeezed hard.</div>
                : <div style={{ ...S.note, ...good }}>✓ The walls get tight together all the way round</div>}
            {fit.noMirror && <div style={{ ...S.note, ...bad }}>⚠ The plug is not mirrored. Unless the design is symmetrical, it will not match when you flip it over.</div>}
            <div style={S.sec}>Colors, clamped home</div>
            {[['#3cc86e', 'Squeezed together'], ['#ff9628', 'Squeezed hard (over ' + len(0.22) + ')'], ['#3c82ff', 'Gap'], ['#786c5c', 'Glue space under the plug']].map(([c, t]) => (
              <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}><span style={{ width: 12, height: 12, background: c, borderRadius: 2 }} />{t}</div>
            ))}
          </>)}
          <div style={{ marginTop: 14, fontSize: 10, color: tText('#666688'), lineHeight: 1.5 }}>
            Shows what the toolpath cuts with the bit sizes you entered. It can't see a worn bit, Z zero that is off, or a warped board.
          </div>
        </div>
      </div>
      {tab === 'cut' && passes.length > 0 && <div style={{ ...S.bar, borderBottom: 'none', borderTop: `1px solid ${tLine('#2a2a50')}`, flexWrap: 'nowrap' }}>
        <button style={{ ...S.btn, width: 80 }} onClick={() => { if (!playing && target == null) setTarget(0); setPlaying(v => !v); }}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
        <input type="range" min={0} max={total} value={shown} style={{ flex: 1, accentColor: '#5566ff' }}
          onChange={e => { setPlaying(false); const n = +e.target.value; setTarget(n >= total ? null : n); }} />
        <span style={{ fontSize: 11, color: tText('#9999bb'), width: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{passNow >= 0 ? passes[passNow].name : ''}</span>
      </div>}
    </div>
  );
}
