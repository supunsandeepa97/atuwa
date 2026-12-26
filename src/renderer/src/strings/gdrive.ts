// Labels for the two backup places in Settings, Backups: Google Drive and a folder.
import { SYSTEM, systemName } from '../lib/platform.ts';

/** Only Linux can lack a safe place for passwords. */
const HINT = SYSTEM === 'linux' ? ' Install GNOME Keyring or KWallet, then sign in to the computer again.' : '';

export const gdriveEn = {
  heading: 'Google Drive (advanced)',
  off: 'Off. Nothing leaves this computer.',
  intro:
    'Keeps an encrypted copy of your notes in your own Google Drive, in a hidden folder only this app can see. It uploads after the daily backup and keeps the newest 14 copies there.',
  setupHelp:
    'This needs about 10 minutes of setup. With Google Drive for desktop on this computer, a backup folder inside it does the same without any setup. Otherwise you need a client ID and client secret from your own Google Cloud project. The steps are in docs/google-drive-backup.md in the project on GitHub.',
  clientId: 'Client ID',
  clientSecret: 'Client secret',
  clientSecretKept: 'Client secret (saved; leave empty to keep it)',
  save: 'Save',
  saved: 'Saved.',
  connect: 'Connect',
  connecting: 'Finish signing in in your browser…',
  cancel: 'Cancel',
  disconnect: 'Disconnect',
  disconnectTitle: 'Disconnect Google Drive?',
  disconnectBody:
    'Automatic upload stops, and this computer forgets the Google sign-in and the backup key. The copies already in Google Drive stay there, so you can connect again later or restore them on another computer.',
  disconnectButton: 'Disconnect',
  connectedAs: (email: string) => `Connected as ${email}`,
  connectedNoEmail: 'Connected',
  autoOn: 'Automatic upload: on, after the daily backup.',
  autoWaiting: 'Automatic upload starts once the backup passphrase is set.',
  testServer: 'Test server (not Google)',
  lastUpload: (when: string) => `Last upload: ${when}`,
  never: 'Last upload: none yet',
  lastError: (message: string, when: string) => `Last problem (${when}): ${message}`,
  reconnect: 'Google asks you to sign in again. Press Connect.',
  unavailable: `${systemName} cannot protect a Google sign-in on this computer, so Google Drive backup cannot be switched on.${HINT}`,
  // passphrase
  setTitle: 'Set a backup passphrase',
  setBody:
    'Everything is encrypted on this computer before it goes to Google Drive. Google cannot read it.',
  warning:
    'If you forget this passphrase, nobody can open the copies in Google Drive: not you, not Google, not the app’s maker. Your notes on this computer are not affected. Write it down somewhere safe.',
  passphrase: 'Passphrase (at least 8 characters)',
  repeat: 'Type it again',
  mismatch: 'The two passphrases are not the same.',
  tooShort: 'The passphrase must be at least 8 characters.',
  setButton: 'Set passphrase',
  unlockTitle: 'Type your backup passphrase',
  unlockBody: 'This Google Drive already holds Atuwa backups. Type the passphrase they were made with.',
  unlockField: 'Passphrase',
  unlockButton: 'Unlock',
  // actions and the cloud list
  backUpNow: 'Back up now',
  uploading: 'Uploading…',
  uploaded: 'Uploaded to Google Drive.',
  uploadedWithout: 'Uploaded to Google Drive, without the latest changes on the open page: they could not be saved yet.',
  checking: 'Working…',
  restoreFromDrive: 'Restore from Drive',
  hideList: 'Hide the list',
  loading: 'Loading the copies…',
  noCopies: 'No copies in Google Drive yet.',
  listLabel: 'Copies in Google Drive',
  restore: 'Restore',
  restoring: 'Downloading and checking…',
  confirmTitle: 'Restore this copy from Google Drive?',
  confirmBody: (when: string) =>
    `All pages will be put back as they were on ${when}. A fresh backup of everything as it is now is made on this computer first, so nothing is lost.`,
  confirmButton: 'Restore from Drive',
  failed: (message: string) => `The copy could not be restored. Your current pages are unchanged. (${message})`,
};

export const folderBackupEn = {
  ...gdriveEn,
  heading: 'Backup folder',
  off: 'Off. Choose a folder to keep a second copy of your notes there.',
  intro:
    'Use a USB stick, a network drive, or a folder that OneDrive, Dropbox or Google Drive for desktop keeps in sync. After the daily backup, Atuwa puts an encrypted copy there and keeps the newest 14.',
  setupHelp: 'On a new computer, choose the same folder and type your passphrase to get everything back.',
  connect: 'Choose a folder…',
  change: 'Change folder…',
  disconnect: 'Stop using it',
  disconnectTitle: 'Stop using this backup folder?',
  disconnectBody:
    'Automatic copies stop, and this computer forgets the backup key. The copies already in the folder stay there. To use them again, choose the folder and type your passphrase.',
  disconnectButton: 'Stop using it',
  connectedAs: (folder: string) => `Folder: ${folder}`,
  autoOn: 'Automatic copy: on, after the daily backup.',
  autoWaiting: 'Automatic copies start once the backup passphrase is set.',
  lastUpload: (when: string) => `Last copy: ${when}`,
  never: 'Last copy: none yet',
  unavailable: `${systemName} cannot protect the backup key on this computer, so a backup folder cannot be used.${HINT}`,
  setBody: 'Everything is encrypted on this computer before it goes to the folder, so a lost USB stick or your cloud service cannot show your notes.',
  warning:
    'If you forget this passphrase, nobody can open the copies in the folder: not you, not the app’s maker. Your notes on this computer are not affected. Write it down somewhere safe.',
  unlockBody: 'This folder already holds Atuwa backups. Type the passphrase they were made with.',
  uploading: 'Copying…',
  uploaded: 'Copied to the backup folder.',
  uploadedWithout: 'Copied to the backup folder, without the latest changes on the open page: they could not be saved yet.',
  restoreFromDrive: 'Restore from the folder',
  noCopies: 'No copies in this folder yet.',
  listLabel: 'Copies in the backup folder',
  restoring: 'Reading and checking…',
  confirmTitle: 'Restore this copy from the backup folder?',
  confirmButton: 'Restore this copy',
};
