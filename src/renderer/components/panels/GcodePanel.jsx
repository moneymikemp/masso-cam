import React, { useState } from 'react';
import NumBox from '../NumBox';
import { useApp } from '../../store/AppContext';
import { estimateCycleTime, formatTime } from '../../gcode/postprocessor';
import { tBack, tLine, tText } from '../../theme';

const S = {
  panel: { height: '100%', display: 'flex', flexDirection: 'column', background: tBack('#0d0d1a'), color: tText('#ccc') },
  header: { padding: '8px 10px', borderBottom: `1px solid ${tLine('#2a2a50')}`, display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 },
  title: { fontSize: 12, fontWeight: 600, color: tText('#8888bb'), textTransform: 'uppercase', letterSpacing: 1, flex: 1 },
  genBtn: { background: tBack('#2a2a5a'), border: `1px solid ${tLine('#3a3aaa')}`, color: tText('#8888ff'), cursor: 'pointer', fontSize: 11, padding: '4px 10px', borderRadius: 3 },
  exportBtn: { background: tBack('#1a3a2a'), border: `1px solid ${tLine('#2a5a3a')}`, color: tText('#44cc88'), cursor: 'pointer', fontSize: 11, padding: '4px 10px', borderRadius: 3 },
  stats: { padding: '6px 10px', borderBottom: `1px solid ${tLine('#1a1a38')}`, display: 'flex', gap: 16, fontSize: 10, flexShrink: 0 },
  stat: { color: tText('#555577') },
  statVal: { color: tText('#8888cc'), marginLeft: 4 },
  pre: { flex: 1, overflow: 'auto', padding: '8px 10px', fontFamily: 'monospace', fontSize: 10.5, lineHeight: 1.5, color: tText('#8888aa'), whiteSpace: 'pre', background: tBack('#080810') },
  empty: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: tText('#333355'), fontSize: 12, flexDirection: 'column', gap: 8 },
  postSection: { borderTop: `1px solid ${tLine('#2a2a50')}`, padding: '8px 10px', flexShrink: 0 },
  postTitle: { fontSize: 10, color: tText('#5555aa'), textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 },
  postGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 },
  postRow: { display: 'flex', alignItems: 'center', gap: 4 },
  postLabel: { fontSize: 10, color: tText('#666688'), width: 80, flexShrink: 0 },
  postInput: { flex: 1, background: tBack('#0d0d20'), border: `1px solid ${tLine('#2a2a50')}`, color: tText('#ccccee'), borderRadius: 3, padding: '2px 4px', fontSize: 10 },
};

const SHOWN = 3000; // lines on screen: a 3D carving has a million

