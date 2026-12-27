import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';

// The window's content security policy, written into index.html as a <meta> tag.
// Built app: scripts only from the app's own files, no network at all.
// Dev server: Vite's hot reload needs an inline script and a websocket, nothing else is loosened.
// style-src allows inline styles because the editor positions its menus with style attributes.
function contentSecurityPolicy(): Plugin {
  let dev = false;
  return {
    name: 'notesapp-csp',
    configResolved(config) {
      dev = config.command === 'serve';
    },
    transformIndexHtml(html) {
      const policy = [
        "default-src 'none'",
        dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: notesfile:",
        "font-src 'self' data:",
        // M4: the built-in players read stored sound and video from our own address; nothing from the web
        'media-src notesfile:',
        dev ? "connect-src 'self' ws:" : "connect-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');
      return html.replace('<!--csp-->', `<meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    },
  };
}

export default defineConfig({
  main: {
    // the packages the main process uses are built in: the installed app carries no node_modules
    build: { externalizeDeps: false, rollupOptions: { external: ['electron', /^node:/] } },
  },
  preload: {
    build: {
      // A sandboxed preload cannot be an ES module and cannot load other files: one CommonJS file.
      externalizeDeps: false,
      rollupOptions: {
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss(), contentSecurityPolicy()],
    server: {
      fs: { allow: [resolve(import.meta.dirname)] }, // design tokens live in design/
    },
  },
});
