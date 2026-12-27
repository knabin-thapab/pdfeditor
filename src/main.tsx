import { createRoot } from 'react-dom/client';
import '@fontsource/noto-sans-devanagari/devanagari-400.css';
import '@fontsource/noto-sans-devanagari/devanagari-700.css';
import App from './App.tsx';
import './index.css';

// Register offline-first Service Worker when supported
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration may fail in unsupported contexts; local IndexedDB still works.
    });
  });
}

createRoot(document.getElementById('root')!).render(<App />);
