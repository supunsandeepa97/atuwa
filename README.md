<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/atuwa-logo-reversed.svg">
    <img src="docs/images/atuwa-logo.svg" alt="Atuwa" width="260">
  </picture>
</p>

<p align="center">A free, open-source notes app that keeps your pages and databases on your own computer.</p>

![Atuwa showing a page with a heading and a checklist](docs/images/page-light.png)

Atuwa (ah-TOO-wah) is named after අටුව, the store where a Sri Lankan household keeps its rice until the next harvest.

- **No account.** Install it and start writing.
- **Works offline.** Your notes are one SQLite file on your PC.
- **No telemetry and no AI.** See [Privacy](#privacy) for the few times it uses the network.

> [!IMPORTANT]
> This is an early release (0.1). It has automated tests, but few people have used it yet. Keep backups of anything you can't afford to lose. Atuwa makes one every day it is open.

## Install

Atuwa runs on 64-bit Windows 10 and 11.

1. Download `Atuwa-Setup-<version>.exe` from [Releases](https://github.com/supunsandeepa97/atuwa/releases).
2. Run it. It installs for your user only and doesn't need administrator rights.

The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC". To check your download first, compare its SHA-256 with the one on the release page:

```powershell
Get-FileHash .\Atuwa-Setup-0.1.0.exe
```

If they match, choose **More info**, then **Run anyway**.

Atuwa doesn't update itself. To update, run the newer installer. If Atuwa is open, the installer closes it first. Your notes stay where they are.

## What it does

**Writing**
- Headings, lists, to-dos, toggles, quotes, callouts, code, tables, columns, equations and a table of contents
- Pictures, video, sound, files and web bookmarks
- `/` to insert, `@` to link a page or a date

**Organising**
- Pages inside pages, with drag and drop, favourites, icons and covers
- Full-text search with filters, find on page, and backlinks
- Tabs, a second window, dark mode and a text size setting
- Trash that keeps deleted pages for 30 days

**Databases**
- Full-page or inline tables, where every row is a page
- Text, number, select, multi-select, status, date, checkbox, link, email, phone, ID, created and edited time columns
- Sorting, filtering and more than one saved view

**Backups**
- A copy every day, restored from Settings with one click
- Optional encrypted copies in [a folder you choose](docs/backup-folder.md): a USB stick, a network drive, or OneDrive, Dropbox or Google Drive for desktop
- Optional encrypted copies straight to [your own Google Drive](docs/google-drive-backup.md)

![An Atuwa database in dark mode](docs/images/database-dark.png)

## Keys worth knowing

| Keys | What they do |
| --- | --- |
| `Ctrl+P` | Search every page |
| `Ctrl+F` | Find on this page |
| `Ctrl+T`, `Ctrl+W`, `Ctrl+Shift+T` | New tab, close tab, open the last closed tab |
| `Alt+Left`, `Alt+Right` | Back and forward |
| `Ctrl+Shift+N` | Quick note |
| `Ctrl+L` | Copy a link to this page; paste it in another page |
| `Ctrl+K` | Make a link from the selected words |
| `Shift+Enter` in a code block | Leave the code block |
| `F6` | Go between the text and the sidebar |
| `Ctrl+\` | Hide or show the sidebar |
| `Ctrl+,` | Settings |

## Known limits

- Windows only. There is no phone app and no sync between computers.
- No import from or export to other apps yet.
- Databases have a table view only: no board, calendar, formulas or relations.
- A video plays in the page if Atuwa can decode it; others open in your video player.
- The interface is in English. You can write and search in other scripts, including Sinhala and Tamil.
- It has not been checked with a screen reader.
- A very long page (about 5,000 blocks) takes one to two seconds to open.

## Where your notes are

`%APPDATA%\Atuwa`, with daily backups in the `backups` folder inside it. Settings, About shows the exact path. Uninstalling the app leaves this folder in place.

Don't move the folder into OneDrive, Dropbox or Google Drive. Syncing a database while it is open can damage it. To keep a copy there, use a [backup folder](docs/backup-folder.md).

## Privacy

Atuwa collects nothing and has no server. It uses the network only when you:

- add a web bookmark: the app reads that page's title, description and picture
- connect Google Drive backup: copies are encrypted on your PC before upload
- click a link: it opens in your browser

Your notes are not encrypted on your own disk. Anyone who can use your Windows account can read them.

## Build it yourself

You need Node.js 24 or newer.

```powershell
npm ci
npx install-electron
npm run dev
```

`npm run dev` keeps its notes in a separate folder (`%APPDATA%\NotesApp-dev`), so it can't touch your real ones. `npm run dist` builds the installer into `dist`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the tests and the layout of the code.

## Licence

[GPL-3.0-or-later](LICENSE). The packages Atuwa is built on are listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). The editor is [BlockNote](https://www.blocknotejs.org/).
