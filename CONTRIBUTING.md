# Contributing

Bug reports and pull requests are welcome. For a large change, open an issue first so we can agree on it before you write it.

## Set up

```powershell
npm ci
npx install-electron
npm run dev
```

## Tests

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | Types |
| `npm test` | The data layer, on real SQLite files |
| `npm run test:unit` | The main process and editor helpers |
| `npm run test:e2e` | The built app, driven like a person would |

End-to-end tests open real windows and use the clipboard. Leave the PC alone while they run. Every test uses its own temporary folder, never your notes.

`e2e/speed.spec.ts` measures typing and page opening, so it can fail on a busy PC.

## Where things are

| Folder | What is in it |
| --- | --- |
| `src/data` | Pages, blocks, search, databases and backups. No Electron code |
| `src/main` | The Electron main process, the only part that touches the disk |
| `src/renderer` | The window: React and the BlockNote editor |
| `src/shared` | The commands the window may ask for |
| `schema` | The database schema, one file per migration |
| `design` | Colours and sizes. Edit `tokens.json`, then run `python design/build_tokens.py` |

## Rules that protect people's notes

- Never edit a migration that has been released. Add a new one.
- A fix for lost or misplaced typing needs an end-to-end test that checks what was saved on disk.
- The window has no Node access and loads nothing from the web. Keep it that way.
- Text a person sees goes in `src/renderer/src/strings`.
- After changing a dependency, run `npm run notices`.

By contributing you agree that your work is released under GPL-3.0-or-later.
