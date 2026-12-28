import React, { useEffect, useRef, useState } from 'react';
import { useApp, appUnits } from '../../store/AppContext';
import { outlinesOf, shapeOf, offsetShapes } from '../../cad/outlines';
import { join, explode } from '../../cad/edit';
import { textIdOf } from '../../cam/textBox';
import { unionPolygons, differencePolygons, intersectPolygons } from '../../cam/offset';
import { tBack, tLine, tText } from '../../theme';

const TOOL_GROUPS = [
  {
    tools: [
      { key: 'select',   label: '▲',  title: 'Select / Move / Rotate  [S]' },
    ],
  },
  {
    label: 'Draw',
    tools: [
      { key: 'line',     label: '╱',   title: 'Line — click start, click end  [L]' },
      { key: 'circle',   label: '○',   title: 'Circle — click center, click radius  [C]' },
      { key: 'arc',      label: '⌒',  title: 'Arc — start, midpoint, end  [A]' },
      { key: 'ellipse',  label: '⬭',  title: 'Ellipse — click center, major-axis end, minor-axis end' },
      { key: 'rect',     label: '□',   title: 'Rectangle — click corner, click opposite  [R]' },
      { key: 'polyline', label: '⌒╱', title: 'Polyline — A=arc · L=line · C=close · Enter=finish  [P]' },
      { key: 'bezier',   label: '∿',  title: 'Bezier — 4 clicks: start · ctrl 1 · ctrl 2 · end' },
      { key: 'polygon',  label: '⬡',  title: 'Polygon — click center, set sides, click radius' },
      { key: 'mirror',   label: '⇔',  title: 'Mirror — select entities, click two axis points  [M]' },
      { key: 'text',     label: 'T',   title: 'Text — drag a box, then type. Double-click text to change it later' },
    ],
  },
  {
    label: 'Edit',
    tools: [
      { key: 'trim',    label: '✂',  title: 'Trim — click the part to take away, between whatever crosses it  [T]' },
      { key: 'extend',  label: '→|', title: 'Extend — click near an open end to carry it on to the next thing it meets  [E]' },
      { key: 'fillet',  label: '╭',  title: 'Fillet — click the two sides of a corner to round it. Works on lines, arcs and joined shapes  [F]' },
      { key: 'chamfer', label: '⌐',  title: 'Chamfer — click the two sides of a corner to cut it off at an angle  [H]' },
    ],
  },
  {
    label: 'Measure',
    tools: [
      { key: 'dim',     label: '|↔|', title: 'Dimension that stays — click two points, or a line, circle or arc, then where it goes. It follows the shape. Never cut  [D]' },
      { key: 'measure', label: '⊢→', title: 'Measure — a quick look: click two points for distance, third for angle' },
    ],
  },
];

const btn = (active) => ({
  background: active ? tBack('#1a3a1a') : tBack('#111128'),
  border: `1px solid ${active ? tLine('#44aa44') : tLine('#2a2a50')}`,
  color: active ? tText('#88ff88') : tText('#aaaacc'),
  borderRadius: 3,
  cursor: 'pointer',
  fontSize: 14,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 32,
  height: 28,
  padding: 0,
  flexShrink: 0,
  userSelect: 'none',
});

const actionBtn = (disabled) => ({
  ...btn(false),
  opacity: disabled ? 0.35 : 1,
  cursor: disabled ? 'default' : 'pointer',
  fontSize: 13,
});

const snapBtn = (active) => ({
  ...btn(false),
  background: active ? tBack('#1a2a3a') : tBack('#111128'),
  border: `1px solid ${active ? tLine('#4488aa') : tLine('#2a2a50')}`,
  color: active ? tText('#88ccff') : tText('#aaaacc'),
  fontSize: 12,
  width: 'auto',
  padding: '0 8px',
  gap: 4,
});

const MM = 25.4;
const HEAD = { fontSize: 10, color: tText('#7777aa'), marginBottom: 3 };

