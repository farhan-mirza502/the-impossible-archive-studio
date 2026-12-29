import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

/* Bundled latin subsets for lean offline-ready editorial typography */
import '@fontsource/cormorant-garamond/latin-400.css';
import '@fontsource/cormorant-garamond/latin-500.css';
import '@fontsource/cormorant-garamond/latin-600.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';

/* Design system stylesheets (ordered: tokens → base → primitives → shell) */
import '@/design/tokens.css';
import '@/design/base.css';
import '@/design/components.css';
import '@/design/shell.css';

import { App } from '@/app/App';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root mount element (#root) was not found in index.html.');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
