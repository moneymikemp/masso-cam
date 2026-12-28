import React, { useMemo, useState } from 'react';
import { useApp, appUnits, getDefaultParams } from '../../store/AppContext';
import { startCalc, cancelCalc, useCalc } from '../../store/calcJob';
import { modelSize, reliefBits } from '../../cam/relief';
import { estimateCycleTime } from '../../gcode/postprocessor';
import { tBack, tLine, tText } from '../../theme';
import { ModelFields, ReliefPart } from './OperationParams';
import StockPanel from './StockPanel';

// The right side of the 3D tab: what a carving needs, in the order it is done.

const S = {
  panel: { height: '100%', display: 'flex', flexDirection: 'column', background: tBack('#13132a'), color: tText('#ccc'), overflow: 'hidden' },
  body: { flex: 1, overflow: 'auto', padding: '4px 0' },
  head: { display: 'flex', alignItems: 'baseline', gap: 7, width: '100%', padding: '8px 10px', background: 'none', border: 'none', borderBottom: `1px solid ${tLine('#1f1f40')}`, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' },
  num: { color: tText('#7777cc'), fontSize: 11, fontWeight: 700, width: 12, flexShrink: 0 },
  title: { color: tText('#ccccee'), fontSize: 12, fontWeight: 600, flexShrink: 0 },
  sum: { color: tText('#8888aa'), fontSize: 11, flex: 1, minWidth: 0, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  inside: { padding: '2px 10px 10px', borderBottom: `1px solid ${tLine('#1f1f40')}`, background: tBack('#0f0f24') },
  foot: { flexShrink: 0, borderTop: `1px solid ${tLine('#2a2a50')}`, padding: '8px 10px', background: tBack('#13132a') },
  big: { flex: 1, padding: '9px 6px', borderRadius: 4, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' },
  warn: { background: tBack('#3a1a1a'), border: `1px solid ${tLine('#5a2a2a')}`, borderRadius: 4, padding: '5px 8px', fontSize: 11, color: tText('#e0a0a0'), marginBottom: 7, maxHeight: 130, overflow: 'auto', lineHeight: 1.45 },
};

function Step({ n, title, sum, open, onClick, children }) {
  return <>
    <button style={S.head} onClick={onClick} aria-expanded={!!open}>
      <span style={S.num}>{n}</span><span style={S.title}>{title}</span><span style={S.sum} title={typeof sum === 'string' ? sum : undefined}>{sum}</span>
      <span style={{ color: tText('#8888aa'), fontSize: 9 }}>{open ? '▲' : '▼'}</span>
    </button>
    {open && <div style={S.inside}>{children}</div>}
  </>;
}

export default function CarvePanel({ onExport }) {
  const { state, dispatch } = useApp();
  const { stlModel: model, stockConfig: board, tools, activeWorkspaceId } = state;
  const isInch = appUnits(state) === 'inch', calc = useCalc();
  const mine = state.operations.filter(o => (o.workspaceId ?? 'default') === activeWorkspaceId && o.type !== 'plasma');
  const carvings = mine.filter(o => o.type === 'stlraster');
  const op = carvings.find(o => o.id === state.selectedOperationId) || carvings[0] || null;
  const [open, setOpen] = useState({ model: true, board: true });
  const flip = k => setOpen(o => ({ ...o, [k]: !o[k] }));

  const len = (v, d = 3) => (isInch ? `${+(v / 25.4).toFixed(d)}"` : `${+v.toFixed(Math.max(1, d - 1))} mm`);
  const size = model ? modelSize(model) : null, p = op?.params || {};
  const bits = op ? reliefBits(op, tools || []) : null;
  const topZ = board.topZ ?? 0, zero = Math.abs(topZ) < 0.001 ? 'zero on top' : Math.abs(topZ - board.thickness) < 0.001 ? 'zero on the table' : `top is Z ${len(topZ)}`;
  const words = c => `${len(c.tan > 0 ? c.spec.tipR * 2 : c.R * 2)} ${c.tan > 0 ? (c.ball ? 'tapered ball' : 'taper') : c.ball ? 'ball' : 'flat'}`;
  const pass = (bit, dpp) => `${bit.tool?.name || words(bit.cutter)}, ${dpp > 0 ? `${len(dpp)} a pass` : 'one pass'}`;

  // A model needs a cut to go with it. Its settings start at the top of the wood.
  const addCarving = () => dispatch({ type: 'ADD_OPERATION', payload: { name: '3D Carving', type: 'stlraster', selectedIds: [], params: { ...getDefaultParams('stlraster'), topZ, safeZ: topZ + 6.35 } } });
  const loaded = () => { if (!op) addCarving(); };

  const time = useMemo(() => {
    if (!op?.toolpath?.moves?.length) return '';
    const min = Math.max(1, Math.round(estimateCycleTime([op]) / 60)), h = Math.floor(min / 60);
    return h ? `${h} h ${min % 60} min` : `${min} min`;
  }, [op?.toolpath]); // eslint-disable-line
  const others = mine.filter(o => o !== op && o.enabled);
  const busy = calc && op && calc.op.id === op.id, warnings = op?.toolpath?.warnings || [];
  const off = !model || !op;

  return (
    <div style={S.panel}>
      <div style={S.body}>
        <Step n="1" title="Model" sum={model ? `${model.name}, ${len(size.w, 2)} × ${len(size.l, 2)}` : 'none yet'} open={open.model || !model} onClick={() => flip('model')}>
          <ModelFields onLoad={loaded} />
          {model && !op && <button style={{ ...S.big, width: '100%', background: tBack('#2a2a6a'), border: `1px solid ${tLine('#4a4aaa')}`, color: tText('#ccccff') }} onClick={addCarving}>Carve This Model</button>}
        </Step>
        <Step n="2" title="Board" sum={`${len(board.width, 2)} × ${len(board.length, 2)} × ${len(board.thickness)}, ${zero}`} open={open.board} onClick={() => flip('board')}>
          <StockPanel embedded />
        </Step>
        {op && <>
          <Step n="3" title="Rough" sum={p.roughEnabled ? pass(bits.rough, p.roughDepthPerPass) : 'off'} open={open.rough} onClick={() => flip('rough')}><ReliefPart op={op} part="rough" /></Step>
          <Step n="4" title="Finish" sum={p.finishEnabled !== false ? pass(bits.finish, p.finishDepthPerPass) : 'off'} open={open.finish} onClick={() => flip('finish')}><ReliefPart op={op} part="finish" /></Step>
          <Step n="5" title="Cut Out" sum={p.cutOut ? `${pass(bits.cut, p.cutDepthPerPass)}${p.cutTabs !== false ? `, ${p.cutTabCount ?? 4} tabs` : ', no tabs'}` : 'off'} open={open.cut} onClick={() => flip('cut')}><ReliefPart op={op} part="cut" /></Step>
          <Step n="6" title="More" sum="direction, edges, safe Z" open={open.more} onClick={() => flip('more')}><ReliefPart op={op} part="more" /></Step>
        </>}
      </div>

      <div style={S.foot}>
        {warnings.length > 0 && <div style={S.warn}>{warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}</div>}
        <div style={{ fontSize: 11, color: tText('#8888aa'), marginBottom: 7 }}>
          {!model ? 'Load an STL file to start.' : !op ? '' : busy ? `${calc.pct}% worked out. You can keep looking around.` : op.toolpath?.moves?.length ? `Ready. About ${time} of cutting.` : op.recalc ? 'Something changed, so it is worked out again.' : 'Set it up, then click Calculate.'}
          {others.length > 0 && op && <div>G-code also saves {others.map(o => o.name).join(', ')} from the CAM tab.</div>}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button disabled={off} style={{ ...S.big, background: tBack('#2a2a6a'), border: `1px solid ${tLine('#4a4aaa')}`, color: tText('#ccccff'), opacity: off ? 0.45 : 1 }}
            onClick={() => (busy ? cancelCalc() : startCalc(op, state, dispatch))}>{busy ? 'Cancel' : '⟳ Calculate'}</button>
          <button disabled={!op?.toolpath?.moves?.length} style={{ ...S.big, background: tBack('#1a3a2a'), border: `1px solid ${tLine('#2a6a3a')}`, color: tText('#66dd99'), opacity: op?.toolpath?.moves?.length ? 1 : 0.45 }}
            onClick={onExport}>💾 G-code</button>
        </div>
      </div>
    </div>
  );
}
