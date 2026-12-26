// Where the Google Drive backup keeps its state, next to notes.db and NOT inside it (D10): a
// restore swaps notes.db, and must not switch Drive backup off or bring back another PC's account.
//
//   gdrive.json         plain: on/off, client ID, email, key state, last upload, last error
//   gdrive-secrets.bin  sealed by the injected Sealer (Electron safeStorage: Windows DPAPI, the Mac keychain, a Linux keyring):
//                       refresh token, client secret, derived backup key. Never plain text,
//                       never in the database, never sent to the window, never logged.
import { noSafeHint, systemName } from '../system.ts';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupKey } from './crypto.ts';

export const STATE_FILE = 'gdrive.json';
export const SECRETS_FILE = 'gdrive-secrets.bin';
/** The same two files for the backup to a folder. */
export const FOLDER_FILES = { state: 'folder-backup.json', secrets: 'folder-backup-secrets.bin' } as const;

/** Seals text so only this user on this computer can open it. */
export interface Sealer {
  available(): boolean;
  seal(text: string): Buffer;
  open(data: Buffer): string;
}

export type KeyState = 'none' | 'needs-set' | 'needs-unlock' | 'ready';

export interface GDriveState {
  /** The backup folder in use (folder backup only). */
  folder: string | null;
  /** Switched on by Connect, off by Disconnect. */
  enabled: boolean;
  clientId: string;
  email: string | null;
  keyState: KeyState;
  /** True after Google refused the refresh token (invalid_grant): no more tries until Connect. */
  needsReconnect: boolean;
  lastUploadAt: string | null;
  /** The local backup's file name that was last uploaded (so a start with nothing new makes no call). */
  lastUploadName: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  /** A random name for this PC, so it only ever removes its own old copies from Drive. */
  deviceId: string | null;
}

export interface GDriveSecrets {
  refreshToken?: string;
  clientSecret?: string;
  key?: BackupKey;
}

export const DEFAULT_STATE: GDriveState = {
  folder: null,
  enabled: false,
  clientId: '',
  email: null,
  keyState: 'none',
  needsReconnect: false,
  lastUploadAt: null,
  lastUploadName: null,
  lastError: null,
  lastErrorAt: null,
  deviceId: null,
};

function writeAtomic(file: string, data: string | Buffer): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

export interface Store {
  readState(): GDriveState;
  writeState(patch: Partial<GDriveState>): GDriveState;
  readSecrets(): GDriveSecrets;
  /** `undefined` in the patch removes that secret. */
  writeSecrets(patch: { [K in keyof GDriveSecrets]?: GDriveSecrets[K] | undefined }): void;
}

export function createStore(dataDir: string, sealer: Sealer, names: { state: string; secrets: string } = { state: STATE_FILE, secrets: SECRETS_FILE }): Store {
  const stateFile = join(dataDir, names.state);
  const secretsFile = join(dataDir, names.secrets);
  let secrets: GDriveSecrets | null = null;

  const readState = (): GDriveState => {
    if (!existsSync(stateFile)) return { ...DEFAULT_STATE };
    try {
      const raw = JSON.parse(readFileSync(stateFile, 'utf8')) as Partial<GDriveState>;
      return { ...DEFAULT_STATE, ...raw };
    } catch {
      return { ...DEFAULT_STATE };
    }
  };

  const writeState = (patch: Partial<GDriveState>): GDriveState => {
    const next = { ...readState(), ...patch };
    writeAtomic(stateFile, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  };

  const readSecrets = (): GDriveSecrets => {
    if (secrets) return { ...secrets };
    if (!existsSync(secretsFile)) {
      secrets = {};
      return {};
    }
    try {
      secrets = JSON.parse(sealer.open(readFileSync(secretsFile))) as GDriveSecrets;
    } catch {
      // sealed by another Windows user or PC: as good as not connected
      secrets = {};
    }
    return { ...secrets };
  };

  const writeSecrets = (patch: { [K in keyof GDriveSecrets]?: GDriveSecrets[K] | undefined }): void => {
    const next: Record<string, unknown> = { ...readSecrets() };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    if (Object.keys(next).length === 0) {
      rmSync(secretsFile, { force: true });
    } else {
      if (!sealer.available()) throw new Error(`${systemName()} cannot protect the sign-in on this computer, so it is not kept.${noSafeHint()}`);
      writeAtomic(secretsFile, sealer.seal(JSON.stringify(next)));
    }
    secrets = next as GDriveSecrets;
  };

  return { readState, writeState, readSecrets, writeSecrets };
}
