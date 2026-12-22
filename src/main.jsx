import 'leaflet/dist/leaflet.css';
import { createRoot } from 'react-dom/client';
import './components/ChartConfig';
import App from './App.jsx';
import { LanguageProvider } from './i18n/LanguageContext.jsx';
import './index.css';
import { reloadOnceForStaleChunk } from './utils/lazyWithRetry.js';

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadOnceForStaleChunk()) {
      event.preventDefault();
    }
  });
}

createRoot(document.getElementById('root')).render(
  <LanguageProvider>
    <App />
  </LanguageProvider>
);