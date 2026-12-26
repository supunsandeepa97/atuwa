// Settings, Backups, "Google Drive": optional encrypted backup to the user's own Google Drive.
// Off until Connect. The window never talks to Google: every call goes through the main process
// (gdrive.* commands).
import { useEffect, useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { GDriveCopy, GDriveStatus } from '../../../shared/api.ts';
import { call, onEvent } from '../lib/bridge.ts';
import { saveOpenPage, saveSession } from '../state/app.ts';
import { t } from '../strings/index.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const buttonClass = 'h-(--tk-control-md) w-fit rounded-md border border-border-input bg-bg px-3 text-sm text-fg hover:bg-surface-hover disabled:text-disabled';
const inputClass = 'h-(--tk-control-md) w-full max-w-md rounded-md border border-border-input bg-bg px-2 text-sm text-fg outline-none placeholder:text-faint focus-visible:border-accent';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-faint">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

export function GoogleDriveSection() {
  const s = t.gdrive;
  const [st, setSt] = useState<GDriveStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const refresh = async (): Promise<void> => {
    try {
      setSt(await call('gdrive.status'));
    } catch (err) {
      setError(errText(err));
    }
  };
  useEffect(() => {
    void refresh();
    return onEvent('gdrive.changed', () => void refresh());
  }, []);

  /** Runs one action: plain words on failure, the new status after. */
  const act = async (fn: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setWorking(true);
    setError(null);
    setMessage(null);
    try {
      await fn();
      if (done) setMessage(done);
      return true;
    } catch (err) {
      setError(errText(err));
      return false;
    } finally {
      setWorking(false);
      await refresh();
    }
  };

  if (st === null) return null;
  const busy = working || st.busy !== null;

  return (
    <section className="flex flex-col gap-3 border-b border-border py-4 last:border-b-0" data-testid="gdrive-section" aria-labelledby="gdrive-heading">
      <h4 id="gdrive-heading" className="m-0 text-sm font-semibold text-fg">
        {s.heading}
        {st.testServer ? <span className="ms-2 text-xs font-normal text-warning">{s.testServer}</span> : null}
      </h4>
      {!st.available ? <p className="text-sm text-muted">{s.unavailable}</p> : st.connected ? <Connected st={st} busy={busy} act={act} /> : <NotConnected st={st} busy={busy} act={act} />}
      {message !== null ? (
        <p role="status" data-testid="gdrive-message" className="text-sm text-muted">
          {message}
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" data-testid="gdrive-error" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}

type Act = (fn: () => Promise<unknown>, done?: string) => Promise<boolean>;

function NotConnected({ st, busy, act }: { st: GDriveStatus; busy: boolean; act: Act }) {
  const s = t.gdrive;
  const [clientId, setClientId] = useState(st.clientId);
  const [secret, setSecret] = useState('');
  const dirty = clientId.trim() !== st.clientId || secret.trim() !== '';

  const save = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    const ok = await act(() => call('gdrive.configure', { clientId, clientSecret: secret }), s.saved);
    if (ok) setSecret('');
  };
  const connect = async (): Promise<void> => {
    if (dirty) {
      const ok = await act(() => call('gdrive.configure', { clientId, clientSecret: secret }));
      if (!ok) return;
      setSecret('');
    }
    await act(() => call('gdrive.connect'));
  };

  return (
    <>
      <p className="text-sm text-fg" data-testid="gdrive-off">
        {st.needsReconnect ? s.reconnect : s.off}
      </p>
      <p className="text-sm text-muted">{s.intro}</p>
      <p className="text-xs text-faint">{s.setupHelp}</p>
      <form className="flex flex-col gap-3" onSubmit={(e) => void save(e)}>
        <Field label={s.clientId}>
          {(id) => (
            <input id={id} data-testid="gdrive-client-id" className={inputClass} value={clientId} spellCheck={false} autoComplete="off" disabled={busy} onChange={(e) => setClientId(e.target.value)} />
          )}
        </Field>
        <Field label={st.hasClientSecret ? s.clientSecretKept : s.clientSecret}>
          {(id) => (
            <input
              id={id}
              data-testid="gdrive-client-secret"
              type="password"
              className={inputClass}
              value={secret}
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
              onChange={(e) => setSecret(e.target.value)}
            />
          )}
        </Field>
        <div className="flex items-center gap-2">
          <button type="submit" className={buttonClass} data-testid="gdrive-save" disabled={busy || !dirty || clientId.trim() === ''}>
            {s.save}
          </button>
          {st.busy === 'connecting' ? (
            <>
              <span className="text-sm text-muted" data-testid="gdrive-connecting">
                {s.connecting}
              </span>
              <button type="button" className={buttonClass} data-testid="gdrive-cancel" onClick={() => void call('gdrive.cancelConnect')}>
                {s.cancel}
              </button>
            </>
          ) : (
            <button type="button" className={buttonClass} data-testid="gdrive-connect" disabled={busy || clientId.trim() === ''} onClick={() => void connect()}>
              {s.connect}
            </button>
          )}
        </div>
      </form>
    </>
  );
}

function Connected({ st, busy, act }: { st: GDriveStatus; busy: boolean; act: Act }) {
  const s = t.gdrive;
  const [confirmOff, setConfirmOff] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <p className="m-0 flex-1 text-sm text-fg" data-testid="gdrive-account">
          {st.email ? s.connectedAs(st.email) : s.connectedNoEmail}
        </p>
        <button type="button" className={buttonClass} data-testid="gdrive-disconnect" disabled={busy} onClick={() => setConfirmOff(true)}>
          {s.disconnect}
        </button>
      </div>
      {st.needsReconnect ? <ReconnectRow busy={busy} act={act} /> : null}
      {st.keyState === 'needs-set' ? <SetPassphrase busy={busy} act={act} /> : null}
      {st.keyState === 'needs-unlock' ? <Unlock busy={busy} act={act} /> : null}
      {st.keyState === 'ready' && !st.needsReconnect ? <Ready st={st} busy={busy} act={act} /> : null}
      {st.keyState !== 'ready' ? <p className="text-xs text-faint">{s.autoWaiting}</p> : null}
      {st.lastError !== null ? (
        <p className="text-sm text-danger" data-testid="gdrive-last-error">
          {s.lastError(st.lastError, st.lastErrorAt ? formatWhen(st.lastErrorAt) : '')}
        </p>
      ) : null}
      {confirmOff ? (
        <ConfirmDialog
          title={s.disconnectTitle}
          body={s.disconnectBody}
          confirmLabel={s.disconnectButton}
          onConfirm={() => {
            setConfirmOff(false);
            void act(() => call('gdrive.disconnect'));
          }}
          onCancel={() => setConfirmOff(false)}
        />
      ) : null}
    </>
  );
}

function ReconnectRow({ busy, act }: { busy: boolean; act: Act }) {
  const s = t.gdrive;
  return (
    <div className="flex items-center gap-3">
      <p className="m-0 flex-1 text-sm text-danger">{s.reconnect}</p>
      <button type="button" className={buttonClass} data-testid="gdrive-reconnect" disabled={busy} onClick={() => void act(() => call('gdrive.connect'))}>
        {s.connect}
      </button>
    </div>
  );
}

function SetPassphrase({ busy, act }: { busy: boolean; act: Act }) {
  const s = t.gdrive;
  const [one, setOne] = useState('');
  const [two, setTwo] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (one.length < 8) return setProblem(s.tooShort);
    if (one !== two) return setProblem(s.mismatch);
    setProblem(null);
    const ok = await act(() => call('gdrive.setPassphrase', { passphrase: one }));
    if (ok) {
      setOne('');
      setTwo('');
    }
  };
  return (
    <form className="flex flex-col gap-3 rounded-md border border-border bg-surface p-3" data-testid="gdrive-set-form" onSubmit={(e) => void submit(e)}>
      <p className="m-0 text-sm font-semibold text-fg">{s.setTitle}</p>
      <p className="m-0 text-sm text-muted">{s.setBody}</p>
      <p className="m-0 text-sm text-warning" data-testid="gdrive-warning">
        {s.warning}
      </p>
      <Field label={s.passphrase}>
        {(id) => <input id={id} type="password" data-testid="gdrive-passphrase" className={inputClass} autoComplete="new-password" disabled={busy} value={one} onChange={(e) => setOne(e.target.value)} />}
      </Field>
      <Field label={s.repeat}>
        {(id) => <input id={id} type="password" data-testid="gdrive-passphrase2" className={inputClass} autoComplete="new-password" disabled={busy} value={two} onChange={(e) => setTwo(e.target.value)} />}
      </Field>
      {problem !== null ? (
        <p role="alert" className="m-0 text-sm text-danger" data-testid="gdrive-passphrase-problem">
          {problem}
        </p>
      ) : null}
      <button type="submit" className={buttonClass} data-testid="gdrive-set-passphrase" disabled={busy}>
        {busy ? s.checking : s.setButton}
      </button>
    </form>
  );
}

function Unlock({ busy, act }: { busy: boolean; act: Act }) {
  const s = t.gdrive;
  const [pass, setPass] = useState('');
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const ok = await act(() => call('gdrive.unlock', { passphrase: pass }));
    if (ok) setPass('');
  };
  return (
    <form className="flex flex-col gap-3 rounded-md border border-border bg-surface p-3" data-testid="gdrive-unlock-form" onSubmit={(e) => void submit(e)}>
      <p className="m-0 text-sm font-semibold text-fg">{s.unlockTitle}</p>
      <p className="m-0 text-sm text-muted">{s.unlockBody}</p>
      <Field label={s.unlockField}>
        {(id) => <input id={id} type="password" data-testid="gdrive-unlock-input" className={inputClass} autoComplete="current-password" disabled={busy} value={pass} onChange={(e) => setPass(e.target.value)} />}
      </Field>
      <button type="submit" className={buttonClass} data-testid="gdrive-unlock" disabled={busy || pass === ''}>
        {busy ? s.checking : s.unlockButton}
      </button>
    </form>
  );
}

function Ready({ st, busy, act }: { st: GDriveStatus; busy: boolean; act: Act }) {
  const s = t.gdrive;
  const [copies, setCopies] = useState<GDriveCopy[] | null>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<GDriveCopy | null>(null);

  const loadCopies = async (): Promise<void> => {
    setCopies(null);
    await act(async () => setCopies(await call('gdrive.list')));
  };
  const toggleList = async (): Promise<void> => {
    if (open) return setOpen(false);
    setOpen(true);
    await loadCopies();
  };
  const backUp = async (): Promise<void> => {
    const whole = await saveOpenPage();
    const ok = await act(() => call('gdrive.backupNow'), whole ? s.uploaded : s.uploadedWithout);
    if (ok && open) await loadCopies();
  };
  const restore = async (copy: GDriveCopy): Promise<void> => {
    setConfirm(null);
    // on success the main process reloads the window
    await act(async () => {
      if (!(await saveOpenPage())) throw new Error(t.desktop.settings.unsavedFirst);
      await saveSession();
      try {
        await call('gdrive.restore', { fileId: copy.id });
      } catch (err) {
        throw new Error(s.failed(errText(err)));
      }
    });
  };

  return (
    <>
      <p className="m-0 text-sm text-muted">{s.autoOn}</p>
      <p className="m-0 text-sm text-muted" data-testid="gdrive-last-upload">
        {st.lastUploadAt ? s.lastUpload(formatWhen(st.lastUploadAt)) : s.never}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass} data-testid="gdrive-backup-now" disabled={busy} onClick={() => void backUp()}>
          {st.busy === 'uploading' ? s.uploading : s.backUpNow}
        </button>
        <button type="button" className={buttonClass} data-testid="gdrive-show-copies" aria-expanded={open} disabled={busy && !open} onClick={() => void toggleList()}>
          {open ? s.hideList : s.restoreFromDrive}
        </button>
        {st.busy === 'restoring' ? <span className="text-sm text-muted">{s.restoring}</span> : null}
      </div>
      {open ? (
        <div className="flex flex-col gap-1">
          {copies === null ? <p className="m-0 text-sm text-muted">{s.loading}</p> : null}
          {copies !== null && copies.length === 0 ? <p className="m-0 text-sm text-muted">{s.noCopies}</p> : null}
          <ul aria-label={s.listLabel} data-testid="gdrive-copies" className="m-0 flex list-none flex-col p-0">
            {(copies ?? []).map((c) => (
              <li key={c.id} data-testid="gdrive-copy-row" data-id={c.id} className="flex items-center gap-3 rounded-md px-2 py-1 hover:bg-surface-hover">
                <span className="flex-1 text-sm text-fg">{formatWhen(c.createdAt)}</span>
                <span className="text-xs text-faint">{formatBytes(c.sizeBytes)}</span>
                <button type="button" className={buttonClass} data-testid="gdrive-copy-restore" disabled={busy} onClick={() => setConfirm(c)}>
                  {s.restore}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {confirm !== null ? (
        <ConfirmDialog
          title={s.confirmTitle}
          body={s.confirmBody(formatWhen(confirm.createdAt))}
          confirmLabel={s.confirmButton}
          onConfirm={() => void restore(confirm)}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </>
  );
}
