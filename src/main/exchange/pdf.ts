// Turns an exported HTML file into a PDF with a window nobody sees. The page is treated as if a
// stranger wrote it: no scripts, no bridge to the app, and nothing but local pictures is loaded.
import { BrowserWindow, session } from 'electron';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DataError } from '../../data/errors.ts';

const TIMEOUT_MS = 5 * 60_000;

export async function makePdf(html: string, pdf: string): Promise<void> {
  const own = session.fromPartition('atuwa-pdf', { cache: false }); // not kept on disk
  own.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(file|data):/i.test(details.url) }));
  own.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { session: own, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new DataError('invalid', 'Making the PDF took too long. Export fewer pages at a time.')), TIMEOUT_MS);
    });
    const made = (async (): Promise<Buffer> => {
      await win.loadURL(pathToFileURL(html).toString());
      return win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 }, generateDocumentOutline: true, generateTaggedPDF: true });
    })();
    made.catch(() => undefined); // after a timeout nobody waits for it
    writeFileSync(pdf, await Promise.race([made, late]));
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
}
