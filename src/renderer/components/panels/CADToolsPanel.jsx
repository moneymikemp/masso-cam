import React, { useState } from 'react';
import { useApp, appUnits } from '../../store/AppContext';
import { outlinesOf, isInside, ccw, shapeOf, growOutline } from '../../cad/outlines';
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
      { key: 'measure', label: '⊢→', title: 'Measure — click two points for distance, third for angle' },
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

  // Offset state — distance stored in mm, displayed in current unit
  const [offsetDistMM, setOffsetDistMM] = useState(5);
  const [offsetInward, setOffsetInward]  = useState(false);

  const offsetDisp = isInch ? +(offsetDistMM / MM).toFixed(4) : +offsetDistMM.toFixed(3);

  const setTool = (key) => dispatch({ type: 'SET_ACTIVE_TOOL', payload: key });

  const selEnts = selectedEntityIds.map(id => entities.find(e => e.id === id)).filter(Boolean); // in the order picked
  const canBoolean = selEnts.length >= 2;
  const canOffset  = selEnts.length >= 1;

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

  // Offset each outline on its own, originals kept. Holes are skipped.
  function doOffset(merge) {
    const { list, open } = outlinesOf(selEnts), outer = list.filter(o => !isInside(o, list));
    if (!outer.length) { say(`Offset needs a closed shape.${openNote(open)}`); return; }
    const d = offsetInward ? -offsetDistMM : offsetDistMM, grown = outer.flatMap(o => growOutline(o, d, true));
    if (!grown.length) { say('That distance is too big: nothing is left of the shape.'); return; }
    const made = merge && grown.length > 1 ? unionPolygons(outlinesOf(grown).list.map(o => ccw(o.pts))).map(pts => shapeOf(pts, grown[0].layer)) : grown;
    dispatch({ type: 'ADD_ENTITIES', payload: made });
    if (open) say(`Offset done.${openNote(open)}`);
  }

  // ── render ─────────────────────────────────────────────────────────────────

  const dirBtnStyle = {
    ...btn(false),
    fontSize: 11, width: 'auto', padding: '0 7px',
    background: tBack('#111128'), color: offsetInward ? tText('#88aaff') : tText('#88ffcc'),
    border: `1px solid ${offsetInward ? tLine('#3344aa') : tLine('#226644')}`,
  };

  return (
    <div style={{ borderTop: `1px solid ${tLine('#2a2a50')}`, background: tBack('#13132a'), flexShrink: 0, padding: '6px 8px 8px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 10, color: tText('#444466'), textTransform: 'uppercase', letterSpacing: 1 }}>CAD Tools</div>

      {TOOL_GROUPS.map((group, gi) => (
        <div key={gi}>
          {group.label && (
            <div style={{ fontSize: 9, color: tText('#333355'), marginBottom: 3 }}>{group.label}</div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
            {group.tools.map(({ key, label, title }) => (
              <button key={key} title={title} style={btn(activeTool === key)} onClick={() => setTool(key)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      ))}

      <div>
        <div style={{ fontSize: 9, color: tText('#333355'), marginBottom: 3 }}>Boolean</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
          <button title="Weld — union of selected shapes (need ≥2 selected)" style={actionBtn(!canBoolean)} disabled={!canBoolean} onClick={() => doBoolean('union')}>∪</button>
          <button title="Subtract — first selected minus the rest (need ≥2 selected)" style={actionBtn(!canBoolean)} disabled={!canBoolean} onClick={() => doBoolean('subtract')}>∖</button>
          <button title="Intersect — common area of selected shapes (need ≥2 selected)" style={actionBtn(!canBoolean)} disabled={!canBoolean} onClick={() => doBoolean('intersect')}>∩</button>
        </div>
      </div>

      <div>
        <div style={{ fontSize: 9, color: tText('#333355'), marginBottom: 4 }}>Offset</div>
        {/* Distance + direction row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
          <input
            type="number" min={0} step={isInch ? 0.001 : 0.1}
            value={offsetDisp}
            onChange={e => {
              const v = parseFloat(e.target.value);
              if (!isNaN(v) && v >= 0) setOffsetDistMM(isInch ? v * MM : v);
            }}
            style={numInp}
          />
          <span style={{ fontSize: 10, color: tText('#555577') }}>{unit}</span>
          <button
            title={offsetInward ? 'Offset direction: Inward — click to switch to Outward' : 'Offset direction: Outward — click to switch to Inward'}
            style={dirBtnStyle}
            onClick={() => setOffsetInward(v => !v)}>
            {offsetInward ? '◀ In' : 'Out ▶'}
          </button>
        </div>
        {/* Action buttons row */}
        <div style={{ display: 'flex', gap: 3 }}>
          <button
            title="Offset Each — offset every selected entity individually, keep originals (need ≥1 selected)"
            style={{ ...actionBtn(!canOffset), fontSize: 11, width: 'auto', padding: '0 7px' }}
            disabled={!canOffset}
            onClick={() => doOffset(false)}>
            Each
          </button>
          <button
            title="Offset & Union — offset all selected entities, then merge overlapping results into one perimeter (need ≥1 selected)"
            style={{ ...actionBtn(!canOffset), fontSize: 11, width: 'auto', padding: '0 7px', flexShrink: 0 }}
            disabled={!canOffset}
            onClick={() => doOffset(true)}>
            Union
          </button>
        </div>
      </div>

      <button title="Grid snap — snaps to 10 mm grid" style={snapBtn(gridSnap)} onClick={() => dispatch({ type: 'TOGGLE_GRID_SNAP' })}>
        ⊞ <span style={{ fontSize: 10 }}>Grid Snap</span>
      </button>
    </div>
  );
}
