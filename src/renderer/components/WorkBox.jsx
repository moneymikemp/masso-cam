import React from 'react';
import { cancelCalc, useCalc } from '../store/calcJob';
import { tBack, tLine, tText } from '../theme';

export const WORK_BOX = {
  position: 'absolute', bottom: 40, left: '50%', transform: 'translateX(-50%)', width: 300, padding: '9px 14px 11px', textAlign: 'center', zIndex: 20,
  background: tBack('rgba(8,8,28,0.94)'), border: `1px solid ${tLine('#5555cc')}`, borderRadius: 6, color: tText('#ccccee'), fontSize: 13,
};
export const WORK_BAR = { marginTop: 7, height: 6, borderRadius: 3, overflow: 'hidden', background: tLine('#2a2a50') };

/** How far a 3D carving is, at the bottom of the drawing. Everything else keeps working. */
export default function WorkBox() {
  const calc = useCalc();
  if (!calc) return null;
  return (
    <div style={WORK_BOX} data-work-box="1">
      {calc.text}… {calc.pct}%
      <button onClick={cancelCalc} style={{ marginLeft: 10, background: 'none', border: `1px solid ${tLine('#3a3a60')}`, borderRadius: 3, color: tText('#aaaacc'), fontSize: 11, padding: '1px 8px', cursor: 'pointer' }}>Cancel</button>
      <div style={WORK_BAR}><div style={{ width: `${calc.pct}%`, height: '100%', background: tLine('#5566ff') }} /></div>
    </div>
  );
}
