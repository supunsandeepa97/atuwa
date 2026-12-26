# Backups outside your PC

Atuwa makes a backup on your PC every day. That does not help if the PC is lost or its disk fails, so keep a second copy somewhere else. **Settings** (Ctrl+, or Command+,), **Backups** has two ways to do it.

| Way | Setup | Good for |
| --- | --- | --- |
| **Backup folder** | About a minute | Almost everyone |
| [Google Drive, advanced](google-drive-backup.md) | About 10 minutes in Google Cloud | Google Drive without Google's desktop app |

You can use both at the same time.

## Which folder

- **OneDrive, Dropbox or Google Drive for desktop:** pick a folder that the service keeps in sync. It uploads the copies for you. On Windows, Google Drive for desktop usually appears as drive `G:`; pick a folder in **My Drive**.
- **USB stick or external disk:** leave it plugged in, or plug it in now and then. A missed copy is made within an hour, at the next start, or when you click **Back up now**.
- **Network drive or NAS:** pick a folder you can write to.

A second folder on the same disk does not protect you if that disk fails.

Pick this folder only for backups. Atuwa's own notes folder must stay where it is, because syncing a database while it is open can damage it.

## Set it up

1. In **Settings**, **Backups**, **Backup folder**, click **Choose a folder…** and pick one. Atuwa makes a folder called `Atuwa backup` inside it.
2. Set a passphrase of at least 8 characters.

> ⚠️ **Write the passphrase down somewhere safe.** The copies are encrypted, and nobody can open them without it. Your notes on this PC are not affected.

After each daily backup, Atuwa puts an encrypted copy in the folder, with your attached files. It keeps the newest 14 copies from each PC. **Back up now** makes one at once.

If the folder cannot be reached, Settings says so. Atuwa tries again after 15 minutes, then every hour, and at the next start.

With a cloud service, check now and then that its own icon says it has finished uploading. Atuwa can only see that the copy is in the folder.

## Get your notes back

1. Install Atuwa on the new PC. With a cloud service, wait until it has brought the folder down.
2. In **Settings**, **Backups**, **Backup folder**, choose the same folder.
3. Type your passphrase and click **Unlock**.
4. Click **Restore from the folder**, then **Restore** next to the copy you want.

Atuwa makes a safety copy of what is on that PC first.

## If something goes wrong

| Atuwa says | What to do |
| --- | --- |
| The backup folder cannot be reached | Plug the stick in or connect to the network. If its drive letter changed, click **Change folder…** and pick it again. |
| The backup folder is full | Make room there. |
| Windows, macOS or Linux does not let Atuwa write in the backup folder | Pick a folder you can save files in. If Windows' "Controlled folder access" is on, allow Atuwa there. On a Mac, look in **System Settings**, **Privacy & Security**, **Files and Folders**. |
| That passphrase does not open the backups in this folder | Type the passphrase you set the first time. Capitals matter. |

The same copies open on Windows, Mac and Linux.

This is a backup, not sync. Two PCs can use the same folder safely, but restoring a copy replaces the notes on that PC and does not mix them.
