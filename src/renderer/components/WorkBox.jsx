import React, { useEffect, useState } from 'react';
import { useApp } from '../store/AppContext';
import { stopCalc, useCalc } from '../store/calcJob';
import { tBack, tLine, tText } from '../theme';

export const WORK_BOX = {
  position: 'absolute', bottom: 40, left: '50%', transform: 'translateX(-50%)', width: 300, padding: '9px 14px 11px', textAlign: 'center', zIndex: 20,
  background: tBack('rgba(8,8,28,0.94)'), border: `1px solid ${tLine('#5555cc')}`, borderRadius: 6, color: tText('#ccccee'), fontSize: 13,
};
export const WORK_BAR = { marginTop: 7, height: 6, borderRadius: 3, overflow: 'hidden', background: tLine('#2a2a50') };

/** How far the slow work is, at the bottom of the drawing. Everything else keeps working. */
export default function WorkBox() {
  const { dispatch } = useApp(), calc = useCalc(), [, tick] = useState(0);
  useEffect(() => {
    if (!calc) return undefined;
    const t = setInterval(() => tick(n => n + 1), 250);
    return () => clearInterval(t);
  }, [!calc]); // eslint-disable-line
  const took = calc ? Date.now() - calc.since : 0;
  if (!calc || (calc.pct === null && took < 400)) return null; // most are done before the box could be read
  return (
    <div style={WORK_BOX} data-work-box="1">
      {calc.text}… {calc.pct === null ? `${Math.floor(took / 1000)} s` : `${calc.pct}%`}
      <button onClick={() => stopCalc(dispatch)} style={{ marginLeft: 10, background: 'none', border: `1px solid ${tLine('#3a3a60')}`, borderRadius: 3, color: tText('#aaaacc'), fontSize: 11, padding: '1px 8px', cursor: 'pointer' }}>Cancel</button>
      <div style={WORK_BAR}><div style={{ height: '100%', background: tLine('#5566ff'), ...(calc.pct === null ? { width: '30%', transform: `translateX(${Math.abs((took / 1500) % 2 - 1) * 233}%)`, transition: 'transform 0.25s linear' } : { width: `${calc.pct}%` }) }} /></div>
    </div>
  );
}
