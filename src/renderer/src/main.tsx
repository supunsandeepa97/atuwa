import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import './styles.css';
import { App } from './App.tsx';
import { Crash } from './components/Crash.tsx';

// While an input method is composing (Sinhala phonetic, Japanese and others), Enter, Escape, Tab and
// the arrows belong to it: they pick or drop the word being made. In text boxes the app's own use of
// those keys (search, rename, close) must not run then. The page editor deals with this itself.
window.addEventListener(
  'keydown',
  (e) => {
    if (e.isComposing && e.key.length > 1 && (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.stopImmediatePropagation();
  },
  true,
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Crash whole>
      <App />
    </Crash>
  </StrictMode>,
);
