import React from 'react';
import ReactDOM from 'react-dom/client';
// Fonts are bundled locally so the demo works on venue Wi-Fi (or none).
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
import App from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
