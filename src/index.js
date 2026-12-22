import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './renderer/App';
import { AppProvider } from './renderer/store/AppContext';

// Use the app's own yes/no dialog: Chromium's confirm() breaks text box focus on Windows.
if (window.electron?.confirm) window.confirm = window.electron.confirm;

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <AppProvider>
    <App />
  </AppProvider>
);
