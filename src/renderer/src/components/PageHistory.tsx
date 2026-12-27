// Older versions of one page: a list on the left, the picked version on the right, read only.
import { useEffect, useMemo, useState } from 'react';
import { BlockNoteView } from '@blocknote/mantine';
import { useCreateBlockNote } from '@blocknote/react';
import type { Block } from '../../../data/types.ts';
import { toEditorBlocks } from '../editor/adapter.ts';
import { schema } from '../editor/schema.tsx';
import type { NotesPartialBlock } from '../editor/schema.tsx';
import { call } from '../lib/bridge.ts';
import { saveOpenPage, notify } from '../state/app.ts';
import { t } from '../strings/index.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { Dialog } from './Dialog.tsx';

type Version = { id: string; title: string; savedAt: string; reason: 'edit' | 'restore' };

const buttonClass = 'h-(--tk-control-md) w-fit rounded-md border border-border-input bg-bg px-3 text-sm text-fg hover:bg-surface-hover disabled:text-disabled';
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function Preview({ blocks }: { blocks: Block[] }) {
  const initial = useMemo(() => toEditorBlocks(blocks).blocks, [blocks]);
  const editor = useCreateBlockNote({ schema, initialContent: initial.length > 0 ? (initial as NotesPartialBlock[]) : undefined, tables: { headers: true, splitCells: true, cellBackgroundColor: true, cellTextColor: true } });
  // inert: this is a picture of the page, not a page. Its links and boxes do nothing.
  return (
    <div inert>
      <BlockNoteView editor={editor} theme="light" editable={false} slashMenu={false} sideMenu={false} formattingToolbar={false} linkToolbar={false} filePanel={false} tableHandles={false} emojiPicker={false} />
    </div>
  );
}

interface Props {
  pageId: string;
  canRestore: boolean;
  onClose: () => void;
  /** Draws the page again after its text was put back. */
  onRestored: () => Promise<void>;
}

export function PageHistory({ pageId, canRestore, onClose, onRestored }: Props) {
  const s = t.exchange.history;
  const [list, setList] = useState<Version[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState<{ id: string; blocks: Block[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    // what was typed last counts too: saving it may be what makes the newest version
    saveOpenPage()
      .catch(() => false)
      .then(() => call('history.list', { pageId }))
      .then((rows) => {
        if (!alive) return;
        setList(rows);
        setPicked(rows[0]?.id ?? null);
      })
      .catch((err: unknown) => {
        if (alive) setError(words(err));
      });
    return () => {
      alive = false;
    };
  }, [pageId]);

  useEffect(() => {
    if (picked === null) return undefined;
    let alive = true;
    call('history.get', { versionId: picked })
      .then((v) => {
        if (alive) setShown({ id: picked, blocks: v.blocks });
      })
      .catch((err: unknown) => {
        if (alive) setError(words(err));
      });
    return () => {
      alive = false;
    };
  }, [picked]);

  const restore = async (): Promise<void> => {
    if (picked === null) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await saveOpenPage())) throw new Error(s.unsaved);
      await call('history.restore', { pageId, versionId: picked });
      onClose();
      await onRestored();
      notify(s.restored);
    } catch (err) {
      setError(words(err));
      setBusy(false);
    }
  };

  const clear = async (): Promise<void> => {
    setClearing(false);
    try {
      await call('history.clear', { pageId });
      setList([]);
      setPicked(null);
      setShown(null);
    } catch (err) {
      setError(words(err));
    }
  };

  return (
    <Dialog title={s.title} closeLabel={s.close} testId="page-history" {...(busy ? {} : { onClose })} className="h-(--tk-modal-settings-height) max-h-4/5 w-(--tk-modal-settings-width)">
      {list !== null && list.length === 0 ? (
        <p className="p-4 text-sm text-muted" data-testid="history-empty">
          {s.empty}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1">
          <ul aria-label={s.list} data-testid="history-list" className="m-0 flex w-56 max-w-2/5 shrink-0 list-none flex-col gap-0.5 overflow-y-auto border-e border-border bg-surface p-2">
            {(list ?? []).map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  data-testid="history-version"
                  aria-current={picked === v.id}
                  className={`w-full rounded-md px-2 py-1 text-start text-sm ${picked === v.id ? 'bg-surface-active font-semibold text-fg' : 'text-muted hover:bg-surface-hover'}`}
                  onClick={() => setPicked(v.id)}
                >
                  {when(v.savedAt)}
                  {v.reason === 'restore' ? <span className="block text-xs font-normal text-faint">{s.beforeRestore}</span> : null}
                </button>
              </li>
            ))}
          </ul>
          <div role="region" aria-label={s.preview} tabIndex={0} data-testid="history-preview" data-version={shown?.id} className="min-w-0 flex-1 overflow-y-auto px-2 py-4">
            {shown !== null && shown.id === picked ? <Preview key={shown.id} blocks={shown.blocks} /> : null}
          </div>
        </div>
      )}
      {error !== null ? (
        <p role="alert" className="shrink-0 px-4 pt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {list !== null && list.length > 0 ? (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3">
          <p className="text-xs text-faint">{canRestore ? s.note : s.readOnly}</p>
          <div className="flex justify-between gap-2">
            <button type="button" data-testid="history-clear" className={buttonClass} disabled={busy} onClick={() => setClearing(true)}>
              {s.clear}
            </button>
            <button type="button" data-testid="history-restore" className={buttonClass} disabled={busy || !canRestore || shown === null || shown.id !== picked} onClick={() => void restore()}>
              {s.restore}
            </button>
          </div>
        </div>
      ) : null}
      {clearing ? <ConfirmDialog title={s.clearTitle} body={s.clearBody} confirmLabel={s.clearConfirm} onConfirm={() => void clear()} onCancel={() => setClearing(false)} /> : null}
    </Dialog>
  );
}
