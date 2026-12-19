import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { initInternalVisit } from './lib/analytics';
import { INTERNAL_HASH } from '../shared/analyticsPrivacy';

initInternalVisit();
window.addEventListener('hashchange', () => {
  if (window.location.hash === INTERNAL_HASH) window.location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
