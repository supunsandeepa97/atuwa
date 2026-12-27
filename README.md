<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/atuwa-logo-reversed.svg">
    <img src="docs/images/atuwa-logo.svg" alt="Atuwa" width="260">
  </picture>
</p>

<p align="center">A free, open-source notes app for Windows, Mac and Linux that keeps your pages and databases on your own computer.</p>

![Atuwa showing a page with a heading and a checklist](docs/images/page-light.png)

Atuwa (ah-TOO-wah) is named after අටුව, the store where a Sri Lankan household keeps its rice until the next harvest.

- **No account.** Install it and start writing.
- **Works offline.** Your notes are one SQLite file on your computer.
- **No telemetry and no AI.** See [Privacy](#privacy) for the few times it uses the network.

> [!IMPORTANT]
> This is an early release (0.2). It has automated tests, but few people have used it yet. Keep backups of anything you can't afford to lose. Atuwa makes one every day it is open.

## Install

Get the file for your computer from [Releases](https://github.com/supunsandeepa97/atuwa/releases/latest).

| Your computer | File |
| --- | --- |
| Windows 10 or 11, 64-bit | `Atuwa-Setup-<version>.exe` |
| Mac with an Apple chip (M1 or newer) | `Atuwa-<version>-mac-apple-silicon.dmg` |
| Mac with an Intel chip | `Atuwa-<version>-mac-intel.dmg` |
| Ubuntu, Debian, Linux Mint, 64-bit | `Atuwa-<version>-linux-amd64.deb` |
| Fedora, 64-bit | `Atuwa-<version>-linux-x86_64.rpm` |

The files are not signed with a paid Windows or Apple certificate yet, so Windows and macOS warn about them. To be sure your download is the right one, compare its SHA-256 with `SHA256SUMS.txt` on the release page.

**Windows.** Check the file with `Get-FileHash .\Atuwa-Setup-<version>.exe`, then run it. If SmartScreen says "Windows protected your PC", choose **More info**, then **Run anyway**. It installs for your user only and doesn't need administrator rights.

**Mac.** Check the file with `shasum -a 256` and its name, open it and drag Atuwa to **Applications**. The first time, macOS says it could not verify Atuwa. Click **Done**, open **System Settings**, **Privacy & Security**, scroll down and click **Open Anyway**. The Mac needs macOS 13 or newer.

**Linux.** Check the file with `sha256sum` and its name, then install it:

```sh
sudo apt install ./Atuwa-*-linux-amd64.deb     # Ubuntu, Debian, Mint
sudo dnf install ./Atuwa-*-linux-x86_64.rpm    # Fedora
```

Atuwa tells you when a newer version is out, but doesn't update itself. To update, install the newer version over the old one; on a Mac or Linux, quit Atuwa first. Your notes stay where they are. An older version can't open notes that a newer one has changed: 0.2 refuses notes opened with 0.3.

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
- Page history: look at older versions of a page and put one back

**In and out**
- Import a Notion export ("Markdown & CSV") or a folder of Markdown files
- Export one page or all of them as Markdown, HTML or PDF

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

On a Mac, use `Command` where the table says `Ctrl`.

| Keys | What they do |
| --- | --- |
| `Ctrl+P` | Search every page |
| `Ctrl+F` | Find on this page |
| `Ctrl+T`, `Ctrl+W`, `Ctrl+Shift+T` | New tab, close tab, open the last closed tab |
| `Alt+Left`, `Alt+Right` | Back and forward (`Command+[` and `Command+]` on a Mac) |
| `Ctrl+Shift+N` | Quick note |
| `Ctrl+L` | Copy a link to this page; paste it in another page |
| `Ctrl+K` | Make a link from the selected words |
| `Shift+Enter` in a code block | Leave the code block |
| `F6` | Go between the text and the sidebar |
| `Ctrl+\` | Hide or show the sidebar |
| `Ctrl+,` | Settings |

## Known limits

- There is no phone app and no sync between computers.
- Import keeps text, lists, tables, pictures, links and databases. Database views, formulas, relations and comments from Notion don't come along, and pictures that are only on the web stay links.
- Databases have a table view only: no board, calendar, formulas or relations.
- A video plays in the page if Atuwa can decode it; others open in your video player.
- The interface is in English. You can write and search in other scripts, including Sinhala and Tamil.
- It has not been checked with a screen reader.
- The Mac and Linux versions are new. Automatic tests run on both, but few people have used them.
- On Linux, the encrypted backups need a password store: GNOME Keyring or KWallet.
- A very long page (about 5,000 blocks) takes one to two seconds to open.

## Where your notes are

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\Atuwa` |
| Mac | `~/Library/Application Support/Atuwa` |
| Linux | `~/.config/Atuwa` |

Daily backups are in the `backups` folder inside it. Settings, About shows the exact path. Uninstalling the app leaves this folder in place.

Don't move the folder into OneDrive, Dropbox or Google Drive. Syncing a database while it is open can damage it. To keep a copy there, use a [backup folder](docs/backup-folder.md).

## Privacy

Atuwa collects nothing and has no server. It uses the network only to:

- look for a newer version: once a day it asks GitHub which release is the newest. Nothing about you or your notes is sent, though GitHub sees your internet address, as with any website. You can switch this off in Settings, About
- add a web bookmark: the app reads that page's title, description and picture
- back up to Google Drive, if you connect it: copies are encrypted on your computer before upload
- open a link you click: it opens in your browser

Your notes are not encrypted on your own disk. Anyone who can use your account on the computer can read them.

## Build it yourself

You need Node.js 24 or newer.

```sh
npm ci
npx install-electron
npm run dev
```

`npm run dev` keeps its notes in a separate folder (`NotesApp-dev`), so it can't touch your real ones. `npm run dist` builds the Windows installer into `dist`; `npm run dist:mac` and `npm run dist:linux` build the others, each on its own system.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the tests and the layout of the code.

## Licence

[GPL-3.0-or-later](LICENSE). The packages Atuwa is built on are listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). The editor is [BlockNote](https://www.blocknotejs.org/).
