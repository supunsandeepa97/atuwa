// The settings window (S15): appearance, reading text size, window zoom, start-up, backups with
// restore (on this PC, and optionally a folder or Google Drive), the search index, and an About block. Opened from the sidebar and with Ctrl+,.
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { call } from '../lib/bridge.ts';
import { setStartup, setTextSize, setTheme, STARTUPS, TEXT_SIZES, THEMES, usePrefs } from '../lib/prefs.ts';
import { BrandMark } from './BrandMark.tsx';
import { t } from '../strings/index.ts';
import { attempt, saveOpenPage, saveSession, setExchange, setSettingsOpen, useAppState } from '../state/app.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { WindowDim } from '../lib/windowDim.tsx';
import { BackupPlaces } from './BackupPlaces.tsx';

type Section = 'appearance' | 'startup' | 'backups' | 'exchange' | 'search' | 'about';
const SECTIONS: Section[] = ['appearance', 'startup', 'backups', 'exchange', 'search', 'about'];

/** Segmented control: a radiogroup, one tab stop, Left and Right pick at once. */
function Segmented<T extends string>({ label, value, options, onPick, testId }: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onPick: (v: T) => void;
  testId: string;
}) {
  const labelId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number): void => {
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % options.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + options.length) % options.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = options.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onPick(options[next]!.value);
    refs.current[next]?.focus();
  };
  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="text-sm text-fg">
        {label}
      </span>
      <div role="radiogroup" aria-labelledby={labelId} data-testid={testId} className="inline-flex w-fit gap-0.5 rounded-md border border-border bg-surface p-0.5">
        {options.map((o, i) => {
          const picked = o.value === value;
          return (
            <button
              key={o.value}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={picked}
              tabIndex={picked ? 0 : -1}
              data-value={o.value}
              className={`flex h-7 min-w-16 items-center justify-center gap-1 rounded-md px-3 text-sm ${
                picked ? 'border border-border-input bg-bg font-semibold text-fg' : 'border border-transparent text-muted hover:text-fg'
              }`}
              onClick={() => onPick(o.value)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              {picked ? <Check size={14} strokeWidth={1.75} aria-hidden="true" /> : null}
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-2 border-b border-border py-4 last:border-b-0">{children}</div>;
}

const buttonClass = 'h-(--tk-control-md) w-fit rounded-md border border-border-input bg-bg px-3 text-sm text-fg hover:bg-surface-hover disabled:text-disabled';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function Appearance() {
  const s = t.desktop.settings;
  const prefs = usePrefs();
  const [zoom, setZoom] = useState<number | null>(null);
  // show the stored zoom as soon as the section opens, not only after the first click
  useEffect(() => {
    let alive = true;
    call('settings.get', { key: 'window.zoom', fallback: 1 })
      .then((v) => {
        if (alive) setZoom((cur) => cur ?? (typeof v === 'number' && Number.isFinite(v) ? v : 1));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const step = async (n: 1 | -1 | 0): Promise<void> => {
    const r = await call('window.zoom', { step: n });
    setZoom(r.factor);
  };
  return (
    <>
      <Row>
        <Segmented testId="theme-control" label={s.theme.label} value={prefs.theme} options={THEMES.map((v) => ({ value: v, label: s.theme[v] }))} onPick={(v) => void setTheme(v)} />
      </Row>
      <Row>
        <Segmented
          testId="text-size-control"
          label={s.textSize.label}
          value={prefs.textSize}
          options={TEXT_SIZES.map((v) => ({ value: v, label: s.textSize[v] }))}
          onPick={(v) => void setTextSize(v)}
        />
        <p className="text-xs text-faint">{s.textSize.help}</p>
      </Row>
      <Row>
        <span className="text-sm text-fg">{s.zoom.label}</span>
        <div className="flex items-center gap-2">
          <button type="button" className={buttonClass} aria-label={s.zoom.out} onClick={() => void attempt(() => step(-1))}>
            −
          </button>
          <span className="min-w-12 text-center text-sm text-muted" data-testid="zoom-value">
            {zoom === null ? '' : s.zoom.value(Math.round(zoom * 100))}
          </span>
          <button type="button" className={buttonClass} aria-label={s.zoom.in} onClick={() => void attempt(() => step(1))}>
            +
          </button>
          <button type="button" className={buttonClass} onClick={() => void step(0)}>
            {s.zoom.reset}
          </button>
        </div>
      </Row>
    </>
  );
}

function Startup() {
  const s = t.desktop.settings.startup;
  const prefs = usePrefs();
  return (
    <Row>
      <Segmented testId="startup-control" label={s.label} value={prefs.startup} options={STARTUPS.map((v) => ({ value: v, label: s[v] }))} onPick={(v) => void setStartup(v)} />
    </Row>
  );
}

type BackupRow = { name: string; sizeBytes: number; createdAt: string; beforeUpdate: boolean };

function Backups() {
  const s = t.desktop.settings.backups;
  const [list, setList] = useState<BackupRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<BackupRow | null>(null);

  const load = async (): Promise<void> => {
    try {
      setList(await call('backup.list'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const backUp = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const whole = await saveOpenPage();
      await call('backup.now');
      setMessage(whole ? s.made : s.madeWithout);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (row: BackupRow): Promise<void> => {
    setConfirm(null);
    setBusy(true);
    setError(null);
    try {
      // words that could not be saved would be gone after the restore, and not in its safety backup
      if (!(await saveOpenPage())) throw new Error(t.desktop.settings.unsavedFirst);
      await saveSession();
      await call('backup.restore', { name: row.name });
      // the main process reloads the window now
    } catch (err) {
      setError(s.failed(err instanceof Error ? err.message : String(err)));
      setBusy(false);
      await load();
    }
  };

  return (
    <>
      <Row>
        <p className="text-sm text-muted">{s.intro}</p>
        <button type="button" className={buttonClass} disabled={busy} data-testid="backup-now" onClick={() => void backUp()}>
          {busy ? s.working : s.now}
        </button>
        {message !== null ? (
          <p role="status" className="text-sm text-muted">
            {message}
          </p>
        ) : null}
        {error !== null ? (
          <p role="alert" data-testid="backup-error" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </Row>
      <Row>
        {list !== null && list.length === 0 ? <p className="text-sm text-muted">{s.none}</p> : null}
        <ul aria-label={s.listLabel} data-testid="backup-list" className="flex flex-col">
          {(list ?? []).map((b) => (
            <li key={b.name} data-testid="backup-row" data-name={b.name} className="flex items-center gap-3 rounded-md px-2 py-1 hover:bg-surface-hover">
              <span className="flex-1 text-sm text-fg">{b.beforeUpdate ? s.beforeUpdate(formatWhen(b.createdAt)) : formatWhen(b.createdAt)}</span>
              <span className="text-xs text-faint">{formatBytes(b.sizeBytes)}</span>
              <button type="button" className={buttonClass} disabled={busy} data-testid="backup-restore" onClick={() => setConfirm(b)}>
                {s.restore}
              </button>
            </li>
          ))}
        </ul>
      </Row>
      <BackupPlaces />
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

function SearchIndex() {
  const s = t.desktop.settings.search;
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const run = async (): Promise<void> => {
    setState('busy');
    setError(null);
    try {
      await saveOpenPage();
      await call('search.rebuild');
      setState('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState('idle');
    }
  };
  return (
    <Row>
      <span className="text-sm text-fg">{s.label}</span>
      <p className="text-xs text-faint">{s.help}</p>
      <button type="button" className={buttonClass} disabled={state === 'busy'} data-testid="rebuild-search" onClick={() => void run()}>
        {state === 'busy' ? s.working : s.rebuild}
      </button>
      {state === 'done' ? (
        <p role="status" data-testid="rebuild-done" className="text-sm text-muted">
          {s.done}
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </Row>
  );
}

function Exchange() {
  const s = t.exchange.settings;
  return (
    <>
      <Row>
        <span className="text-sm text-fg">{s.importLabel}</span>
        <p className="text-xs text-faint">{s.importHelp}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass} data-testid="import-file" onClick={() => setExchange({ kind: 'import', from: 'file' })}>
            {s.importFile}
          </button>
          <button type="button" className={buttonClass} data-testid="import-folder" onClick={() => setExchange({ kind: 'import', from: 'folder' })}>
            {s.importFolder}
          </button>
        </div>
      </Row>
      <Row>
        <span className="text-sm text-fg">{s.exportLabel}</span>
        <p className="text-xs text-faint">{s.exportHelp}</p>
        <button type="button" className={buttonClass} data-testid="export-all" onClick={() => setExchange({ kind: 'export', pageId: null })}>
          {s.exportAll}
        </button>
      </Row>
    </>
  );
}

/** The switch for the daily look at whether there is a newer version. */
function UpdateCheck() {
  const s = t.exchange.update;
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    call('settings.get', { key: 'updates.check', fallback: true })
      .then((v) => {
        if (alive) setOn(v !== false);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return (
    <Row>
      <label className="flex cursor-pointer items-center gap-2 text-sm text-fg">
        <input
          type="checkbox"
          data-testid="update-check"
          className="accent-(--tk-accent)"
          checked={on ?? false}
          disabled={on === null}
          onChange={(e) => {
            const next = e.target.checked;
            void attempt(async () => {
              await call('settings.set', { key: 'updates.check', value: next });
              setOn(next);
            });
          }}
        />
        {s.setting}
      </label>
      <p className="text-xs text-faint">{s.help}</p>
    </Row>
  );
}

function About() {
  const s = t.desktop.settings.about;
  const [info, setInfo] = useState<{ version: string; dataDir: string; databaseBytes: number } | null>(null);
  useEffect(() => {
    call('app.info')
      .then(setInfo)
      .catch(() => undefined);
  }, []);
  const item = (label: string, value: string, testId: string) => (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="m-0 text-sm break-all text-fg select-text" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
  return (
    <>
    <Row>
      <h3 className="m-0 flex items-center gap-2 text-lg text-fg" data-testid="about-name">
        <BrandMark size={24} />
        {t.shell.app.name}
      </h3>
      <dl className="m-0 flex flex-col gap-3">
        {item(s.version, info?.version ?? '', 'about-version')}
        {item(s.dataFolder, info?.dataDir ?? '', 'about-data-dir')}
        {item(s.databaseSize, info ? formatBytes(info.databaseBytes) : '', 'about-db-size')}
        {item(s.licence, s.licenceValue, 'about-licence')}
        {item(s.source, s.sourceUrl, 'about-source')}
      </dl>
    </Row>
    <UpdateCheck />
    </>
  );
}

export function SettingsDialog() {
  const { settingsOpen } = useAppState();
  if (!settingsOpen) return null;
  return <SettingsWindow />;
}

function SettingsWindow() {
  const s = t.desktop.settings;
  const [section, setSection] = useState<Section>('appearance');
  const titleId = useId();
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    boxRef.current?.querySelector<HTMLElement>('[data-section-tab][aria-current="true"]')?.focus();
    // Esc closes, also when focus fell out of the window (a button that went disabled while busy)
    const onEsc = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[data-testid="confirm-dialog"]')) return;
      e.preventDefault();
      setSettingsOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('keydown', onEsc);
      before?.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Tab') {
      // keep focus inside the window
      const all = [...(boxRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]') ?? [])];
      const first = all[0];
      const last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-(--tk-z-modal) flex items-center justify-center bg-scrim">
      <WindowDim />
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="settings"
        onKeyDown={onKeyDown}
        className="flex h-(--tk-modal-settings-height) max-h-4/5 w-(--tk-modal-settings-width) max-w-9/10 overflow-hidden rounded-xl border border-border bg-surface-raised shadow-modal"
      >
        <nav className="flex w-48 max-w-2/5 shrink-0 flex-col overflow-y-auto gap-0.5 border-e border-border bg-surface p-2" aria-label={s.title}>
          <h2 id={titleId} className="m-0 px-2 pt-1 pb-2 text-lg text-fg">
            {s.title}
          </h2>
          {SECTIONS.map((id) => (
            <button
              key={id}
              type="button"
              data-section-tab={id}
              data-testid={`settings-section-${id}`}
              aria-current={section === id}
              className={`flex h-(--tk-sidebar-row-height) items-center rounded-md px-2 text-start text-sm ${
                section === id ? 'bg-surface-active font-semibold text-fg' : 'text-muted hover:bg-surface-hover'
              }`}
              onClick={() => setSection(id)}
            >
              {s.sections[id]}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
            <h3 className="m-0 text-base font-semibold text-fg">{s.sections[section]}</h3>
            <button
              type="button"
              aria-label={s.close}
              data-testid="settings-close"
              className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-fg"
              onClick={() => setSettingsOpen(false)}
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4" data-testid={`settings-panel-${section}`}>
            {section === 'appearance' ? <Appearance /> : null}
            {section === 'startup' ? <Startup /> : null}
            {section === 'backups' ? <Backups /> : null}
            {section === 'exchange' ? <Exchange /> : null}
            {section === 'search' ? <SearchIndex /> : null}
            {section === 'about' ? <About /> : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