// onPlasmaExport: on the PLASMA screen, Generate and Export post the Plasma
// Cuts with the plasma post (App's 💾 Plasma G-code) instead of the router post.
export default function GcodePanel({ onPlasmaExport, onGenerate, onExport }) {
  const { state, dispatch } = useApp();
  const { operations, postConfig, gcodeOutput, plasmaMode, cadMode } = state;
  const plasma = plasmaMode && !cadMode && !!onPlasmaExport;
  const [showPost, setShowPost] = useState(false);

  function generate() {
    if (plasma) { onPlasmaExport({ save: false }); return; }
    onGenerate();
  }

  async function exportGcode() {
    if (plasma) { onPlasmaExport(); return; }
    onExport(); // one file per workspace and tool, same as 💾 G-code
  }

  function updatePost(key, val) {
    dispatch({ type: 'SET_POST_CONFIG', payload: { [key]: val } });
  }

  const lineCount = gcodeOutput ? gcodeOutput.split('\n').length : 0;
  const enabledOps = operations.filter(o => o.enabled && o.toolpath?.moves?.length > 0 && (plasma || (o.workspaceId ?? 'default') === state.activeWorkspaceId));
  const cycleTime = enabledOps.length > 0 ? estimateCycleTime(enabledOps) : 0;
  const totalMoves = enabledOps.reduce((s, o) => s + (o.toolpath?.moves?.length || 0), 0);

  return (
    <div style={S.panel}>
      <div style={S.header}>
        <span style={S.title}>G-code</span>
        <button style={S.genBtn} onClick={generate}>⟳ Generate</button>
        <button style={S.exportBtn} onClick={exportGcode} disabled={!plasma && !operations.some(o => o.type !== 'plasma' && o.enabled && o.toolpath?.moves?.length)}
          title={plasma ? 'Plasma post from ⚙ Machine (one program per sheet)' : 'Router post'}>
          {plasma ? '↓ Export Plasma' : '↓ Export .nc'}
        </button>
      </div>

      {enabledOps.length > 0 && (
        <div style={S.stats}>
          <span style={S.stat}>Operations: <span style={S.statVal}>{enabledOps.length}</span></span>
          <span style={S.stat}>Moves: <span style={S.statVal}>{totalMoves.toLocaleString()}</span></span>
          <span style={S.stat}>Est. Time: <span style={S.statVal}>{formatTime(cycleTime)}</span></span>
          {gcodeOutput && <span style={S.stat}>Lines: <span style={S.statVal}>{lineCount.toLocaleString()}</span></span>}
        </div>
      )}

      {!gcodeOutput ? (
        <div style={S.empty}>
          <div style={{ fontSize: 32 }}>📄</div>
          <div>Click Generate to preview G-code</div>
          {enabledOps.length === 0 && <div style={{ fontSize: 11, color: tText('#222244') }}>Add and calculate operations first</div>}
        </div>
      ) : (
        <pre style={S.pre}>
          {gcodeOutput.split('\n', SHOWN).map((line, i) => {
            let color = tText('#8888aa');
            if (line.startsWith('(')) color = tText('#555577');
            else if (line.startsWith('G0')) color = tText('#cc4444');
            else if (line.startsWith('G1')) color = tText('#44cc88');
            else if (line.startsWith('G2') || line.startsWith('G3')) color = tText('#44aacc');
            else if (line.startsWith('M')) color = tText('#ccaa44');
            else if (line.startsWith('N')) color = tText('#666688');
            else if (line === '%') color = tText('#884488');
            return <span key={i} style={{ color, display: 'block' }}>{line}</span>;
          })}
          {lineCount > SHOWN && <span style={{ color: tText('#ffbb66'), display: 'block', marginTop: 8 }}>Only the first {SHOWN.toLocaleString()} lines are shown here. The saved file has all {lineCount.toLocaleString()}.</span>}
        </pre>
      )}

      <div style={S.postSection}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }} onClick={() => setShowPost(!showPost)}>
          <span style={S.postTitle}>Post Processor Settings</span>
          <span style={{ fontSize: 10, color: tText('#555577') }}>{showPost ? '▲' : '▼'}</span>
        </div>
        {showPost && (
          <div style={S.postGrid}>
            {[
              ['Units', 'units', 'select', [['mm','Metric (mm)'],['inch','Imperial (inch)']]],
              ['Coolant', 'coolant', 'select', [['off','Off'],['flood','Flood'],['mist','Mist']]],
              ['Spindle Delay', 'spindleDelay', 'number', null],
              ['Safe Z', 'safeZ', 'number', null],
              ['Tool Change Z', 'toolChangeZ', 'number', null],
              ['Line Numbering', 'lineNumbering', 'checkbox', null],
              ['Home at End', 'homeAtEnd', 'checkbox', null],
            ].map(([label, key, type, opts]) => (
              <div key={key} style={S.postRow}>
                <span style={S.postLabel}>{label}</span>
                {type === 'select' ? (
                  <select style={S.postInput} value={postConfig[key]} onChange={e => updatePost(key, e.target.value)}>
                    {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                ) : type === 'checkbox' ? (
                  <input type="checkbox" checked={postConfig[key]} onChange={e => updatePost(key, e.target.checked)} />
                ) : (
                  <NumBox style={S.postInput} value={postConfig[key]} onChange={e => updatePost(key, parseFloat(e.target.value) || 0)} />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
