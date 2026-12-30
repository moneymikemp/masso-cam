import React, { useEffect, useState } from 'react';
import { useApp, appUnits } from '../../store/AppContext';
import { buildText, loadFont } from '../../cam/textBox';
import { tBack, tLine, tText } from '../../theme';

const S = {
  box: { position: 'fixed', left: 8, top: 74, width: 236, zIndex: 40, background: tBack('#17172f'), border: `1px solid ${tLine('#4a4a90')}`, borderRadius: 6, padding: 12, color: tText('#ccc'), boxShadow: '0 6px 24px rgba(0,0,0,.6)', maxHeight: 'calc(100vh - 100px)', overflow: 'auto', boxSizing: 'border-box' },
  title: { fontSize: 13, fontWeight: 700, color: tText('#aaaaff'), marginBottom: 8 },
  label: { fontSize: 10, color: tText('#8888bb'), margin: '8px 0 3px' },
  input: { width: '100%', boxSizing: 'border-box', background: tBack('#0d0d20'), border: `1px solid ${tLine('#2a2a50')}`, color: tText('#dde'), borderRadius: 3, padding: '5px 7px', fontSize: 12 },
  row: { display: 'flex', gap: 4 },
  btn: on => ({ flex: 1, padding: '5px 2px', fontSize: 11, borderRadius: 3, cursor: 'pointer', border: `1px solid ${on ? tLine('#6a6aff') : tLine('#2a2a50')}`, background: on ? tBack('#33338a') : tBack('#0d0d20'), color: on ? tText('#fff') : tText('#99b') }),
  info: { fontSize: 11, color: tText('#88aacc'), marginTop: 10, lineHeight: 1.4 },
};
const LAST = 'dmdcam.textBox'; // font and layout of the last text
export const lastTextStyle = () => { try { return JSON.parse(localStorage.getItem(LAST)) || {}; } catch { return {}; } };

function Num({ value, onChange, min }) {
  const [typed, setTyped] = useState(null);
  return <input style={S.input} type="text" inputMode="decimal" value={typed ?? value}
    onFocus={e => { const box = e.target; setTimeout(() => { if (document.activeElement === box) box.select(); }, 0); }}
    onChange={e => { setTyped(e.target.value); const v = parseFloat(e.target.value); if (!isNaN(v) && (min === undefined || v >= min)) onChange(v); }}
    onBlur={() => setTyped(null)} />;
}

