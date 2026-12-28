import React, { useEffect, useCallback, useState, useRef } from 'react';
import { v4 as uuid } from 'uuid';
import { useApp, appUnits, plasmaZero, rectCorner, workspaceStock } from './store/AppContext';
import CAMCanvas from './components/canvas/CAMCanvas';
import ThreeCanvas from './components/canvas/ThreeCanvas';
import OperationsPanel from './components/panels/OperationsPanel';
import ToolLibraryPanel from './components/panels/ToolLibraryPanel';
import LayersPanel from './components/panels/LayersPanel';
import GcodePanel from './components/panels/GcodePanel';
import StockPanel from './components/panels/StockPanel';
import CADPropertiesPanel from './components/panels/CADPropertiesPanel';
import ArrayModal from './components/modals/ArrayModal';
import { parseDxf, getBounds, circleToPoints, arcToPoints, polylineToPoints } from './dxf/parser';
import { parseSvg } from './svg/parser';
import { exportSvg as generateSvg } from './svg/exporter';
import { exportDxf as generateDxf } from './dxf/exporter';
import { planExport, safeName } from './gcode/exportPlan';
import { generateForPP, POST_PROCESSORS, plasmaTable } from './gcode/postProcessors';
import { materialTagLine, loadPlasmaMaterials, loadPlasmaMachine, cutSettingsFor } from './plasma/plasmaMaterials';
import PlasmaMaterialsModal from './components/modals/PlasmaMaterialsModal';
import PlasmaMachineModal from './components/modals/PlasmaMachineModal';
import PartListModal from './components/modals/PartListModal';
import { roundedOffsetPolyline, isClockwise, stripClose, pointInPolygon, unionPolygons } from './cam/offset';
import { scaleEntities } from './dxf/parser';
import { offsetShapes } from './cad/outlines';
import { mirrorEntitiesX, mirrorEntitiesY } from './cam/toolpath';
import { imageGray, autoThreshold, traceGray, placeTrace } from './cam/traceEngine';
import InlayWizard from './components/panels/InlayWizard';
import { calculateOperation, shortBits } from './cam/calculate';
import WorkBox from './components/WorkBox';
import CarvePanel from './components/panels/CarvePanel';
import { startCalc, dropOldCalc, shortBitsAway, useCalcId } from './store/calcJob';
import { visibleShapes } from './cam/pick';
import TextBoxPanel from './components/panels/TextBoxPanel';
import CutPreview from './components/modals/CutPreview';
import ToolLibraryModal from './components/panels/ToolLibraryModal';
import MachineProfilesModal from './components/panels/MachineProfilesModal';
import CADToolsPanel from './components/panels/CADToolsPanel';
import _pkg from '../../package.json';
import { tBack, tLine, tText, setTheme, useTheme, tShade } from './theme';
const appVersion = _pkg.version;

