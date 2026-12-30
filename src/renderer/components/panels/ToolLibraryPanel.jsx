import React, { useState, useEffect } from 'react';
import NumBox from '../NumBox';
import { useApp, appUnits } from '../../store/AppContext';
import { tBack, tLine, tText } from '../../theme';
import { toolInch, showSize, readSize, sizeText, newToolSize, newToolFeed, UnitPicker } from '../../toolUnits';

const TOOL_TYPES = ['flat','ball','tapered','upcut','downcut','compression','diamond'];
const MATERIALS = ['MDF','Plywood','Softwood','Hardwood','Aluminum','HDPE','Acrylic','Foam','Brass','Steel'];

const fmtDia = (t, appInch) => {
  if (t.type !== 'tapered') return sizeText(t, appInch);
  return `${sizeText({ ...t, diameter: t.tipDiameter }, appInch)} tip ${t.taperAngle ?? 0}°`;
};

const S = {
  panel: { height: '100%', display: 'flex', flexDirection: 'column', background: tBack('#13132a'), color: tText('#ccc'), overflow: 'hidden' },
  header: { padding: '8px 10px', borderBottom: `1px solid ${tLine('#2a2a50')}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 },
  title: { fontSize: 12, fontWeight: 600, color: tText('#8888bb'), textTransform: 'uppercase', letterSpacing: 1 },
  list: { flex: 1, overflow: 'auto' },
  row: (sel) => ({ padding: '6px 10px', cursor: 'pointer', background: sel ? tBack('#22224a') : 'transparent', borderLeft: `3px solid ${sel ? tLine('#5555cc') : 'transparent'}`, display: 'flex', alignItems: 'center', gap: 6 }),
  name: { flex: 1, fontSize: 11, color: tText('#ccccdd') },
  dia: { fontSize: 10, color: tText('#666688'), flexShrink: 0 },
  iconBtn: { background: 'none', border: 'none', color: tText('#666688'), cursor: 'pointer', fontSize: 12, padding: '1px 4px' },
  addBtn: { fontSize: 18, background: 'none', border: `1px solid ${tLine('#3a3a70')}`, color: tText('#6666cc'), borderRadius: 4, width: 24, height: 24, cursor: 'pointer' },
  form: { borderTop: `1px solid ${tLine('#2a2a50')}`, padding: '8px 10px', overflow: 'auto', fontSize: 11 },
  row2: { display: 'flex', alignItems: 'center', marginBottom: 5, gap: 4 },
  label: { color: tText('#8888aa'), width: 110, flexShrink: 0, fontSize: 10 },
  input: { flex: 1, background: tBack('#0d0d20'), border: `1px solid ${tLine('#2a2a50')}`, color: tText('#ccccee'), borderRadius: 3, padding: '2px 5px', fontSize: 11, minWidth: 0 },
  select: { flex: 1, minWidth: 0, background: tBack('#0d0d20'), border: `1px solid ${tLine('#2a2a50')}`, color: tText('#ccccee'), borderRadius: 3, padding: '2px 4px', fontSize: 11 },
  unitTag: { color: tText('#666688'), fontSize: 10, flexShrink: 0 },
  section: { color: tText('#5555aa'), fontSize: 9, textTransform: 'uppercase', letterSpacing: 1, marginTop: 8, marginBottom: 3, borderBottom: `1px solid ${tLine('#1a1a38')}`, paddingBottom: 2 },
  saveBtn: { background: tBack('#2a2a5a'), border: `1px solid ${tLine('#3a3aaa')}`, color: tText('#8888ff'), cursor: 'pointer', fontSize: 10, padding: '4px 12px', borderRadius: 3, marginTop: 8, width: '100%' },
  dupWarn: { fontSize: 10, color: tText('#ffaa44'), background: tBack('#2a1a00'), border: `1px solid ${tLine('#554400')}`, borderRadius: 3, padding: '4px 6px', marginTop: 4 },
  feedRow: { background: tBack('#0d0d20'), borderRadius: 3, padding: '4px 6px', marginBottom: 4 },
  feedLabel: { color: tText('#7777aa'), fontSize: 9, marginBottom: 2 },
  feedGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 3 },
  feedInput: { background: tBack('#151528'), border: `1px solid ${tLine('#222244')}`, color: tText('#aaaacc'), borderRadius: 2, padding: '2px 4px', fontSize: 10, width: '100%' },
  delFeed: { background: 'none', border: 'none', color: tText('#884444'), cursor: 'pointer', fontSize: 10, padding: 0 },
};

const newTool = inch => ({ name: '', type: 'flat', ...newToolSize(inch), flutes: 2, material: 'Carbide', notes: '', tool_number: 1, feeds: [] });

export default function ToolLibraryPanel() {
  const { state, dispatch } = useApp();
  const { tools } = state;
  const [selected, setSelected] = useState(null);
  const [editTool, setEditTool] = useState(null);
  const [saveError, setSaveError] = useState('');

  const appInch = appUnits(state) === 'inch';
  const inch = toolInch(editTool, appInch); // the tool being edited, not the project
  const ul = inch ? 'in' : 'mm';
  const toDisp = mm => showSize(mm, inch), toMM = v => readSize(v, inch);

  const feedFields = [
    { lbl: 'RPM',                    key: 'spindle_rpm',  step: 100,                    linear: false, isStepover: false },
    { lbl: `Feed (${ul}/min)`,       key: 'feed_rate',    step: inch ? 0.1 : 50,  linear: true,  isStepover: false },
    { lbl: `Plunge (${ul}/min)`,     key: 'plunge_rate',  step: inch ? 0.1 : 25,  linear: true,  isStepover: false },
    { lbl: `Depth/pass (${ul})`,     key: 'depth_per_pass', step: inch ? 0.001 : 0.1, linear: true, isStepover: false },
    { lbl: 'Stepover %',             key: 'stepover_pct', step: 5,                       linear: false, isStepover: true  },
  ];

  useEffect(() => { loadTools(); }, []);

  async function loadTools() {
    if (!window.electron) return;
    try {
      const t = await window.electron.getTools();
      console.log('[ToolLibrary] loaded', t?.length, 'tools');
      dispatch({ type: 'SET_TOOLS', payload: t || [] });
    } catch (err) {
      console.error('[ToolLibrary] loadTools error:', err);
    }
  }

  function selectTool(tool) {
    setSelected(tool.id);
    setEditTool(JSON.parse(JSON.stringify(tool)));
  }

  function newToolForm() {
    const t = newTool(appInch);
    setSelected('__new__');
    setEditTool(t);
  }

  async function saveTool() {
    if (!editTool) return;
    setSaveError('');
    if (!editTool.name?.trim()) {
      setSaveError('Tool name is required.');
      return;
    }
    if (!window.electron) {
      setSaveError('Electron bridge not available.');
      return;
    }
    try {
      console.log('[ToolLibrary] saving tool:', editTool);
      const saved = await window.electron.saveTool(editTool);
      console.log('[ToolLibrary] save result:', saved);
      if (saved) {
        await loadTools();
        setSelected(saved.id);
        setEditTool(saved);
      } else {
        setSaveError('Save returned no result — check the main process console for details.');
      }
    } catch (err) {
      console.error('[ToolLibrary] save error:', err);
      setSaveError(`Save failed: ${err?.message || String(err)}`);
    }
  }

  async function deleteTool(id, e) {
    e.stopPropagation();
    if (!window.confirm('Delete this tool?')) return;
    if (window.electron) {
      await window.electron.deleteTool(id);
      await loadTools();
      setSelected(null); setEditTool(null);
    }
  }

  function setField(key, val) { setEditTool(t => ({ ...t, [key]: val })); }

  function setFeedField(i, key, val) {
    setEditTool(t => {
      const feeds = [...t.feeds];
      feeds[i] = { ...feeds[i], [key]: val };
      return { ...t, feeds };
    });
  }

  function addFeed() { setEditTool(t => ({ ...t, feeds: [...t.feeds, newToolFeed(inch)] })); }
  function removeFeed(i) { setEditTool(t => ({ ...t, feeds: t.feeds.filter((_, j) => j !== i) })); }

  const typeIcon = { flat:'⬛',ball:'⬤',tapered:'▼',upcut:'↑',downcut:'↓',compression:'⇅',diamond:'◆' };

  return (
    <div style={S.panel}>
      <div style={S.header}>
        <span style={S.title}>Tool Library</span>
        <button style={S.addBtn} onClick={newToolForm} title="Add tool">+</button>
      </div>
      <div style={S.list}>
        {tools.map(t => (
          <div key={t.id} style={S.row(t.id === selected)} onClick={() => selectTool(t)}>
            <span style={{ fontSize: 12 }}>{typeIcon[t.type] || '⚙'}</span>
            <span style={S.name}>{t.name}</span>
            <span style={S.dia}>{fmtDia(t, appInch)}</span>
            {t.id === selected && (
              <button style={{ ...S.iconBtn, color: tText('#884444') }} onClick={(e) => deleteTool(t.id, e)}>✕</button>
            )}
          </div>
        ))}
        {tools.length === 0 && <div style={{ padding: 20, textAlign: 'center', color: tText('#444466'), fontSize: 12 }}>No tools yet</div>}
      </div>

      {editTool && (
        <div style={S.form}>
          <div style={S.section}>Tool Properties</div>
          <div style={S.row2}><span style={S.label}>Units</span><UnitPicker inch={inch} onPick={u => setField('units', u)} /></div>
          <div style={S.row2}><span style={S.label}>Name</span><input style={S.input} value={editTool.name} onChange={e => setField('name', e.target.value)} /></div>
          <div style={S.row2}>
            <span style={S.label}>Type</span>
            <select style={S.select} value={editTool.type} onChange={e => setField('type', e.target.value)}>
              {TOOL_TYPES.map(t => <option key={t} value={t}>{typeIcon[t]} {t}</option>)}
            </select>
          </div>
          <div style={S.row2}>
            <span style={S.label}>Tool Number</span>
            <NumBox style={{ ...S.input, width: 60, flex: 'none' }} step="1" min="1" max="99"
              value={editTool.tool_number ?? 1}
              onChange={e => setField('tool_number', Math.max(1, Math.min(99, parseInt(e.target.value) || 1)))} />
          </div>
          {(() => {
            const num = editTool.tool_number ?? 1;
            const dup = tools.find(t => t.id !== editTool.id && (t.tool_number ?? 1) === num);
            return dup ? <div style={S.dupWarn}>⚠ Tool number {num} is already used by "{dup.name}"</div> : null;
          })()}
          <div style={S.row2}>
            <span style={S.label}>Diameter</span>
            <NumBox style={S.input} step={inch ? 0.0001 : 0.01} min="0.001"
              value={toDisp(editTool.diameter)}
              onChange={e => setField('diameter', toMM(parseFloat(e.target.value) || 0))} />
            <span style={S.unitTag}>{ul}</span>
          </div>
          {editTool.type === 'tapered' && <>
            <div style={S.row2}>
              <span style={S.label}>Tip Dia</span>
              <NumBox style={S.input} step={inch ? 0.0001 : 0.01} min="0"
                value={toDisp(editTool.tipDiameter ?? 0.5)}
                onChange={e => setField('tipDiameter', toMM(parseFloat(e.target.value) || 0))} />
              <span style={S.unitTag}>{ul}</span>
            </div>
            <div style={S.row2}>
              <span style={S.label}>Taper Angle (°)</span>
              <NumBox style={S.input} step="0.5" min="1" max="60"
                value={editTool.taperAngle ?? 10}
                onChange={e => setField('taperAngle', parseFloat(e.target.value) || 10)} />
            </div>
          </>}
          <div style={S.row2} title="From the tip to the top of the cutting edges. DMDCAM warns when a cut goes deeper.">
            <span style={S.label}>Cutting Length</span>
            <NumBox style={S.input} step={inch ? 0.0001 : 0.01} min="0" placeholder="not set"
              value={editTool.cutLength > 0 ? toDisp(editTool.cutLength) : ''}
              onChange={e => setField('cutLength', toMM(parseFloat(e.target.value) || 0))} />
            <span style={S.unitTag}>{ul}</span>
          </div>
          <div style={S.row2} title="The plain round part above the cutting edges.">
            <span style={S.label}>Shank Diameter</span>
            <NumBox style={S.input} step={inch ? 0.0001 : 0.01} min="0" placeholder="not set"
              value={editTool.shankDiameter > 0 ? toDisp(editTool.shankDiameter) : ''}
              onChange={e => setField('shankDiameter', toMM(parseFloat(e.target.value) || 0))} />
            <span style={S.unitTag}>{ul}</span>
          </div>
          <div style={S.row2} title="How far the bit sticks out of the collet.">
            <span style={S.label}>Sticks Out</span>
            <NumBox style={S.input} step={inch ? 0.0001 : 0.01} min="0" placeholder="not set"
              value={editTool.stickout > 0 ? toDisp(editTool.stickout) : ''}
              onChange={e => setField('stickout', toMM(parseFloat(e.target.value) || 0))} />
            <span style={S.unitTag}>{ul}</span>
          </div>
          <div style={S.row2}><span style={S.label}>Flutes</span><NumBox style={S.input} step="1" min="1" max="8" value={editTool.flutes} onChange={e => setField('flutes', parseInt(e.target.value) || 2)} /></div>
          <div style={S.row2}><span style={S.label}>Material</span><input style={S.input} value={editTool.material} onChange={e => setField('material', e.target.value)} /></div>
          <div style={S.row2}><span style={S.label}>Notes</span><input style={S.input} value={editTool.notes} onChange={e => setField('notes', e.target.value)} /></div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, marginBottom: 4 }}>
            <span style={{ ...S.section, margin: 0 }}>Feeds & Speeds</span>
            <button style={{ ...S.iconBtn, color: tText('#44aa88'), fontSize: 14 }} onClick={addFeed}>+ Add Material</button>
          </div>

          {editTool.feeds.map((f, i) => (
            <div key={i} style={S.feedRow}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                <select style={{ ...S.select, fontSize: 10 }} value={f.material} onChange={e => setFeedField(i, 'material', e.target.value)}>
                  {MATERIALS.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
                <button style={S.delFeed} onClick={() => removeFeed(i)}>✕</button>
              </div>
              <div style={S.feedGrid}>
                {feedFields.map(({ lbl, key, step, linear, isStepover }) => {
                  const rawKey = isStepover ? 'stepover' : key;
                  const rawVal = f[rawKey] ?? 0;
                  const dispVal = isStepover
                    ? Math.round(rawVal * 100)
                    : (linear ? toDisp(rawVal) : rawVal);
                  return (
                    <div key={key}>
                      <div style={S.feedLabel}>{lbl}</div>
                      <NumBox
 
                        style={S.feedInput}
                        step={step}
                        value={dispVal}
                        onChange={e => {
                          const v = parseFloat(e.target.value) || 0;
                          setFeedField(i, rawKey, isStepover ? v / 100 : (linear ? toMM(v) : v));
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {saveError && (
            <div style={{ fontSize: 10, color: tText('#ff8888'), background: tBack('#3a1a1a'), border: `1px solid ${tLine('#5a2a2a')}`, borderRadius: 3, padding: '4px 6px', marginTop: 4, lineHeight: 1.4 }}>
              ⚠ {saveError}
            </div>
          )}
          <button style={S.saveBtn} onClick={saveTool}>💾 Save Tool</button>
        </div>
      )}
    </div>
  );
}
