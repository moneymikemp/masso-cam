import React from 'react';
import { createPortal } from 'react-dom';
import { tBack, tLine, tText } from '../theme';

/** Says the app is working, not stuck, while a big toolpath is calculated. */
export default function WorkBox({ text }) {
  if (!text) return null;
  return createPortal(
    <div style={{ position: 'fixed', top: '45%', left: '50%', transform: 'translate(-50%,-50%)', zIndex: 900, padding: '14px 24px', textAlign: 'center', pointerEvents: 'none',
      background: tBack('rgba(8,8,28,0.96)'), border: `1px solid ${tLine('#5555cc')}`, borderRadius: 8, color: tText('#ccccee'), fontSize: 15, fontFamily: 'system-ui, sans-serif' }}>
      {text}
      <div style={{ marginTop: 5, fontSize: 11, color: tText('#8888aa') }}>Detailed 3D models can take a while.</div>
    </div>, document.body);
}
