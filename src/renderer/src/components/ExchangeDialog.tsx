// One window for exporting and importing: what to export, how far it is, and what came of it.
import { useEffect, useRef, useState } from 'react';
import type { ExportDone } from '../../../shared/api.ts';
import type { ImportReport } from '../../../main/exchange/runImport.ts';
import { call, onEvent } from '../lib/bridge.ts';
import { openPage, saveOpenPage, setExchange, UNTITLED, useAppState, usePageLabel } from '../state/app.ts';
import type { ExchangeAsk } from '../state/app.ts';
import { t } from '../strings/index.ts';
import { Dialog } from './Dialog.tsx';

type Format = 'markdown' | 'html' | 'pdf';
const FORMATS: Format[] = ['markdown', 'html', 'pdf'];

type Phase =
  | { kind: 'ask' }
  | { kind: 'busy'; done: number; total: number; stopping: boolean }
  | { kind: 'exported'; result: ExportDone }
  | { kind: 'imported'; report: ImportReport }
  | { kind: 'failed'; message: string };

const buttonClass = 'h-(--tk-control-md) w-fit rounded-md border border-border-input bg-bg px-3 text-sm text-fg hover:bg-surface-hover disabled:text-disabled';

export function ExchangeDialog() {
  const { exchange } = useAppState();
  return exchange === null ? null : <Window key={exchange.seq} ask={exchange} />;
}

function Window({ ask }: { ask: ExchangeAsk }) {
  const s = t.exchange;
  const importing = ask.kind === 'import';
  const [phase, setPhase] = useState<Phase>(importing ? { kind: 'busy', done: 0, total: 0, stopping: false } : { kind: 'ask' });
  const [format, setFormat] = useState<Format>('markdown');
  const [inside, setInside] = useState(true);
  const label = usePageLabel((ask.kind === 'export' ? ask.pageId : null) ?? '');
  const name = ask.kind === 'export' && ask.pageId === null ? s.exporting.everything : label === undefined || label.title === '' ? UNTITLED : label.title;
  const close = (): void => setExchange(null);

  useEffect(() => onEvent('exchange.progress', (p) => setPhase((cur) => (cur.kind === 'busy' ? { ...cur, ...p } : cur))), []);

  const run = async (): Promise<void> => {
    setPhase({ kind: 'busy', done: 0, total: 0, stopping: false });
    try {
      // the words typed last belong in the export, and in the backup made before an import
      if (!(await saveOpenPage())) throw new Error(t.desktop.settings.unsavedFirst);
      if (ask.kind === 'import') {
        const d = t.db.defaults;
        const report = await call('import.run', { from: ask.from, names: { title: d.title, tags: d.tags, view: d.view } });
        if (report === null) close();
        else setPhase({ kind: 'imported', report });
      } else {
        const result = await call('export.run', { pageId: ask.pageId, withSubPages: inside, format });
        setPhase(result === null ? { kind: 'ask' } : { kind: 'exported', result });
      }
    } catch (err) {
      setPhase({ kind: 'failed', message: err instanceof Error ? err.message : String(err) });
    }
  };
  // an import has nothing to choose here: it asks for its file at once
  const started = useRef(false);
  useEffect(() => {
    if (!importing || started.current) return;
    started.current = true;
    void run();
  });

  const title =
    phase.kind === 'exported' ? s.exporting.doneTitle
    : phase.kind === 'imported' ? s.importing.doneTitle
    : phase.kind === 'failed' ? (importing ? s.importing.failedTitle : s.exporting.failedTitle)
    : importing ? s.importing.title : s.exporting.title(name);

  return (
    <Dialog title={title} closeLabel={s.close} testId="exchange" {...(phase.kind === 'busy' ? {} : { onClose: close })} className="w-(--tk-modal-moveto-width)">
      <div className="flex flex-col gap-3 p-4 text-sm text-fg">
        {phase.kind === 'ask' ? (
          <>
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-2 p-0 text-sm text-fg">{s.exporting.format}</legend>
              {FORMATS.map((f) => (
                <label key={f} className="flex cursor-pointer items-start gap-2">
                  <input type="radio" name="export-format" value={f} checked={format === f} onChange={() => setFormat(f)} data-testid={`export-${f}`} className="mt-1 accent-(--tk-accent)" />
                  <span>
                    {s.exporting[f]}
                    <span className="block text-xs text-faint">{s.exporting.help[f]}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {ask.kind === 'export' && ask.pageId !== null ? (
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={inside} onChange={(e) => setInside(e.target.checked)} data-testid="export-inside" className="accent-(--tk-accent)" />
                {s.exporting.inside}
              </label>
            ) : null}
            <p className="text-xs text-faint">{s.exporting.readable}</p>
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonClass} onClick={close}>
                {s.cancel}
              </button>
              <button type="button" className={buttonClass} data-testid="export-start" onClick={() => void run()}>
                {s.exporting.start}
              </button>
            </div>
          </>
        ) : null}
        {phase.kind === 'busy' ? (
          <>
            <p role="status">{importing ? (phase.total > 0 && phase.done === phase.total ? s.importing.making : s.importing.working) : s.exporting.working}</p>
            {phase.total > 0 ? (
              <>
                <progress className="w-full accent-(--tk-accent)" value={phase.done} max={phase.total} />
                <p className="text-xs text-faint">{s.progress(phase.done, phase.total)}</p>
              </>
            ) : null}
            <div className="flex justify-end">
              <button
                type="button"
                className={buttonClass}
                data-testid="exchange-stop"
                disabled={phase.stopping}
                onClick={() => {
                  setPhase({ ...phase, stopping: true });
                  void call('exchange.stop').catch(() => undefined);
                }}
              >
                {phase.stopping ? s.stopping : s.stop}
              </button>
            </div>
          </>
        ) : null}
        {phase.kind === 'exported' ? (
          <>
            <p role="status" data-testid="exchange-done">
              {s.exporting.done(phase.result.pages, phase.result.files, phase.result.name)}
            </p>
            {phase.result.missing.length > 0 ? <p className="text-muted">{s.exporting.missing(phase.result.missing)}</p> : null}
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonClass} onClick={() => void call('export.reveal').catch(() => undefined)}>
                {s.exporting.show}
              </button>
              <button type="button" className={buttonClass} onClick={close}>
                {s.close}
              </button>
            </div>
          </>
        ) : null}
        {phase.kind === 'imported' ? (
          <>
            <p role="status" data-testid="exchange-done">
              {s.importing.done(phase.report)}
            </p>
            {phase.report.unused > 0 ? <p className="text-muted">{s.importing.unused(phase.report.unused)}</p> : null}
            {phase.report.skipped.length > 0 ? <p className="text-muted">{s.importing.skipped(phase.report.skipped)}</p> : null}
            <p className="text-xs text-faint">{s.importing.undo}</p>
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonClass} onClick={close}>
                {s.close}
              </button>
              <button
                type="button"
                className={buttonClass}
                data-testid="import-open"
                onClick={() => {
                  close();
                  void openPage(phase.report.pageId);
                }}
              >
                {s.importing.open}
              </button>
            </div>
          </>
        ) : null}
        {phase.kind === 'failed' ? (
          <>
            <p role="alert" data-testid="exchange-failed">
              {phase.message}
              {importing ? ` ${s.importing.nothingChanged}` : ''}
            </p>
            <div className="flex justify-end">
              <button type="button" className={buttonClass} onClick={close}>
                {s.close}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