// ── Modal styles ──────────────────────────────────────────────────────────────
const MS = {
  overlay: { position:'fixed', inset:0, background:tShade('rgba(0,0,0,0.7)'), zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center' },
  box: { background:tBack('#1a1a38'), border:`1px solid ${tLine('#3a3a70')}`, borderRadius:8, padding:'20px 24px', minWidth:420, maxWidth:560, color:tText('#ccc'), fontFamily:'system-ui,sans-serif' },
  title: { fontSize:15, fontWeight:700, color:tText('#aaaaff'), marginBottom:16 },
  grid: { display:'grid', gridTemplateColumns:'140px 1fr', gap:'8px 12px', alignItems:'center', marginBottom:8 },
  label: { fontSize:11, color:tText('#8888aa'), textAlign:'right' },
  input: { background:tBack('#0d0d20'), border:`1px solid ${tLine('#2a2a50')}`, color:tText('#ccccee'), borderRadius:4, padding:'4px 8px', fontSize:12, width:'100%' },
  select: { background:tBack('#0d0d20'), border:`1px solid ${tLine('#2a2a50')}`, color:tText('#ccccee'), borderRadius:4, padding:'4px 6px', fontSize:12, width:'100%' },
  check: { width:16, height:16 },
  section: { fontSize:10, color:tText('#5555aa'), textTransform:'uppercase', letterSpacing:1, marginTop:12, marginBottom:6, borderBottom:`1px solid ${tLine('#2a2a40')}`, paddingBottom:3, gridColumn:'1/-1' },
  btnRow: { display:'flex', justifyContent:'flex-end', gap:8, marginTop:16 },
  btn: { padding:'6px 16px', borderRadius:4, cursor:'pointer', fontSize:12, border:'none' },
  btnPrimary: { background:tBack('#3a3aaa'), color:tText('#fff') },
  btnSecondary: { background:tBack('#2a2a4a'), color:tText('#aaa'), border:`1px solid ${tLine('#3a3a60')}` },
  note: { fontSize:10, color:tText('#555577'), fontStyle:'italic', gridColumn:'1/-1', marginTop:2 },
};

function Field({ label, children, note }) {
  return <>
    <span style={MS.label}>{label}</span>
    <div>{children}{note && <div style={MS.note}>{note}</div>}</div>
  </>;
}

// ── Post Processor Modal ──────────────────────────────────────────────────────
function PostSettingsModal({ config, onSave, onClose }) {
  const [cfg, setCfg] = useState({ ...config });
  const set = (k, v) => setCfg(c => ({ ...c, [k]: v }));

  return (
    <div style={MS.overlay} onClick={onClose}>
      <div style={MS.box} onClick={e => e.stopPropagation()}>
        <div style={MS.title}>📄 Post Processor — Masso G3</div>
        <div style={MS.grid}>
          <span style={{ ...MS.section, gridColumn:'1/-1' }}>Units</span>
          <Field label="Output Units" note="All depths/feeds entered in mm — post converts automatically">
            <select style={MS.select} value={cfg.units} onChange={e => set('units', e.target.value)}>
              <option value="mm">Metric (mm) — G21</option>
              <option value="inch">Imperial (inch) — G20</option>
            </select>
          </Field>
          <span style={{ ...MS.section, gridColumn:'1/-1' }}>Masso G3 Settings</span>
          <Field label="Coolant">
            <select style={MS.select} value={cfg.coolant} onChange={e => set('coolant', e.target.value)}>
              <option value="off">Off (no M8/M9)</option>
              <option value="flood">Flood (M8)</option>
              <option value="mist">Mist (M7)</option>
            </select>
          </Field>
          <Field label="Spindle Ramp Delay" note="Seconds to dwell after M3 before moving">
            <input style={MS.input} type="number" step="0.5" min="0" value={cfg.spindleDelay} onChange={e => set('spindleDelay', +e.target.value)} />
          </Field>
          <Field label="Safe Z (mm)">
            <input style={MS.input} type="number" value={cfg.safeZ} onChange={e => set('safeZ', +e.target.value)} />
          </Field>
          <Field label="Tool Change Z (mm)">
            <input style={MS.input} type="number" value={cfg.toolChangeZ} onChange={e => set('toolChangeZ', +e.target.value)} />
          </Field>
          <span style={{ ...MS.section, gridColumn:'1/-1' }}>Output Format</span>
          <Field label="Line Numbering">
            <input type="checkbox" style={MS.check} checked={cfg.lineNumbering} onChange={e => set('lineNumbering', e.target.checked)} />
          </Field>
          <Field label="Line Increment">
            <input style={MS.input} type="number" step="5" min="1" value={cfg.lineIncrement} onChange={e => set('lineIncrement', +e.target.value)} />
          </Field>
          <span style={{ ...MS.section, gridColumn:'1/-1' }}>End of Program</span>
          <Field label="Home at End" note="Uses G28 (Masso machine home)">
            <input type="checkbox" style={MS.check} checked={cfg.homeAtEnd} onChange={e => set('homeAtEnd', e.target.checked)} />
          </Field>
          <span style={{ ...MS.section, gridColumn:'1/-1' }}>Masso G3 Notes</span>
          <div style={{ gridColumn:'1/-1', fontSize:10, color:tText('#555577'), lineHeight:1.6 }}>
            • No G43/G49 — Masso handles tool offsets internally<br/>
            • No G40 — cutter comp via CAM only<br/>
            • Tool change format: T1 M6<br/>
            • G28 returns to machine home position
          </div>
        </div>
        <div style={MS.btnRow}>
          <button style={{ ...MS.btn, ...MS.btnSecondary }} onClick={onClose}>Cancel</button>
          <button style={{ ...MS.btn, ...MS.btnPrimary }} onClick={() => { onSave(cfg); onClose(); }}>Save</button>
        </div>
      </div>
    </div>
  );
}

// ── About Modal ───────────────────────────────────────────────────────────────
function AboutModal({ onClose }) {
  return (
    <div style={MS.overlay} onClick={onClose}>
      <div style={{ ...MS.box, minWidth:340, textAlign:'center' }} onClick={e => e.stopPropagation()}>
        <img src={`${process.env.PUBLIC_URL}/dmdcam-logo.png`} alt="DMDCAM" style={{ height:80, marginBottom:12, objectFit:'contain' }} />
        <div style={{ fontSize:22, fontWeight:700, color:tText('#aaaaff'), marginBottom:2 }}>DMDCAM</div>
        <div style={{ fontSize:11, color:tText('#5555aa'), marginBottom:4, fontFamily:'monospace' }}>v{appVersion}</div>
        <div style={{ fontSize:12, color:tText('#666688'), marginBottom:16 }}>2.5D CAM for Masso G3 CNC Router · Plasma Cutting &amp; Nesting</div>
        <div style={{ fontSize:11, color:tText('#8888aa'), lineHeight:1.8, marginBottom:16 }}>
          Operations: Contour · Pocket · Adaptive · Face<br/>
          Drill · Bore · Circular · Engrave · Trace<br/>
          Slot · Chamfer · Thread<br/><br/>
          Plasma: Kerf-Compensated Cuts · Lead-Ins · Centerline Slots<br/>
          Part List Nesting · Multi-Sheet · Material Cut Charts<br/><br/>
          Router Post: Masso G3 (Fanuc dialect)<br/>
          Plasma Post: CommandCNC (CandCNC) · Hypertherm Powermax<br/>
          Import: DXF R12 — 2024 · SVG
        </div>
        <div style={{ fontSize:10, color:tText('#444466'), marginBottom:16 }}>
          Built with Electron + React<br/>
          Developed by Mike Parnell<br/>
          A DMD Product
        </div>
        <button style={{ ...MS.btn, ...MS.btnPrimary, width:'100%' }} onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

// ── Layout styles ─────────────────────────────────────────────────────────────
const S = {
  app: { display:'flex', flexDirection:'column', height:'100vh', background:tBack('#0d0d1a'), color:tText('#ccc'), fontFamily:'system-ui,sans-serif', overflow:'hidden' },
  topbar: { height:36, display:'flex', alignItems:'center', background:tBack('#111128'), borderBottom:`1px solid ${tLine('#2a2a50')}`, padding:'0 10px', gap:8, flexShrink:0 },
  logo: { fontSize:13, fontWeight:700, color:tText('#7777ff'), letterSpacing:1, marginRight:8, flexShrink:0 },
  tbBtn: { background:'none', border:`1px solid ${tLine('#2a2a50')}`, color:tText('#aaaacc'), borderRadius:3, padding:'3px 8px', cursor:'pointer', fontSize:11, whiteSpace:'nowrap' },
  tbBtnActive: { background:tBack('#2a2a5a'), border:`1px solid ${tLine('#4a4aaa')}`, color:tText('#ccccff') },
  statusBar: { height:22, background:tBack('#0a0a18'), borderTop:`1px solid ${tLine('#1a1a38')}`, display:'flex', alignItems:'center', padding:'0 10px', fontSize:10, color:tText('#555577'), flexShrink:0 },
  main: { flex:1, display:'flex', overflow:'hidden' },
  leftPanel: { width:200, flexShrink:0, borderRight:`1px solid ${tLine('#2a2a50')}`, display:'flex', flexDirection:'column', overflow:'hidden' },
  canvas: { flex:1, overflow:'hidden', position: 'relative' },
  rightPanel: { flexShrink:0, display:'flex', flexDirection:'column', overflow:'hidden' },
  tabBar: { display:'flex', borderBottom:`1px solid ${tLine('#2a2a50')}`, flexShrink:0 },
  tab: (active) => ({ flex:1, padding:'5px 4px', textAlign:'center', cursor:'pointer', fontSize:10, color: active ? tText('#aaaaff') : tText('#555577'), background: active ? tBack('#1a1a38') : 'transparent', borderBottom: active ? `2px solid ${tLine('#5555cc')}` : '2px solid transparent', fontWeight: active ? 600 : 400 }),
  selInfo: { padding:'4px 8px', fontSize:10, color:tText('#555577'), borderBottom:`1px solid ${tLine('#1a1a38')}` },
  unitBadge: { fontSize:10, color:tText('#5555aa'), border:`1px solid ${tLine('#2a2a50')}`, borderRadius:3, padding:'1px 5px', marginLeft:4 },
};

const PANEL_WIDTH = 310; // the panel on the right

// The reference image's real width. Typing does not resize it until the number is whole.
function RefWidth({ mm, isInch, onChange }) {
  const [typed, setTyped] = useState(null), k = isInch ? 25.4 : 1;
  const done = () => { const v = parseFloat(typed); if (v > 0) onChange(v * k); setTyped(null); };
  return <>
    <input type="text" inputMode="decimal" title="How wide the whole picture is on the drawing" value={typed ?? +(mm / k).toFixed(isInch ? 3 : 1)}
      style={{ width:56, background:tBack('#0d0d20'), border:`1px solid ${tLine('#3a3a70')}`, color:tText('#dde'), borderRadius:3, padding:'2px 5px', fontSize:11 }}
      onChange={e => setTyped(e.target.value)} onBlur={() => typed != null && done()} onKeyDown={e => { if (e.key === 'Enter') { done(); e.target.blur(); } }} />
    <span>{isInch ? 'in' : 'mm'}</span>
  </>;
}

export default function App() {
  const { state, dispatch, getProject } = useApp();
  const { activePanelTab, statusMessage, selectedEntityIds, entities, operations, postConfig, activeTool, cadMode, refImage, workspaces, activeWorkspaceId } = state;
  const isInch = appUnits(state) === 'inch';
  const plasmaMode = !!state.plasmaMode;
  const onPlasma = plasmaMode && !cadMode;
  const carveMode = !!state.carveMode && !cadMode && !plasmaMode;
  const calc = useCalcId();
  const MM_PER_INCH = 25.4;
  const [modal, setModal] = useState(null); // 'profiles' | 'tool-library' | 'about' | 'inlay-wizard'
  const [view3d, setView3d] = useState(false);
  const [exportProblems, setExportProblems] = useState(null); // why one toolchanger program can't be written
  const [exported, setExported] = useState(null);             // [{ name, bit }] after a multi-file export
  const [showArrayModal, setShowArrayModal] = useState(false);
  const [offsetModal, setOffsetModal] = useState(null); // null | { distance: '', direction: 'both' }
  const [wcsPopover, setWcsPopover] = useState(null); // workspace id whose settings are open
  const refImageElRef = useRef(null); // cached HTMLImageElement for tracing
  const [traceThreshold, setTraceThreshold] = useState(null); // 5-95 %, null = automatic
  const [traceSmooth, setTraceSmooth] = useState(25);         // 0-100
  const [traceSpeck, setTraceSpeck] = useState(12);           // pixels: smaller shapes are ignored
  const [tracePreview, setTracePreview] = useState(null);    // live preview: { outlines (mm), threshold } or { error }
  const theme = useTheme();
  const [panelWidth, setPanelWidth] = useState(() => { try { return Math.max(PANEL_WIDTH - 40, +localStorage.getItem('dmdcam.panelWidth') || PANEL_WIDTH); } catch { return PANEL_WIDTH; } });
  useEffect(() => { try { localStorage.setItem('dmdcam.panelWidth', panelWidth); } catch { /* only a convenience */ } }, [panelWidth]);
  const startPanelDrag = e => {
    e.preventDefault();
    const x0 = e.clientX, w0 = panelWidth;
    const move = ev => setPanelWidth(Math.round(Math.max(PANEL_WIDTH - 40, Math.min(window.innerWidth * 0.5, w0 + x0 - ev.clientX))));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // A carving being worked out in the background is no use once its model, board or settings change.
  useEffect(() => { dropOldCalc(state, dispatch); }, [operations, state.stlModel, state.stockConfig, state.workspaces]); // eslint-disable-line

  // Toolpaths dropped because the stock or the drawing changed are made again, one
  // at a time, once the changing is over (off the Stock tab, and off CAD).
  useEffect(() => {
    if (cadMode || activePanelTab === 'stock') return undefined;
    const here = id => entities.some(e => e.id === id);
    const waiting = operations.filter(o => o.recalc && !o.toolpath && o.enabled && calc !== o.id && (o.type === 'stlraster' ? state.stlModel : !o.selectedIds?.length ? entities.length : o.selectedIds.some(here)));
    if (!waiting.length) return undefined;
    const op = waiting[0];
    dispatch({ type: 'SET_STATUS', payload: `Recalculating ${op.name}…${waiting.length > 1 ? ` (${waiting.length} to go)` : ''}` });
    if (op.type === 'stlraster') { // in the background, once the typing has stopped
      if (calc) return undefined;
      const later = setTimeout(() => startCalc(op, state, dispatch, `Recalculating ${op.name}`), 500);
      return () => clearTimeout(later);
    }
    const timer = setTimeout(() => {
      let toolpath = null, status = 'Recalculated, because the stock or drawing had changed. Ready to export.';
      try { toolpath = calculateOperation(op, state); }
      catch (e) { console.error(e); status = `${op.name} could not be recalculated: ${e.message}`; }
      dispatch({ type: 'SET_OPERATION_TOOLPATH', payload: { id: op.id, toolpath } });
      dispatch({ type: 'SET_STATUS', payload: status });
    }, 60);
    return () => clearTimeout(timer);
  }, [operations, entities, cadMode, activePanelTab, state.stockConfig, state.workspaces, state.tools, calc]); // eslint-disable-line

  const grayRef = useRef(null); // the image's grey levels: { img, gray, w, h, scale }
  const [traceOn, setTraceOn] = useState(false);             // auto-trace is opt-in: off = image only, to draw over by hand

  useEffect(() => {
    if (window.electron) {
      window.electron.getTools().then(tools => dispatch({ type: 'SET_TOOLS', payload: tools }));
    }
  }, []);

  // The PLASMA machine's X0 Y0 corner, for the canvas, the Sheet tab and ▦ Nest.
  const loadPlasmaOrigin = useCallback(() => {
    loadPlasmaMachine().then(m => dispatch({ type: 'SET_PLASMA_TABLE', payload: plasmaTable(m) }));
  }, [dispatch]);
  useEffect(() => { loadPlasmaOrigin(); }, [loadPlasmaOrigin]);

  // Live trace preview. The tracing is in pixels, so moving or resizing the image doesn't repeat it.
  const imageUrl = refImage?.dataUrl;
  const [traced, setTraced] = useState(null);
  useEffect(() => {
    if (!traceOn || !imageUrl) { setTraced(null); return undefined; }
    const timer = setTimeout(() => {
      const img = refImageElRef.current;
      if (!img) return;
      try {
        if (grayRef.current?.img !== img) grayRef.current = { img, ...imageGray(img) };
        const { gray, w, h, scale } = grayRef.current, threshold = traceThreshold == null ? autoThreshold(gray) : traceThreshold / 100;
        setTraced({ outlines: traceGray(gray, w, h, { threshold, smooth: traceSmooth / 100, speck: traceSpeck }), scale, threshold });
      } catch (e) { setTraced({ outlines: [], error: e.message }); }
    }, 60);
    return () => clearTimeout(timer);
  }, [traceOn, imageUrl, traceThreshold, traceSmooth, traceSpeck]);
  useEffect(() => {
    setTracePreview(traced && refImage ? { ...traced, outlines: placeTrace(traced.outlines, traced.scale, refImage) } : null);
  }, [traced, refImage]);

  // Load a project file passed as CLI argument (file association double-click at launch)
  useEffect(() => {
    if (!window.electron?.getInitialFile) return;
    window.electron.getInitialFile().then(result => {
      if (result) {
        dispatch({ type: 'LOAD_PROJECT', payload: result.data });
        dispatch({ type: 'SET_PROJECT_PATH', payload: result.path });
        dispatch({ type: 'SET_STATUS', payload: `Opened: ${result.path}` });
      }
    });
  }, []);

  // Load a project file when the app is already running and a second .dmdcam is double-clicked
  useEffect(() => {
    if (!window.electron?.onOpenFile) return;
    return window.electron.onOpenFile((result) => {
      if (result) {
        dispatch({ type: 'LOAD_PROJECT', payload: result.data });
        dispatch({ type: 'SET_PROJECT_PATH', payload: result.path });
        dispatch({ type: 'SET_STATUS', payload: `Opened: ${result.path}` });
      }
    });
  }, [dispatch]);

  useEffect(() => {
    if (!window.electron) return;
    // With the cursor in a text box, the Edit menu acts on the text.
    const box = () => {
      const el = document.activeElement;
      return el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(range|checkbox|radio|button|color)$/.test(el.type))) ? el : null;
    };
    const say = msg => dispatch({ type: 'SET_STATUS', payload: msg });
    return window.electron.onMenu(async (event, ...args) => {
      switch (event) {
        case 'menu-undo':
          if (box()) document.execCommand('undo');
          else if (state.entityHistory.length) { dispatch({ type: 'UNDO_ENTITY' }); say('Undid the last drawing change'); }
          else say('Nothing to undo');
          break;
        case 'menu-redo':
          if (box()) document.execCommand('redo');
          else if (state.entityFuture.length) { dispatch({ type: 'REDO_ENTITY' }); say('Redid the drawing change'); }
          else say('Nothing to redo');
          break;
        case 'menu-delete-selected':
          if (box() || !selectedEntityIds.length) break;
          if (cadMode) dispatch({ type: 'DELETE_ENTITIES', payload: selectedEntityIds });
          else say('Switch to the CAD tab to delete drawing geometry');
          break;
        case 'menu-zoom-in':          dispatch({ type: 'SET_VIEWPORT', payload: { zoom: state.viewport.zoom * 1.4 } }); break;
        case 'menu-zoom-out':         dispatch({ type: 'SET_VIEWPORT', payload: { zoom: state.viewport.zoom / 1.4 } }); break;
        case 'menu-import-dxf':       importDxf(); break;
        case 'menu-import-svg':       importSvg(); break;
        case 'menu-export-svg':       exportSvgFile(); break;
        case 'menu-export-dxf':       exportDxfFile(); break;
        case 'menu-export-gcode':     (plasmaMode && !cadMode ? exportPlasmaGcode() : exportGcode()); break;
        case 'menu-zoom-fit':         window.dispatchEvent(new Event('dmdcam-zoom-fit')); break; // the canvas knows its size
        case 'menu-toggle-toolpaths': dispatch({ type: 'TOGGLE_TOOLPATHS' }); break;
        case 'menu-toggle-rapids':    dispatch({ type: 'TOGGLE_RAPIDS' }); break;
        case 'menu-tool-library':     setModal('tool-library'); break;
        case 'menu-machine-setup':    setModal('profiles'); break;
        case 'menu-post-settings':    setModal('profiles'); break;
        case 'menu-about':            setModal('about'); break;
        case 'menu-inlay-wizard':    setModal('inlay-wizard'); break;
        case 'menu-new-project':      newProject(); break;
        case 'menu-open-project':     openProject(); break;
        case 'menu-save-project':     saveProject(false); break;
        case 'menu-save-project-as':  saveProject(true); break;
        case 'menu-select-all':       if (box()) box().select(); else dispatch({ type: 'SELECT_ENTITIES', payload: visibleShapes(entities, state.layers).map(e => e.id) }); break;
        case 'menu-import-image':     importRefImage(); break;
      }
    });
  }, [state, entities, operations]);

  // CAD tool keyboard shortcuts
  useEffect(() => {
    const TOOL_KEYS = {
      s: 'select', l: 'line', c: 'circle', a: 'arc',
      r: 'rect',   p: 'polyline', m: 'mirror',
      t: 'trim',   e: 'extend',   f: 'fillet', h: 'chamfer',
    };
    const onKey = (ev) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!cadMode || ev.ctrlKey || ev.altKey || ev.metaKey || state.textEdit) return;
      // A / L / C / 3 are handled inside the polyline tool itself — don't intercept them here
      if (activeTool === 'polyline') return;
      const tool = TOOL_KEYS[ev.key.toLowerCase()];
      if (tool) { ev.preventDefault(); dispatch({ type: 'SET_ACTIVE_TOOL', payload: tool }); return; }
      if (ev.key.toLowerCase() === 'o' && selectedEntityIds.length > 0) {
        ev.preventDefault();
        setOffsetModal({ distance: isInch ? '0.1' : '2', direction: 'expand' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cadMode, activeTool, selectedEntityIds, dispatch, isInch, state.textEdit]);

  const importDxf = useCallback(async () => {
    try {
      let content;
      if (window.electron) {
        const result = await window.electron.openDxf();
        if (!result) return;
        content = result.content;
      } else {
        const input = document.createElement('input');
        input.type = 'file'; input.accept = '.dxf';
        content = await new Promise((res, rej) => {
          input.onchange = e => { const f = e.target.files[0]; if (!f) return rej(); const r = new FileReader(); r.onload = ev => res(ev.target.result); r.readAsText(f); };
          input.click();
        });
      }
      dispatch({ type: 'SET_STATUS', payload: 'Parsing DXF...' });
      const { entities: drawn, layers, dxfUnits, skipped = {} } = parseDxf(content);
      // No units in the file: take it to be in what the app is set to.
      const entities = dxfUnits === 'unitless' && appUnits(state) === 'inch' ? scaleEntities(drawn, 25.4) : drawn;
      const bounds = getBounds(entities);
      dispatch({ type: 'SET_DXF', payload: { entities, layers, bounds } });

      const units = appUnits(state);
      let statusMsg;
      if (dxfUnits !== 'unitless' && dxfUnits !== units) {
        const dxfLabel = dxfUnits === 'inch' ? 'inches' : 'mm';
        const appLabel = units === 'inch' ? 'inches' : 'mm';
        statusMsg = `DXF imported as ${dxfLabel} — your current unit setting is ${appLabel}, coordinates have been converted`;
      } else {
        const unitNote = dxfUnits === 'unitless' ? `no units, taken as ${units === 'inch' ? 'inches' : 'mm'}` : dxfUnits === 'inch' ? 'inches' : 'mm';
        statusMsg = `Loaded ${entities.length} entities from ${Object.keys(layers).length} layers (DXF: ${unitNote})`;
      }
      const words = { TEXT: 'text', MTEXT: 'text', ATTDEF: 'text', DIMENSION: 'dimensions', HATCH: 'hatches', INSERT: 'empty blocks', POINT: 'points' };
      const left = {};
      for (const [t, n] of Object.entries(skipped)) { const k = words[t] || t.toLowerCase(); left[k] = (left[k] || 0) + n; }
      if (Object.keys(left).length) statusMsg += `. Left out: ${Object.entries(left).map(([k, n]) => `${n} ${k}`).join(', ')}`;
      dispatch({ type: 'SET_STATUS', payload: statusMsg });
    } catch (err) {
      dispatch({ type: 'SET_STATUS', payload: 'DXF import failed: ' + err.message });
    }
  }, [dispatch, state.units, postConfig]);

  const importSvg = useCallback(async () => {
    try {
      let content;
      if (window.electron) {
        const result = await window.electron.openSvg();
        if (!result) return;
        content = result.content;
      } else {
        const input = document.createElement('input');
        input.type = 'file'; input.accept = '.svg';
        content = await new Promise((res, rej) => {
          input.onchange = e => { const f = e.target.files[0]; if (!f) return rej(); const r = new FileReader(); r.onload = ev => res(ev.target.result); r.readAsText(f); };
          input.click();
        });
      }
      dispatch({ type: 'SET_STATUS', payload: 'Parsing SVG...' });
      const { entities, layers } = parseSvg(content);
      const bounds = getBounds(entities);
      dispatch({ type: 'SET_DXF', payload: { entities, layers, bounds } });
      dispatch({ type: 'SET_STATUS', payload: `Loaded ${entities.length} entities from ${Object.keys(layers).length} layers (SVG)` });
    } catch (err) {
      dispatch({ type: 'SET_STATUS', payload: 'SVG import failed: ' + err.message });
    }
  }, [dispatch]);

  const exportDxfFile = useCallback(async () => {
    if (entities.length === 0) {
      dispatch({ type: 'SET_STATUS', payload: 'No entities to export' });
      return;
    }
    const dxfContent = generateDxf(entities, state.layers, operations, { units: isInch ? 'inch' : 'mm' });
    if (window.electron) {
      const savePath = await window.electron.saveDxf('export.dxf');
      if (savePath) {
        await window.electron.writeFile(savePath, dxfContent);
        dispatch({ type: 'SET_STATUS', payload: `DXF exported: ${savePath.split(/[\\/]/).pop()}` });
      }
    } else {
      const blob = new Blob([dxfContent], { type: 'application/dxf' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'export.dxf';
      a.click();
      URL.revokeObjectURL(a.href);
      dispatch({ type: 'SET_STATUS', payload: 'DXF exported' });
    }
  }, [entities, state.layers, operations, isInch, dispatch]);

  const exportSvgFile = useCallback(async () => {
    if (entities.length === 0) {
      dispatch({ type: 'SET_STATUS', payload: 'No entities to export' });
      return;
    }
    const svgContent = generateSvg(entities, state.layers, operations);
    if (window.electron) {
      const savePath = await window.electron.saveSvg('export.svg');
      if (savePath) {
        await window.electron.writeFile(savePath, svgContent);
        dispatch({ type: 'SET_STATUS', payload: `SVG exported: ${savePath.split(/[\\/]/).pop()}` });
      }
    } else {
      const blob = new Blob([svgContent], { type: 'image/svg+xml' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'export.svg';
      a.click();
      URL.revokeObjectURL(a.href);
      dispatch({ type: 'SET_STATUS', payload: 'SVG exported' });
    }
  }, [entities, state.layers, operations, dispatch]);

  function applyWCSOffset(ops, ws) {
    const ox = ws.wcsX || 0, oy = ws.wcsY || 0, oz = ws.wcsZ || 0;
    if (!ox && !oy && !oz) return ops;
    return ops.map(op => {
      if (!op.toolpath?.moves?.length) return op;
      return {
        ...op,
        toolpath: {
          ...op.toolpath,
          moves: op.toolpath.moves.map(m => ({
            ...m,
            ...(m.x !== undefined && { x: +(m.x - ox).toFixed(4) }),
            ...(m.y !== undefined && { y: +(m.y - oy).toFixed(4) }),
            ...(m.z !== undefined && { z: +(m.z - oz).toFixed(4) }),
          })),
        },
      };
    });
  }

  // PLASMA screen export: every calculated Plasma Cut into one program, with
  // the post chosen in ⚙ Machine (DMD-C3 Plasma Control or CandCNC
  // CommandCNC). Each cut gets its material's torch values (op._cut) from
  // the material library.
  // Never write a file with a cut missing: true (and says so) when an operation
  // that is turned on has no toolpath. Ones waiting to be recalculated get it now.
  const notReady = plasma => {
    const missing = operations.filter(op => op.enabled && !op.toolpath && (op.type === 'plasma') === plasma);
    if (!missing.length) return false;
    const auto = missing.every(op => op.recalc), names = missing.map(op => op.name).join(', ');
    dispatch({ type: 'SET_PANEL_TAB', payload: 'operations' });
    // After the recalculation has had its say in the status line.
    setTimeout(() => dispatch({ type: 'SET_STATUS', payload: auto
      ? 'Not saved yet: the stock or drawing had changed, so it is being recalculated. Export again when the dots are green.'
      : `Not saved: ${names} ${missing.length === 1 ? 'is' : 'are'} not calculated. Click ⟳ All, or turn off what you don't want cut (●).` }), 0);
    return true;
  };

  const exportPlasmaGcode = useCallback(async ({ save = true } = {}) => {
    if (save && notReady(true)) return;
    const ops = operations.filter(op => op.type === 'plasma' && op.enabled && op.toolpath?.moves?.length > 0);
    if (ops.length === 0) {
      dispatch({ type: 'SET_STATUS', payload: 'Calculate the plasma cuts first (⟳ on each, or ⟳ All)' });
      return;
    }
    const [machine, materials] = await Promise.all([loadPlasmaMachine(), loadPlasmaMaterials()]);
    const pp = POST_PROCESSORS[machine.postProcessor] || POST_PROCESSORS.dmdPlasma;
    const saved = machine.settings[pp.id] || {};
    const table = plasmaTable(machine);
    // The zero is the corner of the stock the cuts were drawn on, whichever tab is open.
    const looseOp = ops.find(op => !op.params?.sheet) || ops[0];
    const looseZero = plasmaZero(looseOp.workspaceId ? workspaceStock(state, looseOp.workspaceId) : state.stockConfig, table.origin);
    const fileBase = safeName(state.projectName) || safeName((state.projectPath || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '')) || 'plasma';
    // A program that needs more X or Y travel than the table has (from its X0 Y0, which it starts and ends at).
    const len = v => (isInch ? `${(v / 25.4).toFixed(2)}"` : `${Math.round(v)} mm`);
    const overTravel = (list, zero, label) => {
      if (!(table.travelX > 0 && table.travelY > 0)) return null;
      let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
      for (const op of list) {
        for (const m of op.toolpath.moves) {
          if (m.x !== undefined) { x0 = Math.min(x0, m.x - zero.x); x1 = Math.max(x1, m.x - zero.x); }
          if (m.y !== undefined) { y0 = Math.min(y0, m.y - zero.y); y1 = Math.max(y1, m.y - zero.y); }
        }
      }
      const over = [];
      if (x1 - x0 > table.travelX + 0.5) over.push(`X ${len(x1 - x0)} (table ${len(table.travelX)})`);
      if (y1 - y0 > table.travelY + 0.5) over.push(`Y ${len(y1 - y0)} (table ${len(table.travelY)})`);
      return over.length ? `${label}: ${over.join(', ')}` : null;
    };
    const tooBig = warns => !warns.length || !save || !window.electron
      || window.confirm(`Bigger than the table travel (⚙ Machine):\n${warns.join('\n')}\n\nExport anyway?`);
    const first = ops[0].params || {};
    const mixed = ops.some(op => Math.abs((op.params?.kerf ?? 0) - (first.kerf ?? 0)) > 1e-6);
    const cfg = {
      ...pp.defaultSettings,
      ...saved,
      postProcessor: pp.id,
      units: saved.units || (isInch ? 'inch' : 'mm'),
      lineNumbering: false,
      // A cut straight from the drawing: the stock's corner (⚙ Machine) is X0 Y0.
      stockOriginX: looseZero.x,
      stockOriginY: looseZero.y,
      // One material per program; cuts with different kerfs can't share a tag.
      plasmaMaterialTag: mixed ? null : materialTagLine({ materialId: first.materialId, thicknessId: first.thicknessId, name: first.materialName, kerfMm: first.kerf ?? 0 }),
      plasmaMaterialName: mixed ? null : first.materialName,
    };
    const posted = ops.map(op => ({ ...op, _cut: cutSettingsFor(materials, op.params) }));
    // The program sets the plasma cutter only if the material has amps.
    const noAmps = pp.id === 'commandCnc' && cfg.rs485 ? [...new Set(posted.filter(op => !(op._cut.amps > 0)).map(op => op.params?.materialName || 'this material'))] : [];
    const ampsNote = noAmps.length ? ` — ⚠ no amps set for ${noAmps.join(', ')}: set the cutter by hand, or add them in Materials` : '';

    // Part List sheets: one program per sheet, each with its own corner (⚙ Machine's origin) as 0,0.
    const sheetOps = posted.filter(op => op.params?.sheet);
    if (sheetOps.length) {
      const bySheet = new Map();
      for (const op of sheetOps) {
        if (!bySheet.has(op.params.sheet.id)) bySheet.set(op.params.sheet.id, []);
        bySheet.get(op.params.sheet.id).push(op);
      }
      const warns = [];
      const programs = [...bySheet.values()].map((sheetOpsOne, i) => {
        const sh = sheetOpsOne[0].params.sheet;
        const name = sheetOpsOne[0].params.materialName;
        const zero = rectCorner(sh, table.origin);
        const w = overTravel(sheetOpsOne, zero, `Sheet ${i + 1}`);
        if (w) warns.push(w);
        return {
          suffix: `-sheet${i + 1}`,
          gcode: generateForPP(pp.id, sheetOpsOne, { ...cfg, stockOriginX: zero.x, stockOriginY: zero.y, plasmaMaterialName: name, plasmaMaterialTag: null }),
        };
      });
      // Cuts outside the nest (left in the drawing) get their own, clearly named file.
      const loose = posted.filter(op => !op.params?.sheet);
      if (loose.length) {
        const w = overTravel(loose, looseZero, 'Loose cuts');
        if (w) warns.push(w);
        programs.push({ suffix: '-loose', gcode: generateForPP(pp.id, loose, cfg) });
      }
      dispatch({ type: 'SET_GCODE', payload: programs[0].gcode });
      dispatch({ type: 'SET_PANEL_TAB', payload: 'gcode' });
      if (warns.length) dispatch({ type: 'SET_STATUS', payload: `⚠ Bigger than the table — ${warns.join('; ')}` });
      if (!tooBig(warns)) return;
      if (save && window.electron) {
        const base = await window.electron.saveGcodeInlay(`${fileBase}.${cfg.fileExt || 'nc'}`);
        if (base) {
          const m = base.match(/^(.*?)(\.[^.\\/]+)?$/);
          const ext = m[2] || `.${cfg.fileExt || 'nc'}`;
          const name = m[1].split(/[\\/]/).pop();
          for (const p of programs) await window.electron.writeFile(`${m[1]}${p.suffix}${ext}`, p.gcode);
          // Name every file and its pierce count, so the right one gets loaded.
          const cuts = g => (g.match(/^M3\b/gm) || []).length;
          const list = programs.map(p => `${name}${p.suffix}${ext} (${cuts(p.gcode)} cuts)`).join(', ');
          dispatch({ type: 'SET_STATUS', payload: `${warns.length ? '⚠ ' : ''}Exported ${programs.length} file${programs.length === 1 ? '' : 's'}: ${list}${loose.length ? ' — -loose has cuts that are not on a nested sheet' : ''}${warns.length ? ` — bigger than the table: ${warns.join('; ')}` : ''}${ampsNote}` });
        }
      }
      return;
    }

    const gcode = generateForPP(pp.id, posted, cfg);
    dispatch({ type: 'SET_GCODE', payload: gcode });
    dispatch({ type: 'SET_PANEL_TAB', payload: 'gcode' });
    const warn = overTravel(posted, looseZero, 'Program');
    if (warn) dispatch({ type: 'SET_STATUS', payload: `⚠ Bigger than the table — ${warn}` });
    if (!tooBig(warn ? [warn] : [])) return;
    if (save && window.electron) {
      const path = await window.electron.saveGcode(`${fileBase}.${cfg.fileExt || 'nc'}`);
      if (path) {
        await window.electron.writeFile(path, gcode);
        dispatch({ type: 'SET_STATUS', payload: `${warn ? '⚠ ' : ''}Exported: ${path.split(/[\\/]/).pop()}${mixed ? ' — cuts have different kerfs, so no material tag was written' : ''}${warn ? ` — bigger than the table: ${warn}` : ''}${ampsNote}` });
      }
    }
  }, [operations, postConfig, isInch, state, dispatch]);

  // Post settings for one workspace: X0 Y0 is the datum of its own board.
  function postFor(ws) {
    const st = workspaceStock(state, ws.id ?? activeWorkspaceId);
    return { ...state.postConfig, wcs: st.wcs, stockOriginX: st.stockOriginX ?? 0, stockOriginY: st.stockOriginY ?? 0 };
  }

  // Everything the export needs: each workspace is a board with its own zero.
  // Toolchanger and tool numbers belong to the machine, not the project.
  function exportBoards(only) {
    return (workspaces || []).map(ws => {
      const ops = operations.filter(op => op.type !== 'plasma' && op.enabled && op.toolpath?.moves?.length > 0 && (op.workspaceId ?? 'default') === ws.id);
      const ox = ws.wcsX || 0, oy = ws.wcsY || 0, oz = ws.wcsZ || 0;
      return {
        id: ws.id, name: ws.name, ops: applyWCSOffset(ops, ws),
        cfg: { ...postFor(ws), toolNumbers: machine?.toolNumbers || state.postConfig.toolNumbers || {} },
        notes: ox || oy || oz ? [`WCS offset X${ox.toFixed(4)} Y${oy.toFixed(4)} Z${oz.toFixed(4)} mm: zero the machine at that point of the drawing`] : [],
      };
    }).filter(b => b.ops.length > 0 && (!only || b.id === only));
  }
  const machine = state.machineProfiles.find(p => p.id === state.activeProfileId);
  const toolChanger = !!machine?.settings?.toolChanger && state.postConfig.postProcessor !== 'grbl';
  // The name typed at the top, or else the project file's.
  const jobName = safeName(state.projectName) || safeName((state.projectPath || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, ''));

  // The G-code tab shows the workspace you are in, as its files will be.
  function previewGcode() {
    const boards = exportBoards(activeWorkspaceId);
    if (!boards.length) { dispatch({ type: 'SET_STATUS', payload: 'No calculated operations in this workspace' }); return; }
    const plan = planExport(exportBoards(), state.tools || [], toolChanger);
    if (plan.problems.length) { setExportProblems(plan.problems); return; }
    const mine = plan.files.filter(f => f.board === boards[0].id);
    dispatch({ type: 'SET_GCODE', payload: mine.map(f => (mine.length > 1 ? `(======== ${(jobName || 'toolpath') + f.suffix}.nc ========)\n` : '') + f.gcode).join('\n\n') });
  }

  async function exportGcode(separate = false) {
    // Router/mill operations only — Plasma Cuts are posted from the PLASMA screen.
    if (notReady(false)) return;
    const boards = exportBoards();
    if (!boards.length) {
      dispatch({ type: 'SET_STATUS', payload: 'Calculate operations first' });
      dispatch({ type: 'SET_PANEL_TAB', payload: 'gcode' });
      return;
    }
    const plan = planExport(boards, state.tools || [], toolChanger && separate !== true);
    if (plan.problems.length) { setExportProblems(plan.problems); return; }
    const big = operations.some(o => o.type === 'stlraster' && o.enabled && o.toolpath?.moves?.length > 50000);
    if (big) dispatch({ type: 'SET_STATUS', payload: 'Checking bit lengths…' });
    const short = big ? await shortBitsAway(state) || [] : shortBits(state);
    if (big) dispatch({ type: 'SET_STATUS', payload: 'Ready to save' });
    if (short.length && !window.confirm(`${short.join('\n\n')}\n\nExport anyway?`)) { dispatch({ type: 'SET_STATUS', payload: 'Not exported: a bit is too short for the cut' }); return; }
    setExportProblems(null);
    dispatch({ type: 'SET_PANEL_TAB', payload: 'gcode' });
    if (plan.files.length === 1) dispatch({ type: 'SET_GCODE', payload: plan.files[0].gcode });

    // One save window; the name chosen there is what every file starts with.
    let base = jobName || 'toolpath', ext = 'nc';
    if (window.electron) {
      const chosen = await (plan.files.length > 1 ? window.electron.saveGcodeInlay : window.electron.saveGcode)(`${base}.nc`);
      if (!chosen) return;
      ext = chosen.match(/\.([^.\\/]+)$/)?.[1] || 'nc';
      base = chosen.replace(/\.[^.\\/]+$/, '');
    }
    const saved = [];
    for (const { suffix, gcode, bit } of plan.files) {
      const filename = `${base}${suffix}.${ext}`;
      if (window.electron) await window.electron.writeFile(filename, gcode);
      else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([gcode], { type: 'text/plain' }));
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
      }
      saved.push({ name: filename.split(/[\\/]/).pop(), bit });
    }
    dispatch({ type: 'SET_STATUS', payload: `Exported: ${saved.map(f => f.name).join(', ')}` });
    if (saved.length > 1) setExported(saved);
  }

  const importRefImage = useCallback(async () => {
    let dataUrl;
    if (window.electron) {
      dataUrl = await window.electron.openImage();
    } else {
      dataUrl = await new Promise((res, rej) => {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.accept = 'image/*';
        inp.onchange = ev => {
          const f = ev.target.files[0]; if (!f) return rej();
          const r = new FileReader();
          r.onload = e => res(e.target.result);
          r.readAsDataURL(f);
        };
        inp.click();
      });
    }
    if (!dataUrl) return;
    // Load the image to get natural dimensions
    const img = new Image();
    img.onload = () => {
      refImageElRef.current = img;
      // Default scale: fit the image into ~200mm wide area
      const mmPerPixel = Math.min(0.5, 200 / (img.naturalWidth || 1));
      dispatch({ type: 'SET_REF_IMAGE', payload: { dataUrl, x: 0, y: 0, mmPerPixel, opacity: 0.35 } });
      setTraceOn(false);
      dispatch({ type: 'SET_STATUS', payload: `Reference image loaded (${img.naturalWidth}×${img.naturalHeight}px) — draw over it, or ✎ Trace to auto-trace` });
    };
    img.src = dataUrl;
  }, [dispatch]);

  const runAutoTrace = useCallback(() => {
    const outlines = tracePreview?.outlines || [];
    if (!outlines.length) {
      dispatch({ type: 'SET_STATUS', payload: 'Nothing traced yet: adjust Threshold until the cyan outlines show' });
      return;
    }
    // Exactly what the preview shows, one closed outline per shape.
    const added = outlines.map(o => ({ id: uuid(), type: 'polyline', layer: '0', closed: true, vertices: o.vertices }));
    dispatch({ type: 'ADD_ENTITIES', payload: added });
    dispatch({ type: 'SELECT_ENTITIES', payload: added.map(e => e.id) });
    setTraceOn(false);
    const pieces = added.flatMap(e => e.vertices), arcs = pieces.filter(v => v.bulge).length;
    dispatch({ type: 'SET_STATUS', payload: `Traced ${added.length} closed outline${added.length === 1 ? '' : 's'} (${arcs} arcs, ${pieces.length - arcs} lines). ✕ Img takes the picture away.` });
  }, [tracePreview, dispatch]);

  function runOffset(distance, direction) {
    const sel = entities.filter(e => selectedEntityIds.includes(e.id));
    if (!sel.length) return;
    if (!(distance > 0)) { dispatch({ type: 'SET_STATUS', payload: 'Type a distance first' }); return; }
    const dirs = direction === 'both' ? [distance, -distance] : direction === 'expand' ? [distance] : [-distance];
    const newEnts = dirs.flatMap(d => offsetShapes(sel, d));
    if (!newEnts.length) dispatch({ type: 'SET_STATUS', payload: 'That distance is too big: nothing is left of the shape' });
    if (newEnts.length) {
      dispatch({ type: 'ADD_ENTITIES', payload: newEnts });
      dispatch({ type: 'SET_STATUS', payload: `Offset created ${newEnts.length} entit${newEnts.length > 1 ? 'ies' : 'y'}` });
    }
    setOffsetModal(null);
  }

  const newProject = useCallback(() => {
    if (state.dirty && !window.confirm('Discard unsaved changes?')) return;
    dispatch({ type: 'LOAD_PROJECT', payload: {} });
    dispatch({ type: 'SET_STATUS', payload: 'New project' });
  }, [state.dirty, dispatch]);

  const openProject = useCallback(async () => {
    if (state.dirty && !window.confirm('Discard unsaved changes?')) return;
    if (window.electron) {
      const result = await window.electron.openProject();
      if (result) { dispatch({ type: 'LOAD_PROJECT', payload: result.data }); dispatch({ type: 'SET_PROJECT_PATH', payload: result.path }); dispatch({ type: 'SET_STATUS', payload: `Opened: ${result.path}` }); }
    }
  }, [state.dirty, dispatch]);

  const saveProject = useCallback(async (saveAs = false) => {
    const data = JSON.stringify(getProject());
    if (window.electron) {
      let path = saveAs ? null : state.projectPath;
      if (!path) path = await window.electron.saveProject(state.projectPath || (safeName(state.projectName) ? `${safeName(state.projectName)}.dmdcam` : null));
      if (path) { await window.electron.writeFile(path, data); dispatch({ type: 'SET_PROJECT_PATH', payload: path }); dispatch({ type: 'SET_DIRTY', payload: false }); dispatch({ type: 'SET_STATUS', payload: `Saved: ${path}` }); }
    }
  }, [getProject, state.projectPath, dispatch]);

  function handleInlayGenerate(pocketOp, plugOps) {
    const pocketWsId = uuid();
    const { width, length, datum } = state.stockConfig;
    // Board sizes typed in the wizard. 0 = not given: the pocket keeps the
    // board in the Stock tab, a plug gets one with room to clear around it.
    dispatch({ type: 'ADD_WORKSPACE', payload: { id: pocketWsId, name: pocketOp.name, color: '#1a5a2a',
      stock: { width: pocketOp.params.stockW || width, length: pocketOp.params.stockH || length } } });
    dispatch({ type: 'ADD_OPERATION', payload: { ...pocketOp, workspaceId: pocketWsId } });
    let lastPlugWsId = pocketWsId;
    for (const plugOp of plugOps) {
      const plugWsId = uuid();
      lastPlugWsId = plugWsId;
      const b = getBounds(entities.filter(e => plugOp.selectedIds.includes(e.id)));
      const { stockW, stockH, ...plugParams } = plugOp.params;
      const room = 2 * Math.max(19.05, plugParams.boundaryEnabled ? (plugParams.boundaryOffset || 0) + 12.7 : 0);
      const pw = stockW || b.maxX - b.minX + room, pl = stockH || b.maxY - b.minY + room;
      const fx = datum[1] === 'l' ? 0 : datum[1] === 'c' ? 0.5 : 1, fy = datum[0] === 'b' ? 0 : datum[0] === 'm' ? 0.5 : 1;
      dispatch({ type: 'ADD_WORKSPACE', payload: { id: plugWsId, name: plugOp.name, color: '#1a2a5a', stock: {
        width: pw, length: pl, topZ: plugParams.topZ ?? 0, stockOffset: 0,
        stockOriginX: (b.minX + b.maxX) / 2 + (fx - 0.5) * pw, stockOriginY: (b.minY + b.maxY) / 2 + (fy - 0.5) * pl,
      } } });
      dispatch({ type: 'ADD_OPERATION', payload: { ...plugOp, params: plugParams, workspaceId: plugWsId } });

      // Create boundary contour as a real CAD entity so it's visible immediately.
      // Apply the same mirroring the toolpath uses so the entity matches the plug's
      // actual cut position, not the (possibly unmirrored) pocket entity positions.
      const p = plugOp.params;
      if (p.boundaryEnabled && (p.boundaryOffset ?? 0) > 0) {
        let plugEnts = entities.filter(e => plugOp.selectedIds.includes(e.id));
        if (p.mirror === 'x') plugEnts = mirrorEntitiesX(plugEnts);
        else if (p.mirror === 'y') plugEnts = mirrorEntitiesY(plugEnts);

        const allPts = plugEnts.map(e => {
          switch (e.type) {
            case 'circle':   return circleToPoints(e.center, e.radius, 64);
            case 'arc':      return arcToPoints(e.center, e.radius, e.startAngle, e.endAngle, 48);
            case 'polyline': return polylineToPoints(e.vertices, e.closed);
            case 'ellipse': {
              const { center, rx, ry, rotation = 0 } = e;
              const cos = Math.cos(rotation), sin = Math.sin(rotation);
              return Array.from({ length: 64 }, (_, i) => {
                const t = (i / 64) * 2 * Math.PI;
                const lx = rx * Math.cos(t), ly = ry * Math.sin(t);
                return { x: center.x + lx * cos - ly * sin, y: center.y + lx * sin + ly * cos };
              });
            }
            default: return null;
          }
        }).filter(pts => pts && pts.length >= 3).map(pts => stripClose([...pts]));

        if (allPts.length > 0) {
          const toCCW = pts => isClockwise(pts) ? [...pts].reverse() : pts;
          const outerPts = allPts.filter(pts => {
            const cx = pts.reduce((s, pt) => s + pt.x, 0) / pts.length;
            const cy = pts.reduce((s, pt) => s + pt.y, 0) / pts.length;
            return !allPts.some(other => other !== pts && pointInPolygon({ x: cx, y: cy }, other));
          });
          const expanded = outerPts
            .flatMap(pts => roundedOffsetPolyline(toCCW(pts), -p.boundaryOffset, true))
            .filter(r => r?.length >= 3)
            .map(r => toCCW(stripClose([...r])));
          if (expanded.length > 0) {
            const unioned = unionPolygons(expanded);
            const boundaryEnts = unioned.map(pts => ({
              id: uuid(), type: 'polyline', layer: plugOp.name,
              vertices: pts.map(pt => ({ x: pt.x, y: pt.y })), closed: true,
            }));
            if (boundaryEnts.length > 0) dispatch({ type: 'ADD_ENTITIES', payload: boundaryEnts });
          }
        }
      }
    }
    // Switch to the plug workspace so the boundary entity is viewed in plug context.
    dispatch({ type: 'SET_ACTIVE_WORKSPACE', payload: lastPlugWsId });
    dispatch({ type: 'SET_PANEL_TAB', payload: 'operations' });
    dispatch({ type: 'SET_STATUS', payload: `Inlay: Pocket + ${plugOps.length} plug workspace${plugOps.length > 1 ? 's' : ''} created` });
  }

  const enabledOpsCount = operations.filter(o => o.enabled).length;
  const calculatedCount = operations.filter(o => o.enabled && o.toolpath).length;
  const unitsLabel = isInch ? 'INCH' : 'MM';

  return (
    <div style={S.app}>
      {/* Modals */}
      {modal === 'profiles' && <MachineProfilesModal onClose={() => setModal(null)} />}
      {modal === 'nest' && <PartListModal partList={state.partList} entities={entities} selectedEntityIds={selectedEntityIds} activeWorkspaceId={activeWorkspaceId} stockConfig={state.stockConfig} table={state.plasmaTable} isInch={isInch} dispatch={dispatch} onClose={() => setModal(null)} />}
      {modal === 'plasma-machine' && <PlasmaMachineModal isInch={isInch} onClose={() => setModal(null)} onSaved={() => { loadPlasmaOrigin(); dispatch({ type: 'SET_STATUS', payload: 'Plasma machine saved' }); }} />}
      {modal === 'plasma-materials' && <PlasmaMaterialsModal isInch={isInch} onClose={() => setModal(null)} onSaved={() => dispatch({ type: 'PLASMA_MATERIALS_SAVED' })} />}
      {exportProblems && (
        <div style={MS.overlay} onClick={() => setExportProblems(null)}>
          <div style={{ ...MS.box, minWidth:380, maxWidth:520 }} onClick={e => e.stopPropagation()}>
            <div style={MS.title}>Toolchanger file not written</div>
            <div style={{ fontSize:12, color:tText('#aaaacc'), lineHeight:1.6, marginBottom:8 }}>One file with tool changes needs every bit to come from the Tool Library with its own tool number. Otherwise the machine could load the wrong bit.</div>
            <ul style={{ margin:'0 0 12px 18px', fontSize:12, color:tText('#ffaa77'), lineHeight:1.7 }}>{exportProblems.map(p => <li key={p}>{p}</li>)}</ul>
            <div style={{ fontSize:11, color:tText('#7777aa'), marginBottom:12 }}>Tool numbers are set in Machine, under Tool Number Assignments.</div>
            <div style={{ display:'flex', gap:8, justifyContent:'flex-end' }}>
              <button style={S.tbBtn} onClick={() => exportGcode(true)}>Export one file per bit instead</button>
              <button style={{ ...S.tbBtn, ...S.tbBtnActive }} onClick={() => setExportProblems(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
      {exported && (
        <div style={MS.overlay} onClick={() => setExported(null)}>
          <div style={{ ...MS.box, minWidth:380, maxWidth:620 }} onClick={e => e.stopPropagation()}>
            <div style={MS.title}>{exported.length} files saved</div>
            <div style={{ fontSize:12, color:tText('#8888aa'), marginBottom:8 }}>For each board, run its files in number order.</div>
            <table style={{ fontSize:12, color:tText('#ccccee'), borderCollapse:'collapse', marginBottom:12 }}><tbody>
              {exported.map(f => <tr key={f.name}><td style={{ padding:'3px 18px 3px 0' }}>{f.name}</td><td style={{ padding:'3px 0', color:tText('#99cc88') }}>{f.bit}</td></tr>)}
            </tbody></table>
            <div style={{ textAlign:'right' }}><button style={{ ...S.tbBtn, ...S.tbBtnActive }} onClick={() => setExported(null)}>Close</button></div>
          </div>
        </div>
      )}
      {modal === 'about' && <AboutModal onClose={() => setModal(null)} />}
      {modal === 'tool-library' && <ToolLibraryModal onClose={() => setModal(null)} />}
      {showArrayModal && selectedEntityIds.length > 0 && (
        <ArrayModal
          selectedEntityIds={selectedEntityIds}
          entities={entities}
          isInch={isInch}
          dispatch={dispatch}
          onClose={() => setShowArrayModal(false)}
        />
      )}
      {offsetModal && (
        <div style={MS.overlay} onClick={() => { dispatch({ type:'SET_PREVIEW_ENTITIES', payload:[] }); setOffsetModal(null); }}>
          <div style={{ ...MS.box, minWidth:320 }} onClick={e => e.stopPropagation()}>
            <div style={MS.title}>Offset Entities</div>
            <div style={MS.grid}>
              <Field label={`Distance (${isInch?'in':'mm'})`}>
                <input style={MS.input} type="number" step={isInch?0.001:0.1} min={0} value={offsetModal.distance}
                  onChange={e => setOffsetModal(m => ({ ...m, distance: e.target.value }))} />
              </Field>
              <Field label="Direction">
                <select style={MS.select} value={offsetModal.direction} onChange={e => setOffsetModal(m => ({ ...m, direction: e.target.value }))}>
                  <option value="expand">Expand (+)</option>
                  <option value="shrink">Shrink (−)</option>
                  <option value="both">Both sides</option>
                </select>
              </Field>
            </div>
            <div style={{ fontSize:10, color:tText('#555577'), marginBottom:10 }}>
              {selectedEntityIds.length} entit{selectedEntityIds.length>1?'ies':'y'} selected.
              Closed shapes grow or shrink. Open lines move over to one side.
            </div>
            <div style={MS.btnRow}>
              <button style={{ ...MS.btn, ...MS.btnSecondary }} onClick={() => { dispatch({ type:'SET_PREVIEW_ENTITIES', payload:[] }); setOffsetModal(null); }}>Cancel</button>
              <button style={{ ...MS.btn, ...MS.btnPrimary }} onClick={() => runOffset(isInch ? parseFloat(offsetModal.distance)*MM_PER_INCH : parseFloat(offsetModal.distance), offsetModal.direction)}>Apply</button>
            </div>
          </div>
        </div>
      )}
      {cadMode && state.textEdit?.open && <TextBoxPanel />}
      {modal === 'cut-preview' && <CutPreview state={state} isInch={isInch} onClose={() => setModal(null)} />}
      {modal === 'inlay-wizard' && (
        <InlayWizard
          onClose={() => setModal(null)}
          onGenerate={handleInlayGenerate}
          onSelectEntities={ids => dispatch({ type: 'SELECT_ENTITIES', payload: ids })}
          selectedEntityIds={selectedEntityIds}
          entities={entities}
          tools={state.tools || []}
          isInch={isInch}
        />
      )}

      {/* Top Toolbar */}
      <div style={S.topbar} className="topbar">
        <img src={`${process.env.PUBLIC_URL}/dmdcam-logo.png`} alt="DMDCAM" style={{ height:22, objectFit:'contain', marginRight:4, flexShrink:0 }} />
        {/* Screen: CAD (drawing) | CAM (router operations) | 3D (carving a model) | PLASMA (plasma cuts + post) */}
        {[['cad', '✏ CAD', '#4488cc', '#88ccff'], ['cam', '⚙ CAM', '#44aa44', '#99dd99'], ['3d', '◆ 3D', '#9966cc', '#ccaaff'], ['plasma', '⚡ PLASMA', '#cc8833', '#ffbb66']].map(([key, label, border, color]) => {
          const active = key === 'cad' ? cadMode : key === 'plasma' ? (!cadMode && plasmaMode) : key === '3d' ? carveMode : (!cadMode && !plasmaMode && !carveMode);
          return (
            <button key={key} title={key === 'plasma' ? 'Plasma cuts and the DMD-C3 Plasma post' : key === 'cam' ? 'Router / mill operations' : key === '3d' ? 'Carve a 3D model (STL file)' : 'Drawing tools'}
              style={{ ...S.tbBtn, ...(active ? { background:tBack('#1a2233'), border:`1px solid ${tLine(border)}`, color:tText(color), fontWeight:700 } : { color:tText('#777799') }) }}
              onClick={() => dispatch({ type: 'SET_SCREEN', payload: key })}
            >{label}</button>
          );
        })}
        {/* App-wide units: what every length is shown and typed in (not a post setting). */}
        <div style={{ display:'flex', marginLeft:4 }} title="Units for the whole app — drawing, sheet, cut settings. Each post still has its own G20/G21 output setting.">
          {[['inch', 'IN'], ['mm', 'MM']].map(([u, label], i) => (
            <button key={u}
              style={{ ...S.tbBtn, ...(isInch === (u === 'inch') ? S.tbBtnActive : { color:tText('#777799') }), borderRadius: i ? '0 4px 4px 0' : '4px 0 0 4px', marginLeft: i ? -1 : 0, padding:'4px 8px' }}
              onClick={() => { dispatch({ type: 'SET_UNITS', payload: u }); window.electron?.storeSet('appUnits', u); }}
            >{label}</button>
          ))}
        </div>
        <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 4px' }} />
        <div style={{ display:'flex', gap:4, flex:1, overflowX:'auto', overflowY:'hidden' }}>
          {/* CAD-mode-only tools */}
          {cadMode && <>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 2px' }} />
            <button title="Offset selected entities (O)" style={{ ...S.tbBtn, ...(selectedEntityIds.length === 0 ? { opacity:0.4 } : {}) }}
              onClick={() => selectedEntityIds.length > 0 && setOffsetModal({ distance: isInch ? '0.1' : '2', direction: 'expand' })}>± Offset</button>
            <button title="Array (rectangular or circular)" style={{ ...S.tbBtn, ...(selectedEntityIds.length === 0 ? { opacity:0.4 } : {}) }}
              onClick={() => selectedEntityIds.length > 0 && setShowArrayModal(true)}>⊞ Array</button>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 2px' }} />
            <button style={S.tbBtn} onClick={importDxf}>📐 Import DXF</button>
            <button style={S.tbBtn} onClick={importSvg} title="Import SVG (Ctrl+Shift+V)">🖋 Import SVG</button>
            <button style={S.tbBtn} onClick={exportDxfFile} title="Export all entities as DXF (Ctrl+Shift+D)">⬡ Export DXF</button>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 2px' }} />
            <button title="Import reference image (JPG/PNG)" style={S.tbBtn} onClick={importRefImage}>🖼 Ref Img</button>
            {refImage && <>
              <button title={traceOn ? 'Hide the auto-trace preview (draw over the image by hand)' : 'Auto-trace the image — shows the outlines in cyan to tune, then ✓ Apply Trace'}
                style={{ ...S.tbBtn, ...(traceOn ? { background:tBack('#10303a'), borderColor:tLine('#00aacc'), color:tText('#00ccff') } : {}) }}
                onClick={() => setTraceOn(t => !t)}
              >✎ Trace{traceOn ? ' ✓' : ''}</button>
              <button title="Clear reference image" style={{ ...S.tbBtn, borderColor:tLine('#5a3a3a'), color:tText('#cc8888') }} onClick={() => { dispatch({ type:'SET_REF_IMAGE', payload:null }); refImageElRef.current = null; setTracePreview(null); setTraceOn(false); }}>✕ Img</button>
              <span style={{ fontSize:10, color:tText('#556688'), display:'flex', alignItems:'center', gap:4 }}>
                <span>Opacity</span>
                <input type="range" min={5} max={80} value={Math.round((refImage.opacity??0.35)*100)} style={{ width:80, accentColor:'#5566aa' }}
                  onChange={e => dispatch({ type:'UPDATE_REF_IMAGE', payload:{ opacity: +e.target.value/100 } })} />
                <span>Width</span>
                <RefWidth mm={(refImage.mmPerPixel || 0.1) * (refImageElRef.current?.naturalWidth || 1)} isInch={isInch}
                  onChange={mm => dispatch({ type:'UPDATE_REF_IMAGE', payload:{ mmPerPixel: mm / (refImageElRef.current?.naturalWidth || 1) } })} />
              </span>
            </>}
          </>}

          {/* PLASMA-screen tools */}
          {!cadMode && plasmaMode && <>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 4px' }} />
            <button style={S.tbBtn} onClick={importDxf}>📐 Import DXF</button>
            <button style={S.tbBtn} onClick={importSvg} title="Import SVG (Ctrl+Shift+V)">🖋 Import SVG</button>
            <button style={{ ...S.tbBtn, borderColor:tLine('#5a4a2a'), color:tText('#ffbb66') }} onClick={() => setModal('nest')} title="Part list from the drawing or DXF/SVG files, with quantities (or Fill) and materials, nested onto as many sheets as it takes">▦ Nest</button>
            <button style={{ ...S.tbBtn, borderColor:tLine('#5a4a2a'), color:tText('#ffbb66') }} onClick={() => setModal('plasma-materials')} title="Kerf, cut feed and lead-in per material and thickness">⚡ Materials</button>
            <button style={{ ...S.tbBtn, borderColor:tLine('#5a4a2a'), color:tText('#ffbb66') }} onClick={() => setModal('plasma-machine')} title="Plasma post processor (DMD-C3 or CandCNC CommandCNC) and its settings">⚙ Machine</button>
            <button style={{ ...S.tbBtn, borderColor:tLine('#5a4a2a'), color:tText('#ffbb66') }} onClick={exportPlasmaGcode} title="Post all calculated plasma cuts with the post set in ⚙ Machine">💾 Plasma G-code <span style={S.unitBadge}>{unitsLabel}</span></button>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 4px' }} />
            <button style={{ ...S.tbBtn, ...(state.showToolpaths ? S.tbBtnActive : {}) }} onClick={() => dispatch({ type: 'TOGGLE_TOOLPATHS' })}>⬡ Paths</button>
            <button style={{ ...S.tbBtn, ...(state.showRapids ? S.tbBtnActive : {}) }} onClick={() => dispatch({ type: 'TOGGLE_RAPIDS' })}>↗ Rapids</button>
          </>}

          {/* 3D-tab tools; the rest is in its panel */}
          {carveMode && <>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 4px' }} />
            <button style={S.tbBtn} onClick={() => exportGcode()}>💾 G-code</button>
            <button style={S.tbBtn} onClick={() => setModal('tool-library')} title="Your bits: sizes, lengths, speeds and feeds">🔧 Tool Library</button>
            <button style={S.tbBtn} onClick={() => setModal('profiles')} title="Machine profiles &amp; post processor settings">
              Post <span style={S.unitBadge}>{postConfig?.units === 'inch' ? 'INCH' : 'MM'}</span>
            </button>
            <button style={S.tbBtn} onClick={() => setModal('profiles')}>Machine</button>
          </>}

          {/* CAM-mode-only tools */}
          {!cadMode && !plasmaMode && !carveMode && <>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 4px' }} />
            <button style={S.tbBtn} onClick={importDxf}>📐 Import DXF</button>
            <button style={S.tbBtn} onClick={importSvg} title="Import SVG (Ctrl+Shift+V)">🖋 Import SVG</button>
            <button style={S.tbBtn} onClick={exportDxfFile} title="Export all entities as DXF (Ctrl+Shift+D)">⬡ Export DXF</button>
            <button style={S.tbBtn} onClick={exportSvgFile} title="Export all entities as SVG (Ctrl+Shift+E)">⬡ Export SVG</button>
            <button style={S.tbBtn} onClick={() => exportGcode()}>💾 G-code</button>
            <button style={{ ...S.tbBtn, borderColor:tLine('#3a4a2a'), color:tText('#99cc88') }} onClick={() => setModal('inlay-wizard')}>⬡ Inlay</button>
            <button style={{ ...S.tbBtn, borderColor:tLine('#6a5530'), color:tText('#e0b878') }} onClick={() => setModal('cut-preview')} title="See the wood after each pass, check for rapids through material, and test how an inlay fits">◉ Cut Preview</button>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 4px' }} />
            <button style={{ ...S.tbBtn, ...(state.showToolpaths ? S.tbBtnActive : {}) }} onClick={() => dispatch({ type: 'TOGGLE_TOOLPATHS' })}>⬡ Paths</button>
            <button style={{ ...S.tbBtn, ...(state.showRapids ? S.tbBtnActive : {}) }} onClick={() => dispatch({ type: 'TOGGLE_RAPIDS' })}>↗ Rapids</button>
            <div style={{ width:1, background:tLine('#2a2a50'), margin:'0 4px' }} />
            <button style={S.tbBtn} onClick={() => setModal('profiles')} title="Machine profiles &amp; post processor settings">
              Post <span style={S.unitBadge}>{postConfig?.units === 'inch' ? 'INCH' : 'MM'}</span>
            </button>
            <button style={S.tbBtn} onClick={() => setModal('profiles')}>Machine</button>
          </>}

          <div style={{ flex:1 }} />
          <span style={{ fontSize:10, color:tText('#444466'), flexShrink:0 }}>
            {!cadMode && !carveMode && enabledOpsCount > 0 ? `${calculatedCount}/${enabledOpsCount} ops` : ''}
          </span>
        </div>
        {/* Outside the row above, so a narrow window can't cut them off */}
        {!cadMode && !carveMode && <button
          title="Turn the board around in 3D and watch it being cut"
          style={{ ...S.tbBtn, flexShrink:0, marginLeft:4, ...(view3d ? S.tbBtnActive : {}) }}
          onClick={() => setView3d(v => !v)}
        >◈ View</button>}
        <button title={theme === 'light' ? 'Switch to the dark look' : 'Switch to the light look'} style={{ ...S.tbBtn, flexShrink:0, marginLeft:4 }}
          onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? <>🌙<span className="wide-only"> Dark</span></> : <>☀<span className="wide-only"> Light</span></>}</button>
      </div>

      {/* Workspace Tabs */}
      <div style={{ position:'relative', flexShrink:0 }}>
        <div style={{ display:'flex', alignItems:'flex-end', background:tBack('#0a0a18'), borderBottom:`1px solid ${tLine('#2a2a50')}`, paddingLeft:8, minHeight:28 }}>
          {(workspaces || []).map(ws => {
            const isActive = ws.id === activeWorkspaceId;
            const wsOpCount = operations.filter(op => (op.workspaceId ?? 'default') === ws.id).length;
            const hasWCS = (ws.wcsX || 0) !== 0 || (ws.wcsY || 0) !== 0 || (ws.wcsZ || 0) !== 0;
            return (
              <div key={ws.id}
                title={`${ws.name} · ${wsOpCount} operation${wsOpCount !== 1 ? 's' : ''}${hasWCS ? ` · WCS offset active` : ''}`}
                onClick={() => dispatch({ type:'SET_ACTIVE_WORKSPACE', payload:ws.id })}
                style={{
                  display:'flex', alignItems:'center', gap:5,
                  padding:'4px 10px 3px', cursor:'pointer', userSelect:'none',
                  fontSize:11, fontWeight: isActive ? 600 : 400,
                  color: isActive ? tText('#ccccff') : tText('#555577'),
                  background: isActive ? tBack('#1a1a38') : tBack('#0d0d20'),
                  borderLeft:  `1px solid ${isActive ? tLine('#2a2a50') : tLine('#1a1a30')}`,
                  borderRight: `1px solid ${isActive ? tLine('#2a2a50') : tLine('#1a1a30')}`,
                  borderTop:   `2px solid ${isActive ? (ws.color || tLine('#5555cc')) : 'transparent'}`,
                  borderBottom: isActive ? `1px solid ${tLine('#1a1a38')}` : '1px solid transparent',
                  marginBottom: isActive ? -1 : 0,
                }}>
                <span style={{ width:6, height:6, borderRadius:'50%', background: ws.color || tBack('#5555cc'), flexShrink:0 }} />
                {ws.name}
                {wsOpCount > 0 && <span style={{ fontSize:9, color: isActive ? tText('#5555aa') : tText('#333355') }}>({wsOpCount})</span>}
                {hasWCS && <span title="WCS offset active" style={{ fontSize:9, color:tText('#6688ff') }}>⊕</span>}
                <span
                  title="Workspace settings (WCS offset, name)"
                  style={{ color: wcsPopover === ws.id ? tText('#8888ff') : tText('#333355'), fontSize:10, lineHeight:1, paddingLeft:1, cursor:'pointer' }}
                  onClick={e => { e.stopPropagation(); setWcsPopover(v => v === ws.id ? null : ws.id); }}>⚙</span>
                {(workspaces || []).length > 1 && (
                  <span style={{ color:tText('#333355'), fontSize:13, lineHeight:1, marginLeft:1, paddingLeft:2 }}
                    onClick={e => { e.stopPropagation(); dispatch({ type:'DELETE_WORKSPACE', payload:ws.id }); }}>×</span>
                )}
              </div>
            );
          })}
          <button
            title="Add workspace"
            style={{ marginLeft:4, padding:'3px 7px', fontSize:12, background:'none', border:'none', color:tText('#333355'), cursor:'pointer', lineHeight:1 }}
            onClick={() => dispatch({ type:'ADD_WORKSPACE', payload:{ name:`Workspace ${(workspaces||[]).length + 1}`, color:'#5555cc' } })}>
            +
          </button>
          <div style={{ flex:1 }} />
          <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:10, color:tText('#7777aa'), padding:'0 10px 4px', whiteSpace:'nowrap' }} title="Used for the names of the project file and the .nc files">
            Project name
            <input type="text" maxLength={60} value={state.projectName} placeholder={jobName || 'e.g. Star Board'}
              onChange={e => dispatch({ type:'SET_PROJECT_NAME', payload:e.target.value })}
              style={{ width:190, background:tBack('#0d0d20'), border:`1px solid ${tLine('#2a2a50')}`, color:tText('#ccccee'), borderRadius:3, padding:'2px 6px', fontSize:11 }} />
          </label>
        </div>

        {/* WCS settings popover */}
        {wcsPopover && (() => {
          const ws = (workspaces || []).find(w => w.id === wcsPopover);
          if (!ws) return null;
          const d = v => isInch ? +(v / 25.4).toFixed(5) : +v.toFixed(4);
          const m = v => isInch ? v * 25.4 : v;
          const unit = isInch ? 'in' : 'mm';
          const inpS = { width:80, background:tBack('#0d0d20'), border:`1px solid ${tLine('#2a2a50')}`, color:tText('#ccccee'), borderRadius:3, padding:'3px 6px', fontSize:11 };
          const rowS = { display:'flex', alignItems:'center', gap:8, marginBottom:5 };
          const lblS = { fontSize:10, color:tText('#8888aa'), width:50, flexShrink:0 };

          function autoCenterWCS() {
            const wsOps = operations.filter(op => (op.workspaceId ?? 'default') === ws.id);
            const ids = [...new Set(wsOps.flatMap(op => op.selectedIds || []))];
            const ents = entities.filter(e => ids.includes(e.id));
            if (!ents.length) return;
            let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
            for (const e of ents) {
              if (e.type === 'line') {
                for (const p of [e.start, e.end]) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
              } else if (e.type === 'circle') {
                minX = Math.min(minX, e.center.x - e.radius); maxX = Math.max(maxX, e.center.x + e.radius);
                minY = Math.min(minY, e.center.y - e.radius); maxY = Math.max(maxY, e.center.y + e.radius);
              } else if (e.type === 'arc') {
                minX = Math.min(minX, e.center.x - e.radius); maxX = Math.max(maxX, e.center.x + e.radius);
                minY = Math.min(minY, e.center.y - e.radius); maxY = Math.max(maxY, e.center.y + e.radius);
              } else if (e.type === 'polyline' && e.vertices?.length) {
                for (const v of e.vertices) { minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y); }
              }
            }
            if (!isFinite(minX)) return;
            dispatch({ type:'UPDATE_WORKSPACE', payload:{ id:ws.id, wcsX: +((minX + maxX) / 2).toFixed(4), wcsY: +((minY + maxY) / 2).toFixed(4) } });
          }

          return (
            <div style={{ position:'absolute', top:'100%', left:0, zIndex:500, background:tBack('#1a1a38'), border:`1px solid ${tLine('#3a3a70')}`, borderRadius:6, padding:'12px 14px', minWidth:300, boxShadow:'0 4px 20px rgba(0,0,0,0.6)' }}
              onClick={e => e.stopPropagation()}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:10 }}>
                <span style={{ fontSize:11, fontWeight:700, color:tText('#8888cc') }}>Workspace Settings</span>
                <button style={{ background:'none', border:'none', color:tText('#555577'), cursor:'pointer', fontSize:13 }} onClick={() => setWcsPopover(null)}>✕</button>
              </div>
              <div style={rowS}>
                <span style={lblS}>Name</span>
                <input style={{ ...inpS, flex:1, width:'auto' }} value={ws.name}
                  onChange={e => dispatch({ type:'UPDATE_WORKSPACE', payload:{ id:ws.id, name:e.target.value } })} />
              </div>
              <div style={{ fontSize:10, color:tText('#5555aa'), textTransform:'uppercase', letterSpacing:1, margin:'10px 0 6px', borderBottom:`1px solid ${tLine('#1a1a38')}`, paddingBottom:3 }}>
                WCS Offset — G-code origin
              </div>
              <div style={{ fontSize:10, color:tText('#555577'), marginBottom:8, lineHeight:1.5 }}>
                Subtracts this point from all coordinates on export. Set to where your machine zero will be on this piece.
              </div>
              <div style={rowS}>
                <span style={lblS}>X</span>
                <input type="number" style={inpS} step={isInch ? 0.001 : 0.01} value={d(ws.wcsX || 0)}
                  onChange={e => { const v = parseFloat(e.target.value); if (!isNaN(v)) dispatch({ type:'UPDATE_WORKSPACE', payload:{ id:ws.id, wcsX: m(v) } }); }} />
                <span style={lblS}>Y</span>
                <input type="number" style={inpS} step={isInch ? 0.001 : 0.01} value={d(ws.wcsY || 0)}
                  onChange={e => { const v = parseFloat(e.target.value); if (!isNaN(v)) dispatch({ type:'UPDATE_WORKSPACE', payload:{ id:ws.id, wcsY: m(v) } }); }} />
                <span style={{ fontSize:10, color:tText('#555577') }}>{unit}</span>
              </div>
              <div style={rowS}>
                <span style={lblS}>Z</span>
                <input type="number" style={inpS} step={isInch ? 0.001 : 0.01} value={d(ws.wcsZ || 0)}
                  onChange={e => { const v = parseFloat(e.target.value); if (!isNaN(v)) dispatch({ type:'UPDATE_WORKSPACE', payload:{ id:ws.id, wcsZ: m(v) } }); }} />
                <span style={{ fontSize:10, color:tText('#555577') }}>{unit}</span>
              </div>
              <div style={{ display:'flex', gap:6, marginTop:10 }}>
                <button style={{ flex:1, padding:'5px 0', background:tBack('#22224a'), border:`1px solid ${tLine('#3a3a60')}`, color:tText('#9999cc'), borderRadius:3, fontSize:11, cursor:'pointer' }}
                  onClick={autoCenterWCS}>Auto-center on geometry</button>
                <button style={{ padding:'5px 10px', background:tBack('#2a1a1a'), border:`1px solid ${tLine('#5a2a2a')}`, color:tText('#cc6666'), borderRadius:3, fontSize:11, cursor:'pointer' }}
                  onClick={() => dispatch({ type:'UPDATE_WORKSPACE', payload:{ id:ws.id, wcsX:0, wcsY:0, wcsZ:0 } })}>Clear</button>
              </div>
            </div>
          );
        })()}
      </div>

      <div style={S.main}>
        {!carveMode && <div style={S.leftPanel}>
          <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <LayersPanel />
          </div>
          {cadMode && <CADToolsPanel />}
        </div>}
        <div style={S.canvas}>{carveMode ? <ThreeCanvas key="carve" /> : view3d && !cadMode ? <ThreeCanvas key="view" /> : <CAMCanvas tracePreview={tracePreview} />}
          <WorkBox />
          {cadMode && traceOn && refImage && <div data-trace-bar="1" style={{ position:'absolute', left:8, top:8, zIndex:6, display:'flex', flexWrap:'wrap', gap:8, alignItems:'center', maxWidth:'calc(100% - 160px)', padding:'6px 10px', background:tBack('rgba(14,20,40,0.94)'), border:`1px solid ${tLine('#00809a')}`, borderRadius:5, fontSize:11 }}>
                <span style={{ color:tText('#00ccff') }}>Threshold</span>
                <input type="range" min={5} max={95} value={Math.round((tracePreview?.threshold ?? 0.5) * 100)} style={{ width:90, accentColor:'#00aacc' }}
                  onChange={e => setTraceThreshold(+e.target.value)}
                  title="How dark counts as part of the shape. Lower = thinner shapes, higher = fatter" />
                <button style={{ ...S.tbBtn, padding:'2px 6px', ...(traceThreshold == null ? { borderColor:tLine('#00aacc'), color:tText('#00ccff') } : {}) }} title="Let the app find the best split between dark and light" onClick={() => setTraceThreshold(null)}>Auto</button>
                <span style={{ color:tText('#00ccff') }}>Smooth</span>
                <input type="range" min={0} max={100} value={traceSmooth} style={{ width:80, accentColor:'#00aacc' }}
                  onChange={e => setTraceSmooth(+e.target.value)}
                  title="Left follows every wiggle. Right irons out rough edges and uses fewer, longer arcs" />
                <span style={{ color:tText('#00ccff') }}>Ignore specks</span>
                <input type="range" min={2} max={300} value={traceSpeck} style={{ width:70, accentColor:'#00aacc' }}
                  onChange={e => setTraceSpeck(+e.target.value)}
                  title={`Leaves out anything smaller than ${traceSpeck} pixels`} />
                <span style={{ color: tracePreview?.error ? tText('#ff8866') : tText('#00ccff') }}>{tracePreview?.error ? `Could not trace: ${tracePreview.error}` : tracePreview ? `${tracePreview.outlines.length} outlines` : ''}</span>
                <button style={{ ...S.tbBtn, background:tBack('#1c4a2c'), borderColor:tLine('#4a9a5a'), color:tText('#aaffbb') }} title="Add these outlines to the drawing" onClick={runAutoTrace}>✓ Apply Trace</button>
          </div>}
        </div>
        <div title="Drag to make the panel wider. Double-click to put it back" data-panel-edge="1" style={{ width:5, flexShrink:0, cursor:'ew-resize', background:tBack('#2a2a50') }}
          onMouseDown={startPanelDrag} onDoubleClick={() => setPanelWidth(PANEL_WIDTH)} />
        <div style={{ ...S.rightPanel, width: panelWidth }}>
          {carveMode ? <CarvePanel onExport={() => exportGcode()} /> : <>
          <div style={S.tabBar}>
            {cadMode && <div style={S.tab(activePanelTab === 'props')} onClick={() => dispatch({ type: 'SET_PANEL_TAB', payload: 'props' })}>Props</div>}
            {/* PLASMA: no router tools; Stock becomes the sheet. */}
            {(onPlasma ? [['stock','Sheet'],['operations','Ops'],['gcode','G-code']] : [['stock','Stock'],['tools','Tools'],['operations','Ops'],['gcode','G-code']]).map(([tab, label]) => (
              <div key={tab} style={S.tab(activePanelTab === tab)} onClick={() => dispatch({ type: 'SET_PANEL_TAB', payload: tab })}>{label}</div>
            ))}
          </div>
          {selectedEntityIds.length > 0 && activePanelTab === 'operations' && (
            <div style={S.selInfo}>{selectedEntityIds.length} selected · click or drag a box to add{cadMode ? '' : ' · Shift+click = one piece'}
              <button title="Clear the selection (Esc)" style={{ marginLeft:8, background:'none', border:`1px solid ${tLine('#3a3a60')}`, borderRadius:3, color:tText('#9999cc'), fontSize:10, padding:'1px 7px', cursor:'pointer' }}
                onClick={() => dispatch({ type: 'SELECT_ENTITIES', payload: [] })}>Clear</button></div>
          )}
          <div style={{ flex:1, overflow:'hidden', display:'flex', flexDirection:'column' }}>
            {activePanelTab === 'props'      && <CADPropertiesPanel />}
            {activePanelTab === 'operations' && <OperationsPanel />}
            {activePanelTab === 'tools'      && !onPlasma && <ToolLibraryPanel />}
            {activePanelTab === 'tools'      && onPlasma && <OperationsPanel />}
            {activePanelTab === 'stock'      && <StockPanel />}
            {activePanelTab === 'gcode'      && <GcodePanel onPlasmaExport={exportPlasmaGcode} onGenerate={previewGcode} onExport={() => exportGcode()} />}
          </div>
          </>}
        </div>
      </div>

      <div style={S.statusBar}>
        <span>{statusMessage || 'Ready'}</span>
        <div style={{ flex:1 }} />
        <span>
          {entities.length > 0 && `${entities.length} entities · `}
          {operations.length > 0 && `${operations.length} operations · `}
          {unitsLabel} · Zoom: {(state.viewport.zoom * 100).toFixed(0)}%
        </span>
      </div>
    </div>
  );
}
