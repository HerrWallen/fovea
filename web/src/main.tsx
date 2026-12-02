import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { isTauriDesktop } from './lib/desktop';
import './palettes.css';
import './styles.css';

if ('serviceWorker' in navigator && import.meta.env.PROD && !isTauriDesktop()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration failed (e.g. non-HTTPS non-localhost) — ignore silently
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
