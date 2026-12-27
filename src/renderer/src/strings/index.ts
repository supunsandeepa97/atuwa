// Every label a person sees in the window comes from here, so another language (Sinhala, Tamil)
// can be added later as one more set of the same shape. English is the only set today.
//
// - shell.ts: the window, sidebar, search and page frame (M0 parts)
// - editor.ts: the block editor, its menus and the dictionary handed to BlockNote
import { shellEn } from './shell.ts';
import { editorEn } from './editor.ts';
import { desktopEn } from './desktop.ts';
import { exchangeEn } from './exchange.ts';
import { databasesEn } from './databases.ts';
import { folderBackupEn, gdriveEn } from './gdrive.ts';

export const strings = {
  shell: shellEn,
  editor: editorEn,
  desktop: desktopEn,
  db: databasesEn,
  exchange: exchangeEn,
  gdrive: gdriveEn,
  folderBackup: folderBackupEn,
};

export type Strings = typeof strings;

/** Short alias used in components: `t.shell.sidebar.newPage`. */
export const t = strings;
