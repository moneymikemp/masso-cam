import React, { useState, useEffect } from 'react';
import { useApp, getDefaultParams } from '../../store/AppContext';
import { generateToolpath, computeVCarveMedialAxis, computeCornerLiftPolylines } from '../../cam/toolpath';
import { calculateOperation } from '../../cam/calculate';
import { startCalc, SLOW } from '../../store/calcJob';
import OperationParams from './OperationParams';
import { tBack, tLine, tText } from '../../theme';

// The PLASMA screen's operation list — CAM's router operations don't show there, and Plasma Cut doesn't show on CAM.
const PLASMA_OP_TYPES = [
  { type: 'plasma', label: 'Plasma Cut', icon: '⚡', desc: 'Torch profile — holes first, kerf offset, lead-ins' },
];

const OP_TYPES = [
  { type: 'contour',  label: '2D Contour',          icon: '⬡', desc: 'Profile cut, inside/outside/on' },
  { type: 'pocket',   label: '2D Pocket',            icon: '◻', desc: 'Pocket clearing with finish pass' },
  { type: 'adaptive', label: '2D Adaptive',          icon: '↺', desc: 'Trochoidal pocket clearing' },
  { type: 'face',     label: 'Face',                 icon: '▬', desc: 'Surface facing passes' },
  { type: 'drill',    label: 'Drill',                icon: '⦿', desc: 'Drilling with optional peck' },
  { type: 'bore',     label: 'Bore',                 icon: '◎', desc: 'Helical bore interpolation' },
  { type: 'circular', label: 'Circular',             icon: '◉', desc: 'Circular pocket from center' },
  { type: 'engrave',  label: 'Engrave',              icon: '✒', desc: 'Follow curves at depth' },
  { type: 'trace',    label: 'Trace',                icon: '〜', desc: 'Trace open curves' },
  { type: 'slot',     label: 'Slot',                 icon: '▭', desc: 'Slot with ramp entry' },
  { type: 'chamfer',      label: '2D Chamfer',    icon: '◤', desc: 'Chamfer mill along contour' },
  { type: 'thread',       label: 'Thread',        icon: '⌀', desc: 'Thread milling (helical)' },
  { type: 'taperedpocket', label: 'Tapered Pocket', icon: '◈', desc: 'V-bit profile + endmill cleanup — pocket half' },
  { type: 'taperedplug',   label: 'Tapered Plug',   icon: '◇', desc: 'V-bit profile + endmill cleanup — plug half, fit raised' },
  { type: 'vcarve5',       label: 'V-Carve', icon: '◆', desc: 'Single-pass V-carve: exact centerline, sharp corners, wide areas cut flat' },
  { type: 'cornerlift',    label: 'Corner Lift (Diag)', icon: '▲', desc: 'Diagnostic: bisector walk from sharp corners — validate V-carve terminal geometry' },
  { type: 'dogbone',       label: 'Dogbone Fillets', icon: '⊕', desc: 'Drill internal corners for square-fit pockets' },
  { type: 'text',          label: 'Text Engraving',  icon: 'T',  desc: 'Engrave, outline, or pocket lettering' },
  { type: 'stlraster',     label: '3D Carving (STL)', icon: '▦',  desc: 'Carve a 3D model: rough in steps, then a ball nose finish' },
];