// The CAD tab's text editor. The letters on the drawing follow as you type;
// nothing is changed for good until Done.
export default function TextBoxPanel() {
  const { state, dispatch } = useApp();
  const { textEdit } = state;
  const { spec, layer, isNew } = textEdit;
  const inch = appUnits(state) === 'inch', k = inch ? 25.4 : 1, unit = inch ? 'in' : 'mm';
  const show = v => +(v / k).toFixed(inch ? 3 : 2);
  const [fonts, setFonts] = useState(null);
  const [info, setInfo] = useState({});
  const set = changes => dispatch({ type: 'PATCH_TEXT_EDIT', payload: { spec: changes } });

  useEffect(() => {
    let live = true;
    Promise.resolve(window.electron?.listSystemFonts?.()).then(l => { if (live) setFonts(l || []); }, () => { if (live) setFonts([]); });
    return () => { live = false; };
  }, []);

  // A new text with no font yet: a plain one, so typing shows something.
  useEffect(() => {
    if (!fonts?.length || spec.fontPath) return;
    const f = fonts.find(q => /^arial$/i.test(q.family)) || fonts.find(q => /^(times new roman|segoe ui|liberation sans)/i.test(q.family)) || fonts[0];
    set({ fontPath: f.path, fontName: f.family });
  }, [fonts, spec.fontPath]); // eslint-disable-line

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const font = await loadFont(spec.fontPath);
        if (!live) return;
        if (!font) { setInfo(spec.fontPath ? { error: `${spec.fontName || 'That font'} is not on this computer. The letters stay as they are until you pick another font.` } : {}); return; }
        const made = buildText(font, spec, layer);
        dispatch({ type: 'PATCH_TEXT_EDIT', payload: { entities: made.entities } });
        setInfo(made);
      } catch (e) {
        if (live) setInfo({ error: `This font could not be used: ${e.message}. Try another one.` });
      }
    })();
    return () => { live = false; };
  }, [spec, layer, dispatch]);

  const done = () => {
    try { const { fontPath, fontName, fit, height, align, valign, spacing } = spec; localStorage.setItem(LAST, JSON.stringify({ fontPath, fontName, fit, height, align, valign, spacing })); // not the curve: that belongs to one design
      } catch { /* only a convenience */ }
    dispatch({ type: 'COMMIT_TEXT' });
  };
  const cancel = () => dispatch({ type: 'SET_TEXT_EDIT', payload: null });
  const pick = (key, options) => <div style={S.row}>{options.map(([v, label, title]) => <button key={v} title={title} style={S.btn(spec[key] === v)} onClick={() => set({ [key]: v })}>{label}</button>)}</div>;
  const known = fonts?.some(f => f.path === spec.fontPath);

  return (
    <div style={S.box} data-text-panel="1" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } else if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); done(); } }}>
      <div style={S.title}>{isNew ? 'New Text' : 'Edit Text'}</div>
      <textarea style={{ ...S.input, minHeight: 58, resize: 'vertical', fontSize: 14 }} autoFocus rows={2} value={spec.text}
        placeholder="Type here (Enter for a new line)" onChange={e => set({ text: e.target.value })} />
      <div style={S.label}>Font</div>
      <select style={S.input} value={spec.fontPath} onChange={e => set({ fontPath: e.target.value, fontName: fonts.find(f => f.path === e.target.value)?.family || '' })}>
        {!known && <option value={spec.fontPath}>{!fonts ? 'Loading fonts…' : spec.fontName ? `${spec.fontName} (not found)` : 'Select a font…'}</option>}
        {(fonts || []).map(f => <option key={f.path} value={f.path}>{f.family}</option>)}
      </select>
      <div style={S.label}>Size</div>
      {pick('fit', [['fill', 'Fill box', 'As big as fits in the box'], ['stretch', 'Stretch', 'Stretch to the full width and height'], ['height', 'Set height', 'Letters of a set height']])}
      {spec.fit === 'height' && <><div style={S.label}>Capital letter height ({unit})</div><Num value={show(spec.height)} min={0.001} onChange={v => set({ height: v * k })} /></>}
      <div style={S.label}>Curve</div>
      <div style={S.row}>
        <button style={S.btn(!spec.arc)} title="A straight line" onClick={() => set({ arc: 0 })}>Straight</button>
        <button style={S.btn(spec.arc > 0)} title="Over the top, like a rainbow" onClick={() => set({ arc: Math.abs(spec.arc) || 90 })}>⌒ Up</button>
        <button style={S.btn(spec.arc < 0)} title="Round the bottom, like a smile" onClick={() => set({ arc: -Math.abs(spec.arc) || -90 })}>⌣ Down</button>
      </div>
      {!!spec.arc && <>
        <div style={{ ...S.row, alignItems: 'center', marginTop: 5 }}>
          <input type="range" min={5} max={350} value={Math.abs(spec.arc)} style={{ flex: 1, minWidth: 0, accentColor: '#6a6aff' }} title="How far round the circle the text runs"
            onChange={e => set({ arc: Math.sign(spec.arc) * +e.target.value })} />
          <div style={{ width: 52 }}><Num value={+Math.abs(spec.arc).toFixed(1)} min={1} onChange={v => set({ arc: Math.sign(spec.arc) * Math.min(350, v) })} /></div>
          <span style={{ fontSize: 11 }}>°</span>
        </div>
        {spec.fit === 'height' && info.radius > 0 && <>
          <div style={S.label}>Radius, to the middle of the letters ({unit})</div>
          <Num value={show(info.radius)} min={0.01} onChange={v => set({ arc: Math.sign(spec.arc) * Math.max(1, Math.min(350, info.length / Math.max(0.01, v * k - info.letterHeight / 2) * 180 / Math.PI)) })} />
        </>}
      </>}
      <div style={S.label}>Position in the box</div>
      {pick('align', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']])}
      <div style={{ height: 4 }} />
      {pick('valign', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']])}
      <div style={S.label}>Box width × height ({unit})</div>
      <div style={S.row}>
        <Num value={show(spec.w)} min={0.01} onChange={v => set({ w: v * k })} />
        <Num value={show(spec.h)} min={0.01} onChange={v => set({ h: v * k })} />
      </div>
      <div style={S.label}>Extra letter spacing (%)</div>
      <Num value={spec.spacing} onChange={v => set({ spacing: v })} />
      <div style={{ ...S.info, ...(info.error || info.shrunk ? { color: tText('#ffaa77') } : {}) }}>
        {info.error || (info.letterHeight > 0
          ? `Capital letters: ${show(info.letterHeight)} ${unit} tall${info.shrunk ? ', the most that fits' : ''}${info.radius ? `. Curve radius ${show(info.radius)} ${unit}` : ''}`
          : 'Drag the box or its corners on the drawing.')}
      </div>
      <div style={{ ...S.row, marginTop: 12 }}>
        <button style={S.btn(false)} onClick={cancel}>Cancel</button>
        <button style={S.btn(true)} title="Ctrl+Enter, or click outside the box" onClick={done}>Done</button>
      </div>
    </div>
  );
}
