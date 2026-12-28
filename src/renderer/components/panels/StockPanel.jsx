import React, { useMemo } from 'react';
import { modelSize } from '../../cam/relief';
import { useApp, appUnits } from '../../store/AppContext';
import { getBounds } from '../../dxf/parser';
import { tBack, tLine, tText } from '../../theme';
import { safeName } from '../../gcode/exportPlan';

const MM_PER_INCH = 25.4;

const S = {
  panel: { height: '100%', display: 'flex', flexDirection: 'column', background: tBack('#13132a'), color: tText('#ccc'), overflow: 'hidden' },
  header: { padding: '8px 10px', borderBottom: `1px solid ${tLine('#2a2a50')}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 },
  headerTitle: { fontSize: 12, fontWeight: 600, color: tText('#8888bb'), textTransform: 'uppercase', letterSpacing: 1 },
  body: { flex: 1, overflow: 'auto', padding: '6px 8px' },
  section: { color: tText('#5555aa'), fontSize: 9, textTransform: 'uppercase', letterSpacing: 1, marginTop: 8, marginBottom: 3, borderBottom: `1px solid ${tLine('#1a1a38')}`, paddingBottom: 2 },
  row: { display: 'flex', alignItems: 'center', marginBottom: 5, gap: 4 },
  label: { color: tText('#8888aa'), width: 120, flexShrink: 0, fontSize: 10 },
  input: { flex: 1, background: tBack('#0d0d20'), border: `1px solid ${tLine('#2a2a50')}`, color: tText('#ccccee'), borderRadius: 3, padding: '2px 5px', fontSize: 11, minWidth: 0 },
  unit: { color: tText('#555577'), fontSize: 10, flexShrink: 0 },
  datumGrid: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 3, marginTop: 4 },
  datumBtn: (active) => ({
    background: active ? tBack('#3a3a8a') : tBack('#1a1a38'),
    border: `1px solid ${active ? tLine('#6666cc') : tLine('#2a2a50')}`,
    color: active ? tText('#ccccff') : tText('#555577'),
    borderRadius: 3,
    padding: '5px 0',
    cursor: 'pointer',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 1,
  }),
  infoBox: { background: tBack('#0d0d20'), border: `1px solid ${tLine('#1a1a38')}`, borderRadius: 3, padding: '6px 8px', marginTop: 8, fontSize: 10, color: tText('#555577'), lineHeight: 1.7 },
  infoVal: { color: tText('#8888aa') },
  presetBtn: {
    flex: 1, background: tBack('#1a1a38'), border: `1px solid ${tLine('#2a2a50')}`,
    color: tText('#8888cc'), borderRadius: 3, padding: '4px 0',
    cursor: 'pointer', fontSize: 10, textAlign: 'center',
  },
  actionBtn: (enabled) => ({
    flex: 1, background: enabled ? tBack('#1a1a3a') : tBack('#111120'), border: `1px solid ${enabled ? tLine('#2a2a60') : tLine('#1a1a38')}`,
    color: enabled ? tText('#8888cc') : tText('#333355'), borderRadius: 3, padding: '5px 0',
    cursor: enabled ? 'pointer' : 'default', fontSize: 10, textAlign: 'center',
  }),
};

// datum[0] = Y axis: 'b'=front/min-Y  'm'=center  't'=back/max-Y
// datum[1] = X axis: 'l'=left/min-X   'c'=center  'r'=right/max-X
const DATUM_GRID = [
  ['tl', 'tc', 'tr'],
  ['ml', 'mc', 'mr'],
  ['bl', 'bc', 'br'],
];
const DATUM_ICONS = {
  tl: '↖', tc: '↑', tr: '↗',
  ml: '←', mc: '⊙', mr: '→',
  bl: '↙', bc: '↓', br: '↘',
};
const DATUM_LABELS = {
  tl: 'Back-Left',  tc: 'Back-Center',  tr: 'Back-Right',
  ml: 'Mid-Left',   mc: 'Center',       mr: 'Mid-Right',
  bl: 'Front-Left', bc: 'Front-Center', br: 'Front-Right',
};

function getXOffset(datum) {
  return datum[1] === 'l' ? 0 : datum[1] === 'c' ? 0.5 : 1;
}
function getYOffset(datum) {
  return datum[0] === 'b' ? 0 : datum[0] === 'm' ? 0.5 : 1;
}

function applyShift(entities, dx, dy) {
  return entities.map(e => {
    switch (e.type) {
      case 'line':
        return { ...e, start: { x: e.start.x + dx, y: e.start.y + dy }, end: { x: e.end.x + dx, y: e.end.y + dy } };
      case 'circle':
      case 'ellipse':
        return { ...e, center: { x: e.center.x + dx, y: e.center.y + dy } };
      case 'arc':
        return { ...e, center: { x: e.center.x + dx, y: e.center.y + dy } };
      case 'polyline':
        return { ...e, vertices: e.vertices.map(v => ({ ...v, x: v.x + dx, y: v.y + dy })),
          ...(e.textBox && { textBox: { ...e.textBox, cx: e.textBox.cx + dx, cy: e.textBox.cy + dy } }) };
      default:
        return e;
    }
  });
}

function NumInput({ value, onChange, min, step = 0.1 }) {
  const [text, setText] = React.useState(value == null ? '' : String(value));
  const prevValue = React.useRef(value);

  if (prevValue.current !== value) {
    prevValue.current = value;
    setText(value == null ? '' : String(value));
  }

  return (
    <input
      type="number"
      style={S.input}
      value={text}
      min={min}
      step={step}
      onChange={e => {
        setText(e.target.value);
        const n = parseFloat(e.target.value);
        if (!isNaN(n)) onChange(n);
      }}
      onBlur={() => {
        if (isNaN(parseFloat(text))) setText(value == null ? '' : String(value));
      }}
    />
  );
}

/** embedded: the board part of the 3D tab, which has its own frame and model settings. */
export default function StockPanel({ embedded = false }) {
  const { state, dispatch } = useApp();
  const { stockConfig, entities, layers, operations, stlModel, workspaces, activeWorkspaceId } = state;
  const workspace = workspaces.find(w => w.id === activeWorkspaceId);
  // A plug is cut from its own piece of wood, with the design in the middle of it.
  const plugOps = operations.filter(o => o.type === 'taperedplug' && (o.workspaceId ?? 'default') === activeWorkspaceId && o.selectedIds?.length);
  const isPlug = plugOps.length > 0 && workspaces.length > 1;
  const isInch = appUnits(state) === 'inch';
  // PLASMA screen: the stock is the sheet, X0 Y0 is always its lower-left
  // corner, and the torch finds Z itself — so no Z, datum or WCS settings.
  const plasma = !!state.plasmaMode && !state.cadMode;
  const originDatum = plasma ? 'bl' : stockConfig.datum;

  // Compute bounds from DXF entities (for moveToOrigin and DXF-based fitStockToPart).
  const bounds = useMemo(() => {
    // Mirroring turns a design around its own centre, so it covers the same area.
    const plugNames = operations.filter(o => o.type === 'taperedplug').map(o => o.name); // layers holding plug cut-out outlines
    const mine = isPlug
      ? entities.filter(e => plugOps.some(o => o.selectedIds.includes(e.id) || e.layer === o.name))
      : entities.filter(e => !plugNames.includes(e.layer));
    return mine.length > 0 ? getBounds(mine) : null;
  }, [entities, operations, activeWorkspaceId]); // eslint-disable-line
  const hasDXF = bounds != null && !embedded;
  // "Fit Stock to Part" also works when an STL is loaded (uses stored footprint dimensions).
  const stlSize = stlModel ? modelSize(stlModel) : null;
  const hasGeometry = hasDXF || stlSize != null;

  const set = (key, val) => dispatch({ type: 'SET_STOCK_CONFIG', payload: { [key]: val } });

  // Width or length typed in. A plug's board stays centred on the design.
  function setSize(size) {
    const width = size.width ?? stockConfig.width, length = size.length ?? stockConfig.length;
    const payload = { width, length };
    if (isPlug && bounds) {
      payload.stockOriginX = (bounds.minX + bounds.maxX) / 2 + (datumXFrac(stockConfig.datum) - 0.5) * width;
      payload.stockOriginY = (bounds.minY + bounds.maxY) / 2 + (datumYFrac(stockConfig.datum) - 0.5) * length;
    }
    dispatch({ type: 'SET_STOCK_CONFIG', payload });
  }

  function datumXFrac(d) { return d[1] === 'l' ? 0 : d[1] === 'c' ? 0.5 : 1; }
  function datumYFrac(d) { return d[0] === 'b' ? 0 : d[0] === 'm' ? 0.5 : 1; }

  function fitStockToPart() {
    if (!hasGeometry) return;
    if (embedded) { // the model sits in the middle of the board, wherever that is
      const thickness = stlSize.h + (stlModel.drop || 0); // the whole model, top to bottom
      applyStockOffset(isInch ? (stockConfig.stockOffset ?? 0) / 25.4 : stockConfig.stockOffset ?? 0, { thickness, ...(zeroAtBottom ? { topZ: thickness } : {}) });
      return;
    }

    let gMinX, gMinY, gMaxX, gMaxY;

    if (hasDXF) {
      // DXF entities: fit stock tightly around their world-space bounds.
      ({ minX: gMinX, minY: gMinY, maxX: gMaxX, maxY: gMaxY } = bounds);
    } else {
      // STL only: the model is centred on the current stock centre.
      // Use the stored Fusion XY footprint, centred on the current stock centre.
      const xFrac = datumXFrac(stockConfig.datum);
      const yFrac = datumYFrac(stockConfig.datum);
      const ox = stockConfig.stockOriginX ?? 0;
      const oy = stockConfig.stockOriginY ?? 0;
      const w  = stockConfig.width  ?? 0;
      const l  = stockConfig.length ?? 0;
      const stockCX = ox - xFrac * w + w / 2;
      const stockCY = oy - yFrac * l + l / 2;
      const halfW = stlSize.w / 2;
      const halfH = stlSize.l / 2;
      gMinX = stockCX - halfW;  gMaxX = stockCX + halfW;
      gMinY = stockCY - halfH;  gMaxY = stockCY + halfH;
    }

    const gW = gMaxX - gMinX, gH = gMaxY - gMinY;
    if (gW < 1e-6 || gH < 1e-6) return;

    const offset = stockConfig.stockOffset ?? 0; // already mm
    const newW = gW + 2 * offset;
    const newL = gH + 2 * offset;

    // Datum point is at stock lower-left + (xFrac * newW, yFrac * newL).
    const stockOriginX = gMinX - offset + datumXFrac(stockConfig.datum) * newW;
    const stockOriginY = gMinY - offset + datumYFrac(stockConfig.datum) * newL;

    dispatch({ type: 'SET_STOCK_CONFIG', payload: { width: newW, length: newL, stockOriginX, stockOriginY } });
  }

  function moveToOrigin() {
    if (!hasGeometry) return;

    if (!hasDXF) {
      // STL-only: place the stock datum at machine (0, 0) by zeroing stockOriginX/Y.
      // The STL mesh follows via the useEffect in ThreeCanvas.
      dispatch({ type: 'SET_STOCK_CONFIG', payload: { stockOriginX: 0, stockOriginY: 0 } });
      return;
    }

    const { minX: gMinX, minY: gMinY, maxX: gMaxX, maxY: gMaxY } = bounds;
    const gCX = (gMinX + gMaxX) / 2, gCY = (gMinY + gMaxY) / 2;

    // Which point on the geometry should land at machine (0, 0)?
    const refX = originDatum[1] === 'l' ? gMinX : originDatum[1] === 'c' ? gCX : gMaxX;
    const refY = originDatum[0] === 'b' ? gMinY : originDatum[0] === 'm' ? gCY : gMaxY;

    const shifted   = applyShift(entities, -refX, -refY);
    const newBounds = { minX: gMinX - refX, minY: gMinY - refY, maxX: gMaxX - refX, maxY: gMaxY - refY };

    // Entities have moved — toolpaths are now stale
    const clearedOps = operations.map(op => ({ ...op, toolpath: null, recalc: op.recalc || !!op.toolpath }));
    dispatch({ type: 'SET_DXF', payload: { entities: shifted, layers, bounds: getBounds(shifted) } });
    dispatch({ type: 'SHIFT_OTHER_STOCKS', payload: { dx: -refX, dy: -refY } });
    dispatch({ type: 'REORDER_OPERATIONS', payload: clearedOps });

    const nW = newBounds.maxX - newBounds.minX;
    const nH = newBounds.maxY - newBounds.minY;
    const offset = stockConfig.stockOffset ?? 0; // already mm
    const padW = nW + 2 * offset;
    const padH = nH + 2 * offset;

    // Stock wraps the shifted geometry with `offset` margin on all sides.
    // newBounds.minX is the geometry left after shifting (0 for 'bl', -nW for 'tr', etc.)
    // On PLASMA the sheet's corner sits on X0 Y0 (no margin below or left of it).
    const left = plasma ? newBounds.minX : newBounds.minX - offset;
    const bottom = plasma ? newBounds.minY : newBounds.minY - offset;
    const stockOriginX = left + datumXFrac(stockConfig.datum) * padW;
    const stockOriginY = bottom + datumYFrac(stockConfig.datum) * padH;

    dispatch({ type: 'SET_STOCK_CONFIG', payload: {
      width: padW, length: padH, stockOriginX, stockOriginY,
    }});
  }

  // Change the datum (reference corner/edge/centre) without moving the stock rectangle.
  // Only stockOriginX/Y needs to change — it shifts to point to the new datum on the
  // same stock box.
  function changeDatum(newDatum) {
    const { datum, stockOriginX: ox, stockOriginY: oy, width, length } = stockConfig;
    const stockMinX = ox - datumXFrac(datum) * width;
    const stockMinY = oy - datumYFrac(datum) * length;
    dispatch({ type: 'SET_STOCK_CONFIG', payload: {
      datum:        newDatum,
      stockOriginX: stockMinX + datumXFrac(newDatum) * width,
      stockOriginY: stockMinY + datumYFrac(newDatum) * length,
    }});
  }

  function toDisp(v) { return isInch ? +(v / MM_PER_INCH).toFixed(4) : v; }
  function toMM(v)   { return isInch ? v * MM_PER_INCH : v; }

  // Apply a uniform per-side offset around the current part bounds.
  // Updates width, length, and the stock origin so the geometry stays centred.
  // If no geometry is loaded, only the stored offset value is updated.
  function applyStockOffset(dispVal, more = {}) {
    const offMM = toMM(dispVal);
    const updates = { stockOffset: offMM, ...more };
    if (hasDXF) {
      const { minX: gMinX, minY: gMinY, maxX: gMaxX, maxY: gMaxY } = bounds;
      const gW = gMaxX - gMinX, gH = gMaxY - gMinY;
      const newW = gW + 2 * offMM;
      const newL = gH + 2 * offMM;
      updates.width  = newW;
      updates.length = newL;
      updates.stockOriginX = gMinX - offMM + datumXFrac(stockConfig.datum) * newW;
      updates.stockOriginY = gMinY - offMM + datumYFrac(stockConfig.datum) * newL;
    } else if (stlSize) {
      // Only a 3D model: it stays in the middle of the board, and so does the board.
      const { width: w0, length: l0, datum, stockOriginX: ox, stockOriginY: oy } = stockConfig;
      updates.width = stlSize.w + 2 * offMM;
      updates.length = stlSize.l + 2 * offMM;
      updates.stockOriginX = ox + (datumXFrac(datum) - 0.5) * (updates.width - w0);
      updates.stockOriginY = oy + (datumYFrac(datum) - 0.5) * (updates.length - l0);
    }
    dispatch({ type: 'SET_STOCK_CONFIG', payload: updates });
  }

  const distUnit = isInch ? 'in' : 'mm';
  const dStep    = isInch ? 0.01 : 1;

  // Compute stock bounds in world space for the info display
  const xOff = getXOffset(stockConfig.datum) * stockConfig.width;
  const yOff = getYOffset(stockConfig.datum) * stockConfig.length;
  const stockBounds = {
    minX: -xOff,
    maxX: stockConfig.width - xOff,
    minY: -yOff,
    maxY: stockConfig.length - yOff,
  };

  const zeroAtTop = Math.abs(stockConfig.topZ ?? 0) < 1e-6, zeroAtBottom = !zeroAtTop && Math.abs(stockConfig.topZ - stockConfig.thickness) < 0.02;
  const ON = { background: tBack('#1a1a48'), borderColor: tLine('#5555cc'), color: tText('#bbbbff') };

  const fmt = v => isInch ? (v / MM_PER_INCH).toFixed(4) : v.toFixed(1);

  if (plasma) {
    const sheets = state.nestSheets || [];
    const corner = state.plasmaTable.origin;
    const cornerName = { ll: 'lower-left', lr: 'lower-right', ul: 'upper-left (back-left)', ur: 'upper-right (back-right)' }[corner] || 'lower-left';
    const cornerArrow = { ll: '↙', lr: '↘', ul: '↖', ur: '↗' }[corner] || '↙';
    return (
      <div style={S.panel}>
        <div style={S.header}>
          <span style={S.headerTitle}>Sheet</span>
        </div>
        <div style={S.body}>

          {sheets.length > 0 && <>
            <div style={S.section}>Nested Sheets</div>
            {sheets.map((sh, i) => (
              <div key={sh.id} style={{ ...S.infoBox, marginTop: 0, marginBottom: 4 }}>
                <div style={{ color: tText('#ffbb66') }}>{sh.name}</div>
                <div>{fmt(sh.w)} × {fmt(sh.l)} {distUnit} · program <span style={S.infoVal}>{safeName(state.projectName) || safeName((state.projectPath || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '')) || 'plasma'}-sheet{i + 1}</span></div>
              </div>
            ))}
            <div style={{ fontSize: 10, color: tText('#555577'), marginBottom: 4 }}>
              Sizes come from ▦ Nest. 💾 Plasma G-code writes one program per sheet, each with its sheet's {cornerName} corner as X0 Y0.
            </div>
          </>}

          <div style={S.section}>{sheets.length ? 'Cutting from the drawing (no nest)' : 'Setup'}</div>
          <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
            <button style={S.actionBtn(hasGeometry)} onClick={fitStockToPart} title="Size the sheet to the drawing plus the margin below">
              Fit Sheet to Part
            </button>
            <button style={S.actionBtn(hasGeometry)} onClick={moveToOrigin} title="Move the drawing so its lower-left corner is at X0 Y0">
              Move to Origin
            </button>
          </div>
          <div style={S.row}>
            <span style={S.label}>Width (X)</span>
            <NumInput value={toDisp(stockConfig.width)} onChange={v => set('width', toMM(v))} min={0} step={dStep} />
            <span style={S.unit}>{distUnit}</span>
          </div>
          <div style={S.row}>
            <span style={S.label}>Length (Y)</span>
            <NumInput value={toDisp(stockConfig.length)} onChange={v => set('length', toMM(v))} min={0} step={dStep} />
            <span style={S.unit}>{distUnit}</span>
          </div>
          <div style={S.row}>
            <span style={S.label} title="Plate around the drawing when fitting the sheet to it">Fit Margin</span>
            <NumInput value={toDisp(stockConfig.stockOffset ?? 0)} onChange={applyStockOffset} min={0} step={dStep} />
            <span style={S.unit}>{distUnit}</span>
          </div>

          <div style={S.section}>Program Origin</div>
          <div style={{ ...S.infoBox, marginTop: 0 }}>
            X0 Y0 is the <strong style={{ color: tText('#ffbb66') }}>{cornerName} corner</strong> of the sheet {cornerArrow} (set in ⚙ Machine).
            Jog the torch to the plate's {cornerName} corner and zero X and Y there.
            The torch finds the plate surface itself (touch-off), so there's no Z zero to set.
          </div>

        </div>
      </div>
    );
  }

  const fields = (
    <>
        {workspaces.length > 1 && (
          <div style={{ ...S.infoBox, marginTop: 0, color: tText('#8888aa') }}>
            Board for <b style={{ color: tText('#ccccff') }}>{workspace?.name}</b>. Each workspace has its own size and X0 Y0.
            {isPlug && ' The design stays in the middle of this board.'}
          </div>
        )}

        {!embedded && <div style={S.section}>Setup</div>}
        <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
          <button
            style={S.actionBtn(embedded ? !!stlSize : hasGeometry)}
            disabled={embedded && !stlSize}
            onClick={fitStockToPart}
            title={embedded ? 'Make the board as wide, long and thick as the model, plus Extra Each Side. If your board is thicker, type its thickness after' : 'Size the stock to the part, plus the Stock Offset on each side'}
          >
            {embedded ? 'Fit Board to Model' : 'Fit Stock to Part'}
          </button>
          {!embedded && <button
            style={S.actionBtn(hasGeometry)}
            onClick={isPlug ? () => setSize({}) : moveToOrigin}
            title={isPlug ? 'Put this board around the plug again, for example after moving the design' : hasDXF
              ? `Shift geometry so the ${DATUM_LABELS[stockConfig.datum].toLowerCase()} lands at X0 Y0`
              : `Place stock ${DATUM_LABELS[stockConfig.datum].toLowerCase()} at machine (0, 0)`}
          >
            {isPlug ? 'Center on Plug' : 'Move to Origin'}
          </button>}
        </div>

        <div style={S.section}>Dimensions</div>
        <div style={S.row}>
          <span style={S.label}>Width (X)</span>
          <NumInput value={toDisp(stockConfig.width)} onChange={v => setSize({ width: toMM(v) })} min={0} step={dStep} />
          <span style={S.unit}>{distUnit}</span>
        </div>
        <div style={S.row}>
          <span style={S.label}>Length (Y)</span>
          <NumInput value={toDisp(stockConfig.length)} onChange={v => setSize({ length: toMM(v) })} min={0} step={dStep} />
          <span style={S.unit}>{distUnit}</span>
        </div>
        <div style={S.row}>
          <span style={S.label} title="Uniform margin added to each side of the part bounds. Updates Width and Length automatically. Edit Width / Length directly to override.">{embedded ? 'Extra Each Side' : 'Stock Offset'}</span>
          <NumInput value={toDisp(stockConfig.stockOffset ?? 0)} onChange={applyStockOffset} min={0} step={dStep} />
          <span style={S.unit}>{distUnit}</span>
        </div>
        <div style={S.row}>
          <span style={S.label}>Thickness (Z)</span>
          <NumInput value={toDisp(stockConfig.thickness)} onChange={v => dispatch({ type: 'SET_STOCK_CONFIG', payload: { thickness: toMM(v), ...(zeroAtBottom ? { topZ: toMM(v) } : {}) } })} min={0} step={isInch ? 0.001 : 0.1} />
          <span style={S.unit}>{distUnit}</span>
        </div>

        <div style={S.section}>Z Reference</div>
        <div style={S.row}>
          <span style={S.label} title="Z of the top of the wood. 0 when you zero on top of it; the board's thickness when you zero on the table.">Top of Wood is Z</span>
          <NumInput value={toDisp(stockConfig.topZ)} onChange={v => set('topZ', toMM(v))} step={isInch ? 0.001 : 0.1} />
          <span style={S.unit}>{distUnit}</span>
        </div>
        <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
          <div style={{ width: 120, flexShrink: 0 }} />
          <button
            style={zeroAtTop ? { ...S.presetBtn, ...ON } : S.presetBtn}
            onClick={() => set('topZ', 0)}
            title="Z0 is the top of the wood. Zero Z on top of the board."
          >
            Stock Top
          </button>
          <button
            style={zeroAtBottom ? { ...S.presetBtn, ...ON } : S.presetBtn}
            onClick={() => set('topZ', stockConfig.thickness)}
            title="Z0 is the bottom of the wood. Zero Z on the table, under the board."
          >
            Stock Bottom
          </button>
        </div>

        <div style={S.section}>Datum / Origin</div>
        <div style={{ fontSize: 10, color: tText('#555577'), marginBottom: 6 }}>
          Select which point on the stock is at X0 Y0
        </div>
        <div style={S.datumGrid}>
          {DATUM_GRID.map((row, ri) =>
            row.map(pos => (
              <button
                key={pos}
                title={DATUM_LABELS[pos]}
                style={S.datumBtn(stockConfig.datum === pos)}
                onClick={() => changeDatum(pos)}
              >
                {DATUM_ICONS[pos]}
              </button>
            ))
          )}
        </div>
        <div style={{ fontSize: 10, color: tText('#7777aa'), marginTop: 5, textAlign: 'center' }}>
          {DATUM_LABELS[stockConfig.datum]}
        </div>

        <div style={S.infoBox}>
          <div style={{ color: tText('#3b3b66'), marginBottom: 2, fontSize: 9 }}>machine coords (from datum)</div>
          <div>X: <span style={S.infoVal}>{fmt(stockBounds.minX)}</span> → <span style={S.infoVal}>{fmt(stockBounds.maxX)}</span> {distUnit}</div>
          <div>Y: <span style={S.infoVal}>{fmt(stockBounds.minY)}</span> → <span style={S.infoVal}>{fmt(stockBounds.maxY)}</span> {distUnit}</div>
          <div>Z: <span style={S.infoVal}>{fmt(stockConfig.topZ - stockConfig.thickness)}</span> → <span style={S.infoVal}>{fmt(stockConfig.topZ)}</span> {distUnit}</div>
        </div>

        <div style={S.section}>WCS / Work Offset</div>
        <div style={S.row}>
          <span style={S.label}>Work Offset</span>
          <select
            style={{ ...S.input, padding: '2px 4px' }}
            value={stockConfig.wcs}
            onChange={e => set('wcs', e.target.value)}
          >
            {['G54','G55','G56','G57','G58','G59'].map(g => (
              <option key={g} value={g}>{g}</option>
            ))}
          </select>
        </div>
        <div style={{ ...S.infoBox, marginTop: 4 }}>
          On your Masso, zero X and Y at the {DATUM_LABELS[stockConfig.datum].toLowerCase()} of the
          stock, and Z on {zeroAtTop ? 'top of the wood' : zeroAtBottom ? 'the table, under the wood' : `a surface ${fmt(stockConfig.topZ)} ${distUnit} below the top of the wood`}, in <strong style={{ color: tText('#8888aa') }}>{stockConfig.wcs}</strong>.
          The post-processor will output <strong style={{ color: tText('#8888aa') }}>{stockConfig.wcs}</strong> at
          the start of the program to activate that offset.
        </div>

    </>
  );
  if (embedded) return fields;
  return (
    <div style={S.panel}>
      <div style={S.header}>
        <span style={S.headerTitle}>Stock</span>
      </div>
      <div style={S.body}>{fields}</div>
    </div>
  );
}