const numInp = {
  width: 56, background: tBack('#0d0d20'), border: `1px solid ${tLine('#2a2a50')}`,
  color: tText('#ccccee'), borderRadius: 3, padding: '2px 5px',
  fontSize: 11, fontFamily: 'monospace',
};

export default function CADToolsPanel() {
  const { state, dispatch } = useApp();
  const { activeTool, gridSnap, entities, selectedEntityIds } = state;
  const isInch = appUnits(state) === 'inch';
  const unit = isInch ? 'in' : 'mm';

  // Offset: the distance is kept in mm; what is typed stays as typed.
  const kept = (() => { try { return JSON.parse(localStorage.getItem('dmdcam.offset') || '{}'); } catch { return {}; } })();
  const [off, setOff] = useState({ mm: kept.mm > 0 ? kept.mm : isInch ? 6.35 : 5, side: 'out', round: !!kept.round, merge: false });
  const [typed, setTyped] = useState(null), [showing, setShowing] = useState(false);
  const offBox = useRef(null), offInput = useRef(null);
  const offText = typed ?? String(isInch ? +(off.mm / MM).toFixed(4) : +off.mm.toFixed(3));
  const change = c => setOff(o => { const n = { ...o, ...c }; try { localStorage.setItem('dmdcam.offset', JSON.stringify(n)); } catch { /* only a convenience */ } return n; });

  const setTool = (key) => dispatch({ type: 'SET_ACTIVE_TOOL', payload: key });

  const selEnts = selectedEntityIds.map(id => entities.find(e => e.id === id)).filter(Boolean); // in the order picked
  const canBoolean = selEnts.length >= 2;

  // ── helpers ────────────────────────────────────────────────────────────────

  const say = text => dispatch({ type: 'SET_STATUS', payload: text });
  const openNote = n => (n ? ` ${n} line${n > 1 ? 's that don\'t' : ' that doesn\'t'} make a closed shape ${n > 1 ? 'were' : 'was'} left alone.` : '');

  function doBoolean(op) {
    const { list, open } = outlinesOf(selEnts);
    if (list.length < 2) { say(`This needs two closed shapes, and there ${list.length ? 'is one' : 'are none'} in what you picked.${openNote(open)}`); return; }
    const polys = list.map(o => o.pts);
    const results = op === 'union' ? unionPolygons(polys) : op === 'subtract' ? differencePolygons(polys[0], polys.slice(1)) : intersectPolygons(polys);
    if (!results?.length) { say(op === 'intersect' ? 'Those shapes don\'t overlap.' : 'Nothing would be left.'); return; }
    dispatch({ type: 'EDIT_ENTITIES', payload: { remove: selEnts.map(e => e.id), add: results.map(pts => shapeOf(pts, list[0].layer)) } });
  }

  const offsetNow = () => {
    if (!selEnts.length || !(off.mm > 0)) return [];
    return (off.side === 'both' ? [off.mm, -off.mm] : [off.side === 'in' ? -off.mm : off.mm]).flatMap(d => offsetShapes(selEnts, d, off));
  };
  function doOffset() {
    if (!selEnts.length) { say('Pick a shape first, then offset it.'); return; }
    if (!(off.mm > 0)) { say('Type how far to offset it.'); offInput.current?.focus(); return; }
    const made = offsetNow();
    if (!made.length) { say('That distance is too big: nothing is left of the shape.'); return; }
    dispatch({ type: 'ADD_ENTITIES', payload: made });
    say(`Offset ${isInch ? +(off.mm / MM).toFixed(4) : +off.mm.toFixed(3)}${isInch ? '"' : ' mm'}: ${made.length} new shape${made.length > 1 ? 's' : ''}. The original is still picked.`);
  }
  // While the pointer or cursor is in the Offset box, the drawing shows what it would make.
  const preview = showing && selEnts.length > 0;
  useEffect(() => {
    if (!preview) return;
    dispatch({ type: 'SET_PREVIEW_ENTITIES', payload: offsetNow() });
    return () => dispatch({ type: 'SET_PREVIEW_ENTITIES', payload: [] });
  }, [preview, off, entities, selectedEntityIds]); // eslint-disable-line
  useEffect(() => {
    const go = () => { offBox.current?.scrollIntoView({ block: 'nearest' }); offInput.current?.focus(); offInput.current?.select(); };
    window.addEventListener('dmdcam-offset', go);
    return () => window.removeEventListener('dmdcam-offset', go);
  }, []);

  function doJoin() {
    const { remove, add, from } = join(selEnts.filter(e => !textIdOf(e)));
    if (!add.length) { say(selEnts.length ? 'Nothing to join: no open ends meet in what you picked.' : 'Pick the lines and arcs to join first.'); return; }
    dispatch({ type: 'EDIT_ENTITIES', payload: { remove, add, from } });
    const shut = add.filter(e => e.closed).length;
    say(`Joined ${remove.length} pieces into ${add.length}${shut === add.length ? ' closed' : ''} shape${add.length > 1 ? 's' : ''}${shut < add.length ? ` (${add.length - shut} still open)` : ''}.`);
  }
  function doExplode() {
    const { remove, add, from } = explode(selEnts.filter(e => !textIdOf(e)));
    if (!add.length) { say(selEnts.length ? 'Nothing to take apart: pick a joined shape.' : 'Pick a joined shape first.'); return; }
    if (add.length > 2000 && !window.confirm(`That makes ${add.length} separate pieces. Go ahead?`)) return;
    dispatch({ type: 'EDIT_ENTITIES', payload: { remove, add, from } });
    say(`Taken apart into ${add.length} lines and arcs.`);
  }
  const keys = useRef(null);
  keys.current = { j: doJoin, x: doExplode };
  useEffect(() => {
    const onKey = e => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || e.ctrlKey || e.altKey || e.metaKey || state.textEdit || activeTool === 'polyline') return;
      const f = keys.current[e.key.toLowerCase()];
      if (f) { e.preventDefault(); f(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.textEdit, activeTool]);

  // ── render ─────────────────────────────────────────────────────────────────

  const word = (on, dim) => ({ ...btn(on), fontSize: 11, width: 'auto', padding: '0 8px', flex: '1 1 auto', opacity: dim ? 0.45 : 1 });
  const check = { display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: tText('#aaaacc'), cursor: 'pointer', marginTop: 3 };

  return (
    <div style={{ borderTop: `1px solid ${tLine('#2a2a50')}`, background: tBack('#13132a'), flexShrink: 1, minHeight: 0, maxHeight: '78%', overflowY: 'auto', padding: '6px 8px 8px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 10, color: tText('#444466'), textTransform: 'uppercase', letterSpacing: 1 }}>CAD Tools</div>

      {TOOL_GROUPS.map((group, gi) => (
        <div key={gi}>
          {group.label && (
            <div style={HEAD}>{group.label}</div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
            {group.tools.map(({ key, label, title }) => (
              <button key={key} title={title} style={btn(activeTool === key)} onClick={() => setTool(key)}>
                {label}
              </button>
            ))}
            {group.label === 'Measure' && <button title="Show or hide the dimensions on the drawing" style={{ ...snapBtn(state.showDims), fontSize: 11 }} onClick={() => dispatch({ type: 'TOGGLE_DIMS' })}>Show</button>}
          </div>
        </div>
      ))}

      <div>
        <div style={HEAD}>Boolean</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
          <button title="Weld — union of selected shapes (need ≥2 selected)" style={actionBtn(!canBoolean)} disabled={!canBoolean} onClick={() => doBoolean('union')}>∪</button>
          <button title="Subtract — first selected minus the rest (need ≥2 selected)" style={actionBtn(!canBoolean)} disabled={!canBoolean} onClick={() => doBoolean('subtract')}>∖</button>
          <button title="Intersect — common area of selected shapes (need ≥2 selected)" style={actionBtn(!canBoolean)} disabled={!canBoolean} onClick={() => doBoolean('intersect')}>∩</button>
        </div>
      </div>

      <div>
        <div style={HEAD}>Join</div>
        <div style={{ display: 'flex', gap: 3 }}>
          <button title="Join — lines and arcs whose ends meet become one shape  [J]" style={word(false, !selEnts.length)} onClick={doJoin}>Join</button>
          <button title="Explode — take a joined shape apart into its lines and arcs  [X]" style={word(false, !selEnts.length)} onClick={doExplode}>Explode</button>
        </div>
      </div>

      <div ref={offBox} onMouseEnter={() => setShowing(true)} onMouseLeave={() => document.activeElement !== offInput.current && setShowing(false)}>
        <div style={HEAD}>Offset</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 4 }}>
          <input ref={offInput} type="text" inputMode="decimal" value={offText} aria-label="Offset distance" title="How far. Enter does it"
            onFocus={e => { setShowing(true); e.target.select(); }}
            onBlur={() => { setTyped(null); setShowing(!!offBox.current?.matches(':hover')); }}
            onChange={e => { setTyped(e.target.value); const v = parseFloat(e.target.value); change({ mm: v > 0 ? (isInch ? v * MM : v) : 0 }); }}
            onKeyDown={e => { if (e.key === 'Enter') { doOffset(); e.target.blur(); } if (e.key === 'Escape') e.target.blur(); }}
            style={{ ...numInp, flex: 1, width: 0, minWidth: 0, fontSize: 14, padding: '5px 8px' }} />
          <span style={{ fontSize: 12, color: tText('#8888aa'), width: 20 }}>{unit}</span>
        </div>
        <div style={{ display: 'flex', gap: 3, marginBottom: 4 }}>
          {[['out', 'Out', 'Bigger. An open line moves to one side'], ['in', 'In', 'Smaller. An open line moves to the other side'], ['both', 'Both', 'One each way']].map(([k, t, tip]) =>
            <button key={k} title={tip} style={word(off.side === k)} onMouseDown={e => e.preventDefault()} onClick={() => change({ side: k })}>{t}</button>)}
        </div>
        <label style={check}><input type="checkbox" checked={off.round} onChange={e => change({ round: e.target.checked })} />Round corners</label>
        <label style={check} title="Only the outside of everything picked, as one shape. Good for a border around letters"><input type="checkbox" checked={off.merge} onChange={e => change({ merge: e.target.checked })} />One outline around all</label>
        <button style={{ ...word(false, !selEnts.length), width: '100%', marginTop: 5, height: 30, fontSize: 12, fontWeight: 600 }} onMouseDown={e => e.preventDefault()} onClick={doOffset}>{selEnts.length ? 'Offset' : 'Pick a shape first'}</button>
      </div>

      <div>
        <div style={HEAD}>Snap to</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
          {[['end', 'End', 'Ends and corners'], ['mid', 'Middle', 'Middle of a line or arc'], ['center', 'Center', 'Center of a circle or arc'], ['cross', 'Cross', 'Where two shapes cross'], ['tan', 'Tangent', 'Second point of a line: where it just touches a circle or arc']].map(([k, t, tip]) =>
            <button key={k} title={tip} style={{ ...snapBtn(state.snaps[k]), fontSize: 11, padding: '0 6px', height: 24 }} onClick={() => dispatch({ type: 'TOGGLE_SNAP', payload: k })}>{t}</button>)}
          <button title={isInch ? 'The grid lines, 1/4" apart' : 'The grid lines, 10 mm apart'} style={{ ...snapBtn(gridSnap), fontSize: 11, padding: '0 6px', height: 24 }} onClick={() => dispatch({ type: 'TOGGLE_GRID_SNAP' })}>Grid</button>
        </div>
      </div>
    </div>
  );
}
