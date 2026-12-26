// The menu bar, on a Mac only. There, copy, paste, undo, hide and quit work through the menu bar, so
// an app without one loses them. Keys the window handles itself (Command+W closes a tab) are left out.
import type { MenuItemConstructorOptions } from 'electron';

export function macMenu(openSettings: () => void): MenuItemConstructorOptions[] {
  const line: MenuItemConstructorOptions = { type: 'separator' };
  return [
    {
      label: 'Atuwa',
      submenu: [
        { role: 'about', label: 'About Atuwa' },
        line,
        { label: 'Settings…', accelerator: 'Command+,', click: openSettings },
        line,
        { role: 'services' },
        line,
        { role: 'hide', label: 'Hide Atuwa' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        line,
        { role: 'quit', label: 'Quit Atuwa' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, line,
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' },
      ],
    },
    { label: 'Window', role: 'window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }, line, { role: 'front' }] },
  ];
}