const S = {
  panel: { height: '100%', display: 'flex', flexDirection: 'column', background: tBack('#13132a'), color: tText('#ccc'), overflow: 'hidden' },
  header: { padding: '8px 10px', borderBottom: `1px solid ${tLine('#2a2a50')}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 },
  headerTitle: { fontSize: 12, fontWeight: 600, color: tText('#8888bb'), textTransform: 'uppercase', letterSpacing: 1 },
  addBtn: { fontSize: 18, background: 'none', border: `1px solid ${tLine('#3a3a70')}`, color: tText('#6666cc'), borderRadius: 4, width: 24, height: 24, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 },
  opList: full => ({ flex: full ? 1 : '0 1 auto', maxHeight: full ? undefined : '40%', overflow: 'auto', padding: '4px 0' }),
  opRow: (selected, enabled) => ({
    display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', cursor: 'pointer',
    background: selected ? tBack('#22224a') : 'transparent',
    borderLeft: `3px solid ${selected ? tLine('#5555cc') : 'transparent'}`,
    opacity: enabled ? 1 : 0.45,
  }),
  opIcon: { fontSize: 14, width: 20, textAlign: 'center', color: tText('#7777cc') },
  opName: { flex: 1, fontSize: 12, color: tText('#ccccdd'), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  opStatus: (hasPath) => ({ width: 8, height: 8, borderRadius: '50%', background: hasPath ? tBack('#44cc88') : tBack('#665544'), flexShrink: 0 }),
  opActions: { display: 'flex', gap: 2, flexShrink: 0 },
  iconBtn: { background: 'none', border: 'none', color: tText('#666688'), cursor: 'pointer', fontSize: 12, padding: '2px 3px', borderRadius: 2 },
  calcBtn: { background: tBack('#2a2a5a'), border: `1px solid ${tLine('#3a3aaa')}`, color: tText('#8888ff'), cursor: 'pointer', fontSize: 10, padding: '3px 8px', borderRadius: 3, marginLeft: 4 },
  divider: { borderTop: `1px solid ${tLine('#22224a')}`, margin: '4px 0' },
  paramsArea: { borderTop: `1px solid ${tLine('#2a2a50')}`, overflow: 'auto', flex: 1, minHeight: 0 },
  noOps: { padding: 20, textAlign: 'center', color: tText('#444466'), fontSize: 12 },
  typeGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, padding: 8 },
  typeBtn: { background: tBack('#1a1a3a'), border: `1px solid ${tLine('#2a2a50')}`, color: tText('#9999cc'), borderRadius: 4, padding: '6px 8px', cursor: 'pointer', textAlign: 'left', fontSize: 11 },
  typeBtnLabel: { fontWeight: 600, display: 'block', marginBottom: 1 },
  typeBtnDesc: { fontSize: 9, color: tText('#555577'), display: 'block' },
  assignBtn: { background: tBack('#1a3a2a'), border: `1px solid ${tLine('#2a5a3a')}`, color: tText('#44cc88'), borderRadius: 3, fontSize: 10, padding: '3px 8px', cursor: 'pointer', width: '100%' },
  warnings: { background: tBack('#3a1a1a'), borderTop: `1px solid ${tLine('#5a2a2a')}`, padding: '4px 8px', fontSize: 10, color: tText('#cc8888') },
};

export default function OperationsPanel() {
  const { state, dispatch } = useApp();
  const { operations: allOperations, selectedOperationId, entities, tools, selectedEntityIds, activeWorkspaceId } = state;
  const plasmaMode = !!state.plasmaMode;
  const operations = allOperations.filter(op => (op.workspaceId ?? 'default') === activeWorkspaceId && (op.type === 'plasma') === plasmaMode);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [busy, setBusy] = useState('');

  // Clear the skeleton overlay whenever the selected operation changes.
  useEffect(() => {
    setShowSkeleton(false);
    dispatch({ type: 'SET_MEDIAL_AXIS', payload: null });
  }, [selectedOperationId]);

  const selectedOp = operations.find(o => o.id === selectedOperationId);

  const stockTop = state.stockConfig?.topZ ?? 0;
  // New cuts start at the top of the wood, wherever Z0 is.
  const startParams = type => {
    const p = getDefaultParams(type);
    return type !== 'plasma' && p.topZ != null ? { ...p, topZ: stockTop, ...(p.safeZ != null ? { safeZ: p.safeZ + stockTop } : {}) } : p;
  };
  function addOperation(type) {
    if (type === 'stlraster') { setShowAddMenu(false); dispatch({ type: 'SET_SCREEN', payload: '3d' }); return; }
    const info = [...OP_TYPES, ...PLASMA_OP_TYPES].find(t => t.type === type);
    dispatch({
      type: 'ADD_OPERATION',
      payload: {
        type,
        name: info?.label || type,
        params: startParams(type),
        selectedIds: [...selectedEntityIds],
      }
    });
    setShowAddMenu(false);
  }

  function deleteOp(id, e) {
    e.stopPropagation();
    dispatch({ type: 'DELETE_OPERATION', payload: id });
  }

  function toggleOp(id, e) {
    e.stopPropagation();
    dispatch({ type: 'TOGGLE_OPERATION', payload: id });
  }

  function duplicateOp(id, e) {
    e.stopPropagation();
    const op = allOperations.find(o => o.id === id);
    if (!op) return;
    dispatch({ type: 'ADD_OPERATION', payload: { ...op, id: undefined, name: op.name + ' (copy)', toolpath: null } });
  }

  // Shows "Calculating" first: big jobs take a few seconds and the window can't
  // redraw meanwhile.
  async function calculate(ops) {
    if (busy) return;
    try {
      for (const [i, op] of ops.entries()) {
        setBusy(ops.length > 1 ? `Calculating ${i + 1} of ${ops.length}…` : 'Calculating…');
        if (SLOW.has(op.type)) { if (await startCalc(op, state, dispatch) === 'stopped') break; continue; } // in the background, with its own box
        await new Promise(r => setTimeout(r, 60));
        try { calculateToolpath(op); }
        catch (e) { console.error(e); dispatch({ type: 'SET_STATUS', payload: `${op.name} could not be calculated: ${e.message}` }); }
      }
    } finally { setBusy(''); }
  }

  function calculateToolpath(op) {
    if (!op) return;
    const toolpath = calculateOperation(op, state);
    dispatch({ type: 'SET_OPERATION_TOOLPATH', payload: { id: op.id, toolpath } });
    dispatch({ type: 'SET_STATUS', payload: `Calculated: ${toolpath.moves.length} moves` });
  }

  function calculateAll() {
    calculate(operations.filter(op => op.enabled));
  }

  function toggleSkeleton(op) {
    if (showSkeleton) {
      setShowSkeleton(false);
      dispatch({ type: 'SET_MEDIAL_AXIS', payload: null });
    } else {
      let polylines;
      if (op.type === 'cornerlift') {
        polylines = computeCornerLiftPolylines(op, entities);
      } else {
        const result = computeVCarveMedialAxis(op, entities, { stockConfig: state.stockConfig });
        polylines = result.polylines;
      }
      if (polylines.length > 0) {
        setShowSkeleton(true);
        dispatch({ type: 'SET_MEDIAL_AXIS', payload: polylines });
      }
    }
  }

  function moveOp(index, dir) {
    const newOps = [...operations];
    const to = index + dir;
    if (to < 0 || to >= newOps.length) return;
    [newOps[index], newOps[to]] = [newOps[to], newOps[index]];
    dispatch({ type: 'REORDER_OPERATIONS', payload: newOps });
  }

  if (showAddMenu) {
    return (
      <div style={S.panel}>
        <div style={S.header}>
          <span style={S.headerTitle}>Add Operation</span>
          <button style={S.iconBtn} onClick={() => setShowAddMenu(false)}>✕</button>
        </div>
        <div style={S.typeGrid}>
          {OP_TYPES.map(({ type, label, icon, desc }) => (
            <button key={type} style={S.typeBtn} onClick={() => addOperation(type)}>
              <span style={{ fontSize: 16, marginRight: 4 }}>{icon}</span>
              <span style={S.typeBtnLabel}>{label}</span>
              <span style={S.typeBtnDesc}>{desc}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div style={S.panel}>
      <div style={S.header}>
        <span style={S.headerTitle}>{plasmaMode ? 'Plasma Cuts' : 'Operations'}</span>
        <div style={{ display: 'flex', gap: 4 }}>
          {operations.length > 0 && (
            <button style={{ ...S.calcBtn, fontSize: 9 }} onClick={calculateAll} disabled={!!busy} title="Recalculate all">{busy || '⟳ All'}</button>
          )}
          <button style={S.addBtn} onClick={() => (plasmaMode ? addOperation('plasma') : setShowAddMenu(true))} title={plasmaMode ? 'Add a Plasma Cut for the selected shapes' : 'Add operation'}>+</button>
        </div>
      </div>

      <div style={S.opList(!selectedOp)}>
        {operations.length === 0 && (
          <div style={S.noOps}>
            <div style={{ fontSize: 24, marginBottom: 6 }}>{plasmaMode ? '⚡' : '⚙️'}</div>
            {plasmaMode ? <>No plasma cuts yet.<br />Select a part's shapes, then click +.</> : <>No operations yet.<br />Click + to add one.</>}
          </div>
        )}
        {operations.map((op, i) => {
          const info = [...OP_TYPES, ...PLASMA_OP_TYPES].find(t => t.type === op.type);
          const isSelected = op.id === selectedOperationId;
          return (
            <div key={op.id}>
              <div style={S.opRow(isSelected, op.enabled)} onClick={() => dispatch({ type: 'SELECT_OPERATION', payload: op.id })}>
                <span style={S.opIcon}>{info?.icon || '⚙'}</span>
                <span style={S.opName} title={op.name}>{op.name}</span>
                {(() => {
                  const lid = op.params?.linkedOpId;
                  const partner = lid && operations.find(o => o.id === lid);
                  return partner ? <span style={{ fontSize: 9, color: tText('#9966ff'), flexShrink: 0 }} title={`Linked to "${partner.name}"`}>⛓</span> : null;
                })()}
                <span style={{ fontSize: 9, color: tText('#555577'), flexShrink: 0 }}>{op.selectedIds?.length > 0 ? `${op.selectedIds.length}sel` : 'all'}</span>
                <div style={S.opStatus(!!op.toolpath?.moves?.length)} title={op.toolpath && !op.toolpath.moves?.length ? 'Nothing to cut with these settings' : op.toolpath ? `${op.toolpath.moves.length} moves` : op.recalc ? 'Will be recalculated' : 'Not calculated'} />
                <div style={S.opActions}>
                  {isSelected && (
                    <>
                      <button style={S.iconBtn} onClick={(e) => { e.stopPropagation(); moveOp(i, -1); }} title="Move up">↑</button>
                      <button style={S.iconBtn} onClick={(e) => { e.stopPropagation(); moveOp(i, 1); }} title="Move down">↓</button>
                      <button style={S.iconBtn} onClick={(e) => duplicateOp(op.id, e)} title="Duplicate">⧉</button>
                    </>
                  )}
                  <button style={S.iconBtn} onClick={(e) => toggleOp(op.id, e)} title={op.enabled ? 'Disable' : 'Enable'}>{op.enabled ? '●' : '○'}</button>
                  <button style={{ ...S.iconBtn, color: tText('#884444') }} onClick={(e) => deleteOp(op.id, e)} title="Delete">✕</button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {selectedOp && (
        <div style={S.paramsArea}>
          <div style={{ padding: '6px 8px', borderBottom: `1px solid ${tLine('#2a2a50')}`, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11, color: tText('#8888bb'), fontWeight: 600 }}>{selectedOp.name}</span>
            {selectedEntityIds.length > 0 && (
              <button style={S.assignBtn} onClick={() => dispatch({ type: 'ASSIGN_SELECTED_TO_OPERATION', payload: selectedOp.id })}>
                ← Assign {selectedEntityIds.length} selected
              </button>
            )}
            {(selectedOp.type === 'vcarve5' || selectedOp.type === 'cornerlift') && (
              <button
                style={{ ...S.calcBtn, background: showSkeleton ? tBack('#2a1a5a') : tBack('#2a2a5a'), color: showSkeleton ? tText('#cc44ff') : tText('#8888ff'), borderColor: showSkeleton ? tLine('#9933ff') : tLine('#3a3aaa') }}
                onClick={() => toggleSkeleton(selectedOp)}
                title="Show medial axis (skeleton) overlay on canvas"
              >
                {showSkeleton ? '◈ Hide Skeleton' : '◈ Show Skeleton'}
              </button>
            )}
            <button style={S.calcBtn} disabled={!!busy} onClick={() => calculate([selectedOp])}>{busy || '⟳ Calculate'}</button>
          </div>
          {selectedOp.toolpath?.warnings?.length > 0 && (
            <div style={S.warnings}>
              {selectedOp.toolpath.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
            </div>
          )}
          {selectedOp.type === 'stlraster' ? <div style={{ padding: 10 }}><button style={{ ...S.assignBtn, fontSize: 12, padding: '7px 8px' }} onClick={() => dispatch({ type: 'SET_SCREEN', payload: '3d' })}>◆ Change It on the 3D Tab</button></div> : <OperationParams
            op={selectedOp}
            tools={tools}
            operations={operations}
            onChange={(changes) => dispatch({ type: 'UPDATE_OPERATION', payload: { id: selectedOp.id, changes } })}
          />}
        </div>
      )}
    </div>
  );
}
