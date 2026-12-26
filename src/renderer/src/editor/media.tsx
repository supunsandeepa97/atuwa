// Media and file blocks (M4): picture, video, sound, file, PDF, web bookmark and link to page.
// Every file block keeps only `props.fileId` (plus its name and size): the bytes live in the main
// process, which serves pictures, sound and video at notesfile://file/<id> and opens the rest with
// the system's own apps. Nothing here loads anything from the web.
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { AlignCenter, AlignLeft, AlignRight, Download, ExternalLink, File as FileIcon, FileText, Globe, Maximize2, RefreshCw, Type } from 'lucide-react';
import { FILE_SCHEME } from '../../../shared/api.ts';
import type { BookmarkPreview } from '../../../shared/api.ts';
import type { FileRow } from '../../../data/types.ts';
import { call } from '../lib/bridge.ts';
import { attempt, notify, openPage, UNTITLED, useCommitBeforeLeave, usePageLabel } from '../state/app.ts';
import { t } from '../strings/index.ts';
import { WindowDim } from '../lib/windowDim.tsx';

export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'file';

export function fileAddress(fileId: string): string {
  return `${FILE_SCHEME}://file/${encodeURIComponent(fileId)}`;
}

/** The block a stored file belongs in, by the type the main process gave it. */
export function kindOfMime(mime: string): FileKind {
  if (mime === 'application/pdf') return 'pdf';
  if (/^image\/(png|jpeg|gif|webp)$/.test(mime)) return 'image';
  if (/^video\/(mp4|webm|ogg)$/.test(mime)) return 'video';
  if (/^audio\/(mpeg|wav|ogg|mp4|aac|flac)$/.test(mime)) return 'audio';
  return 'file';
}

export function filePropsOf(row: FileRow): { fileId: string; name: string; size: number } {
  return { fileId: row.id, name: row.originalName, size: row.sizeBytes };
}

/**
 * The editor's `uploadFile`: a pasted or dropped file crosses the bridge once as bytes, is stored
 * by the main process, and the block keeps its id. The block type follows the stored type, so a
 * file that only looks like a picture becomes a file card.
 */
export async function uploadFile(file: File): Promise<Record<string, unknown>> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const row = await call('file.import', { bytes, name: file.name || 'file' });
    return { type: kindOfMime(row.mime), props: filePropsOf(row) };
  } catch (err) {
    // the editor swallows this and leaves an empty block: say why
    notify(t.editor.media.addFailed(file.name, err instanceof Error ? err.message : ''), true);
    throw err;
  }
}

const stop = (e: ReactKeyboardEvent): void => e.stopPropagation();

function ToolButton({ label, onClick, children, pressed, testId }: { label: string; onClick: () => void; children: ReactNode; pressed?: boolean; testId?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      data-testid={testId}
      className={`flex size-7 items-center justify-center rounded-sm text-muted hover:bg-surface-hover hover:text-fg ${pressed ? 'bg-surface-hover text-fg' : ''}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function useFailure(): [string | null, (err: unknown) => void, () => void] {
  const [failure, setFailure] = useState<string | null>(null);
  return [failure, (err) => setFailure(err instanceof Error && err.message !== '' ? err.message : t.editor.media.failed), () => setFailure(null)];
}

/** Picks a file of a kind through the main process and puts it in the block. */
function usePick(kind: FileKind, apply: (row: FileRow) => void, onError: (err: unknown) => void): () => Promise<void> {
  return async () => {
    try {
      const row = await call('file.pick', { kind });
      if (row) apply(row);
    } catch (err) {
      onError(err);
    }
  };
}

function EmptyFileBlock({ kind, editable, onPick }: { kind: FileKind; editable: boolean; onPick: () => void }) {
  const Icon = kind === 'pdf' ? FileText : FileIcon;
  return (
    <div className="flex w-full items-center gap-2 rounded-md bg-surface px-3 py-3 text-muted" contentEditable={false} data-testid={`${kind}-empty`}>
      <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
      <button type="button" disabled={!editable} data-testid="media-choose" className="rounded-sm px-1 text-fg underline decoration-border underline-offset-4 hover:bg-surface-hover" onClick={onPick}>
        {t.editor.media.choose[kind]}
      </button>
      <span className="text-sm text-faint">{t.editor.media.dropHint}</span>
    </div>
  );
}

function Caption({ value, editable, onChange }: { value: string; editable: boolean; onChange: (caption: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (): void => {
    if (editable && draft !== value) onChange(draft);
  };
  useCommitBeforeLeave(commit);
  if (!editable && value === '') return null;
  return (
    <input
      type="text"
      data-testid="media-caption"
      aria-label={t.editor.media.caption}
      placeholder={t.editor.media.captionPlaceholder}
      value={draft}
      readOnly={!editable}
      className="mt-1 w-full bg-transparent px-1 text-sm text-muted placeholder:text-faint focus:outline-none"
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        stop(e);
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
      onBlur={commit}
    />
  );
}

const JUSTIFY: Record<string, string> = { left: 'justify-start', center: 'justify-center', right: 'justify-end' };

/** Picture or video with a width handle, alignment, caption and tools. */
function VisualMedia({ kind, props, editable, update }: {
  kind: 'image' | 'video';
  props: { fileId: string; name: string; caption: string; width: number; align: string; alt: string };
  editable: boolean;
  update: (p: Record<string, unknown>) => void;
}) {
  const [failure, fail, clearFailure] = useFailure();
  const [width, setWidth] = useState(props.width);
  const [full, setFull] = useState(false);
  const [altOpen, setAltOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => setWidth(props.width), [props.width]);
  const replace = usePick(kind, (row) => {
    clearFailure();
    setBroken(false);
    update(filePropsOf(row));
  }, fail);

  const startResize = (e: React.PointerEvent<HTMLSpanElement>): void => {
    if (!editable) return;
    e.preventDefault();
    const el = frame.current;
    if (!el) return;
    const startX = e.clientX;
    const startW = el.getBoundingClientRect().width;
    const max = el.parentElement?.getBoundingClientRect().width ?? startW;
    let next = startW;
    const move = (ev: PointerEvent): void => {
      next = Math.round(Math.max(64, Math.min(max, startW + ev.clientX - startX)));
      setWidth(next);
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      update({ width: next });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /** Left and Right on the handle change the width a step at a time. */
  const onResizeKey = (e: ReactKeyboardEvent<HTMLSpanElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const el = frame.current;
    if (!el) return;
    const now = el.getBoundingClientRect().width;
    const max = el.parentElement?.getBoundingClientRect().width ?? now;
    const next = Math.round(Math.max(64, Math.min(max, now + (e.key === 'ArrowRight' ? 16 : -16))));
    setWidth(next);
    update({ width: next });
  };

  const src = fileAddress(props.fileId);
  return (
    <div className="w-full" contentEditable={false} data-testid={`${kind}-block`} data-file-id={props.fileId}>
      <div className={`flex w-full ${JUSTIFY[props.align] ?? 'justify-start'}`}>
        <div ref={frame} className="group relative max-w-full" style={width > 0 ? { width: `${width}px` } : undefined}>
          {broken ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-surface px-3 py-3 text-sm text-muted" data-testid="media-broken">
              <span>{kind === 'video' ? t.editor.media.videoBroken(props.name) : t.editor.media.missing}</span>
              {kind === 'video' ? (
                <button type="button" data-testid="media-open" className="rounded-md border border-border-input bg-bg px-2 py-0.5 text-fg hover:bg-surface-hover" onClick={() => void call('file.open', { fileId: props.fileId }).then(clearFailure, fail)}>
                  {t.editor.media.open}
                </button>
              ) : null}
            </div>
          ) : kind === 'image' ? (
            <img
              src={src}
              alt={props.alt}
              data-testid="image-element"
              draggable={false}
              className="block w-full rounded-sm"
              onError={() => setBroken(true)}
              onDoubleClick={() => setFull(true)}
            />
          ) : (
            <video src={src} controls preload="metadata" data-testid="video-element" className="block w-full rounded-sm" onError={() => setBroken(true)} />
          )}
          {kind === 'image' && props.alt !== '' ? (
            <span title={props.alt} className="absolute bottom-1 left-1 rounded-sm bg-surface-raised px-1 text-xs text-muted">{t.editor.media.altBadge}</span>
          ) : null}
          {editable ? (
            <span
              role="separator"
              aria-orientation="vertical"
              aria-label={t.editor.media.resize}
              data-testid="media-resize"
              tabIndex={0}
              aria-valuenow={width > 0 ? width : undefined}
              aria-valuemin={64}
              aria-valuetext={width > 0 ? t.editor.media.width(width) : undefined}
              className="absolute right-0 top-0 flex h-full w-3 cursor-col-resize items-center justify-center opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
              onPointerDown={startResize}
              onKeyDown={onResizeKey}
            >
              <span className="h-10 w-1 rounded-full bg-border" />
            </span>
          ) : null}
          <div
            role="toolbar"
            aria-label={kind === 'video' ? t.editor.media.videoTools : t.editor.media.tools}
            className="absolute right-2 top-2 flex gap-0.5 rounded-md border border-border bg-surface-raised p-0.5 opacity-0 shadow-sm group-hover:opacity-100 focus-within:opacity-100"
          >
            {editable ? (
              <>
                <ToolButton label={t.editor.media.alignLeft} testId="media-align-left" pressed={props.align === 'left'} onClick={() => update({ align: 'left' })}><AlignLeft size={15} /></ToolButton>
                <ToolButton label={t.editor.media.alignCenter} testId="media-align-center" pressed={props.align === 'center'} onClick={() => update({ align: 'center' })}><AlignCenter size={15} /></ToolButton>
                <ToolButton label={t.editor.media.alignRight} testId="media-align-right" pressed={props.align === 'right'} onClick={() => update({ align: 'right' })}><AlignRight size={15} /></ToolButton>
                {kind === 'image' ? <ToolButton label={t.editor.media.altText} testId="media-alt" pressed={altOpen} onClick={() => setAltOpen((o) => !o)}><Type size={15} /></ToolButton> : null}
                <ToolButton label={t.editor.media.replace} testId="media-replace" onClick={() => void replace()}><RefreshCw size={15} /></ToolButton>
              </>
            ) : null}
            <ToolButton label={t.editor.media.download} testId="media-download" onClick={() => void call('file.saveAs', { fileId: props.fileId }).catch(fail)}><Download size={15} /></ToolButton>
            {kind === 'image' ? <ToolButton label={t.editor.media.fullScreen} testId="media-full" onClick={() => setFull(true)}><Maximize2 size={15} /></ToolButton> : null}
          </div>
        </div>
      </div>
      {altOpen && editable ? (
        <AltInput value={props.alt} onDone={(alt) => {
          setAltOpen(false);
          if (alt !== props.alt) update({ alt });
        }} />
      ) : null}
      <Caption value={props.caption} editable={editable} onChange={(caption) => update({ caption })} />
      {failure ? <div role="alert" className="text-sm text-danger">{failure}</div> : null}
      {full ? <FullScreen src={src} alt={props.alt} onClose={() => setFull(false)} /> : null}
    </div>
  );
}

function AltInput({ value, onDone }: { value: string; onDone: (alt: string) => void }) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  useCommitBeforeLeave(() => onDone(draft));
  return (
    <input
      ref={ref}
      type="text"
      data-testid="media-alt-input"
      aria-label={t.editor.media.altLabel}
      placeholder={t.editor.media.altPlaceholder}
      value={draft}
      className="mt-1 w-full rounded-sm border border-border-input bg-bg px-2 py-1 text-sm text-fg"
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        stop(e);
        if (e.key === 'Enter' || e.key === 'Escape') onDone(e.key === 'Escape' ? value : draft);
      }}
      onBlur={() => onDone(draft)}
    />
  );
}

function FullScreen({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus();
    return () => before?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab') {
        e.preventDefault(); // Close is the only stop while the picture fills the window
        close.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={t.editor.media.fullScreen} data-testid="media-fullscreen" className="fixed inset-0 z-(--tk-z-modal) flex items-center justify-center bg-scrim p-8" onClick={onClose}>
      <WindowDim />
      <img src={src} alt={alt} className="max-h-full max-w-full rounded-sm" onClick={(e) => e.stopPropagation()} />
      <button ref={close} type="button" className="absolute right-4 top-4 rounded-md bg-surface-raised px-2 py-1 text-sm text-fg hover:bg-surface-hover" onClick={onClose}>
        {t.editor.media.closeFullScreen}
      </button>
    </div>
  );
}

/** Sound player with caption and tools. */
function AudioMedia({ props, editable, update }: { props: { fileId: string; name: string; caption: string }; editable: boolean; update: (p: Record<string, unknown>) => void }) {
  const [failure, fail, clearFailure] = useFailure();
  const replace = usePick('audio', (row) => {
    clearFailure();
    update(filePropsOf(row));
  }, fail);
  return (
    <div className="group w-full" contentEditable={false} data-testid="audio-block" data-file-id={props.fileId}>
      <div className="flex items-center gap-2">
        <audio src={fileAddress(props.fileId)} controls preload="metadata" data-testid="audio-element" className="min-w-0 flex-1" />
        <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
          {editable ? <ToolButton label={t.editor.media.replace} testId="media-replace" onClick={() => void replace()}><RefreshCw size={15} /></ToolButton> : null}
          <ToolButton label={t.editor.media.download} testId="media-download" onClick={() => void call('file.saveAs', { fileId: props.fileId }).catch(fail)}><Download size={15} /></ToolButton>
        </div>
      </div>
      <Caption value={props.caption} editable={editable} onChange={(caption) => update({ caption })} />
      {failure ? <div role="alert" className="text-sm text-danger">{failure}</div> : null}
    </div>
  );
}

/** A file or PDF as a card: name, size, open with the system's app, download, replace. */
function FileCard({ kind, props, editable, update }: { kind: 'file' | 'pdf'; props: { fileId: string; name: string; size: number; caption: string }; editable: boolean; update: (p: Record<string, unknown>) => void }) {
  const [failure, fail, clearFailure] = useFailure();
  const replace = usePick(kind, (row) => {
    clearFailure();
    update(filePropsOf(row));
  }, fail);
  const Icon = kind === 'pdf' ? FileText : FileIcon;
  return (
    <div className="w-full" contentEditable={false} data-testid={`${kind}-block`} data-file-id={props.fileId}>
      <div className="group flex w-full items-center gap-2 rounded-md border border-border px-2 py-1.5 hover:bg-surface-hover">
        <Icon size={18} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted" />
        <button
          type="button"
          data-testid="file-open"
          className="min-w-0 flex-1 truncate text-left text-fg"
          title={t.editor.media.open}
          onClick={() => void call('file.open', { fileId: props.fileId }).then(clearFailure, fail)}
        >
          <span data-testid="file-name">{props.name}</span>
          <span className="ml-2 text-sm text-faint" data-testid="file-size">{kind === 'pdf' ? `${t.editor.media.pdfLabel} · ` : ''}{t.editor.media.size(props.size)}</span>
        </button>
        <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
          <ToolButton label={t.editor.media.open} testId="media-open" onClick={() => void call('file.open', { fileId: props.fileId }).then(clearFailure, fail)}><ExternalLink size={15} /></ToolButton>
          <ToolButton label={t.editor.media.download} testId="media-download" onClick={() => void call('file.saveAs', { fileId: props.fileId }).catch(fail)}><Download size={15} /></ToolButton>
          {editable ? <ToolButton label={t.editor.media.replace} testId="media-replace" onClick={() => void replace()}><RefreshCw size={15} /></ToolButton> : null}
        </div>
      </div>
      <Caption value={props.caption} editable={editable} onChange={(caption) => update({ caption })} />
      {failure ? <div role="alert" className="text-sm text-danger">{failure}</div> : null}
    </div>
  );
}

const fileProps = {
  fileId: { default: '' },
  name: { default: '' },
  size: { default: 0 },
  caption: { default: '' },
} as const;

const visualProps = { ...fileProps, width: { default: 0 }, align: { default: 'left' }, alt: { default: '' } } as const;

type Upd = (p: Record<string, unknown>) => void;
// BlockNote's own render props, kept loose here: each block only reads its props and updates them.
type RenderArgs = { block: { id: string; props: Record<string, unknown> }; editor: { isEditable: boolean; updateBlock: (b: never, u: never) => unknown } };

function useUpdate({ block, editor }: RenderArgs): Upd {
  return (p) => void editor.updateBlock(block as never, { props: p } as never);
}

function MediaRender({ kind, args }: { kind: FileKind; args: RenderArgs }) {
  const update = useUpdate(args);
  const p = args.block.props as { fileId: string; name: string; size: number; caption: string; width: number; align: string; alt: string };
  const editable = args.editor.isEditable;
  const [failure, fail] = useFailure();
  const pick = usePick(kind, (row) => args.editor.updateBlock(args.block as never, { type: kindOfMime(row.mime) === kind ? kind : 'file', props: filePropsOf(row) } as never), fail);
  if (p.fileId === '') {
    return (
      <div className="w-full">
        <EmptyFileBlock kind={kind} editable={editable} onPick={() => void pick()} />
        {failure ? <div role="alert" className="text-sm text-danger">{failure}</div> : null}
      </div>
    );
  }
  if (kind === 'image' || kind === 'video') return <VisualMedia kind={kind} props={p} editable={editable} update={update} />;
  if (kind === 'audio') return <AudioMedia props={p} editable={editable} update={update} />;
  return <FileCard kind={kind} props={p} editable={editable} update={update} />;
}

// fileBlockAccept tells the editor which pasted or dropped files go in which block. The editor
// takes the LAST block that accepts a file, so `file` (everything) is listed first in the schema.
export const imageBlock = createReactBlockSpec(
  { type: 'image', propSchema: visualProps, content: 'none' },
  { meta: { fileBlockAccept: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] }, render: (args) => <MediaRender kind="image" args={args as never} /> },
);
export const videoBlock = createReactBlockSpec(
  { type: 'video', propSchema: visualProps, content: 'none' },
  { meta: { fileBlockAccept: ['video/*'] }, render: (args) => <MediaRender kind="video" args={args as never} /> },
);
export const audioBlock = createReactBlockSpec(
  { type: 'audio', propSchema: fileProps, content: 'none' },
  { meta: { fileBlockAccept: ['audio/*'] }, render: (args) => <MediaRender kind="audio" args={args as never} /> },
);
export const fileBlock = createReactBlockSpec(
  { type: 'file', propSchema: fileProps, content: 'none' },
  { meta: { fileBlockAccept: ['*/*'] }, render: (args) => <MediaRender kind="file" args={args as never} /> },
);
export const pdfBlock = createReactBlockSpec(
  { type: 'pdf', propSchema: fileProps, content: 'none' },
  { meta: { fileBlockAccept: ['application/pdf'] }, render: (args) => <MediaRender kind="pdf" args={args as never} /> },
);

// ---------- web bookmark ----------

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function BookmarkView({ args }: { args: RenderArgs }) {
  const p = args.block.props as { url: string; title: string; description: string; fileId: string; offline: boolean };
  const editable = args.editor.isEditable;
  const update = useUpdate(args);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // only right after it was made from the slash menu, not every time its page is opened
    if (freshPickers.delete(args.block.id)) input.current?.focus();
  }, [args.block.id]);

  const fetchPreview = async (raw: string): Promise<void> => {
    const text = raw.trim();
    const url = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || text === '') {
      setProblem(t.editor.bookmark.invalid);
      return;
    }
    setProblem(null);
    setBusy(true);
    try {
      const res: BookmarkPreview = await call('bookmark.preview', { url: parsed.toString() });
      if (res.offline) update({ url: res.url, title: '', description: '', fileId: '', offline: true });
      else update({ url: res.url, title: res.title, description: res.description, fileId: res.imageFileId ?? '', offline: false });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : t.editor.bookmark.invalid);
    } finally {
      setBusy(false);
    }
  };

  if (p.url === '') {
    return (
      <div className="w-full rounded-md bg-surface px-3 py-2" contentEditable={false} data-testid="bookmark-empty">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void fetchPreview(draft);
          }}
        >
          <Globe size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted" />
          <input
            ref={input}
            type="text"
            data-testid="bookmark-input"
            aria-label={t.editor.bookmark.inputLabel}
            placeholder={t.editor.bookmark.placeholder}
            value={draft}
            disabled={!editable || busy}
            className="min-w-0 flex-1 rounded-sm border border-border-input bg-bg px-2 py-1 text-sm text-fg"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={stop}
            onPaste={(e) => e.stopPropagation()}
          />
          <button type="submit" disabled={!editable || busy} className="h-(--tk-control-sm) rounded-md bg-accent px-2 text-sm text-on-accent hover:bg-accent-hover">
            {busy ? t.editor.bookmark.loading : t.editor.bookmark.add}
          </button>
        </form>
        {problem ? <div role="alert" className="mt-1 text-sm text-danger">{problem}</div> : null}
      </div>
    );
  }

  const open = (): void => void attempt(() => call('app.openExternal', { url: p.url }));
  return (
    <div className="w-full" contentEditable={false} data-testid="bookmark-block" data-url={p.url} data-state={p.offline ? 'offline' : 'ready'}>
      <div className="group flex w-full overflow-hidden rounded-md border border-border hover:bg-surface-hover">
        <button type="button" data-testid="bookmark-open" className="min-w-0 flex-1 px-3 py-2 text-left" onClick={open}>
          <span className="block truncate text-fg" data-testid="bookmark-title">{p.title !== '' ? p.title : hostOf(p.url)}</span>
          {p.description !== '' ? <span className="mt-0.5 line-clamp-2 block text-sm text-muted" data-testid="bookmark-description">{p.description}</span> : null}
          {p.offline ? <span className="mt-0.5 block text-sm text-faint" data-testid="bookmark-offline">{t.editor.bookmark.offline}</span> : null}
          <span className="mt-1 block truncate text-xs text-faint">{p.url}</span>
        </button>
        {p.fileId !== '' ? <img src={fileAddress(p.fileId)} alt="" data-testid="bookmark-image" className="w-1/3 max-w-48 shrink-0 object-cover" /> : null}
        {p.offline && editable ? (
          <button type="button" className="shrink-0 self-center px-2 text-sm text-muted underline hover:text-fg" onClick={() => void fetchPreview(p.url)} disabled={busy}>
            {t.editor.bookmark.retry}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export const bookmarkBlock = createReactBlockSpec(
  {
    type: 'bookmark',
    propSchema: { url: { default: '' }, title: { default: '' }, description: { default: '' }, fileId: { default: '' }, offline: { default: false } },
    content: 'none',
  },
  { render: (args) => <BookmarkView args={args as never} /> },
);

// ---------- link to page ----------

function LinkedPage({ pageId }: { pageId: string }) {
  const label = usePageLabel(pageId);
  if (label && !label.exists) return <span className="text-faint line-through">{t.editor.pageNotFound}</span>;
  const title = label?.title ?? '';
  const name = title === '' ? UNTITLED : title;
  return (
    <>
      <span aria-hidden="true" className="inline-flex w-5 shrink-0 justify-center">{label?.iconEmoji ?? <FileText size={16} strokeWidth={1.75} />}</span>
      <span className={label?.trashed ? 'text-faint line-through' : title === '' ? 'text-faint' : undefined}>{label?.trashed ? t.editor.pageInTrash(name) : name}</span>
    </>
  );
}

/**
 * Third hunt: a "Link to page" block left without a page took focus every time its page was shown,
 * so typing went into its search box. Only a block just made from the slash menu takes focus.
 */
const freshPickers = new Set<string>();
export function markFreshPicker(blockId: string): void {
  freshPickers.add(blockId);
}

function PagePicker({ blockId, onPick }: { blockId: string; onPick: (pageId: string) => void }) {
  const [query, setQuery] = useState('');
  // the list on screen and the words it answers, always drawn together
  const [{ pages, answers }, setAnswer] = useState<{ pages: { id: string; title: string; iconEmoji: string | null }[]; answers: string | null }>({ pages: [], answers: null });
  const [active, setActive] = useState(0);
  // Enter pressed before the answer to the words in the box is on screen waits for it; the words are
  // read from the box itself, which is ahead of what was last drawn.
  const enterFor = useRef<string | null>(null);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (freshPickers.delete(blockId)) input.current?.focus();
  }, [blockId]);
  useEffect(() => {
    let live = true;
    void call('page.suggest', { text: query, limit: 8 }).then((list) => {
      if (!live) return;
      setActive(0);
      setAnswer({ pages: list.map((p) => ({ id: p.id, title: p.title, iconEmoji: p.iconEmoji })), answers: query });
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [query]);
  useEffect(() => {
    if (answers === null || enterFor.current !== answers) return;
    enterFor.current = null;
    if (pages[0]) onPick(pages[0].id);
    // only a new answer matters here
  }, [answers, pages]);
  return (
    <div className="w-full rounded-md bg-surface px-3 py-2" contentEditable={false} data-testid="link-to-page-picker">
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-expanded={pages.length > 0}
        aria-controls={listId}
        aria-activedescendant={pages[active] ? `${listId}-${active}` : undefined}
        data-testid="link-to-page-search"
        aria-label={t.editor.linkToPage.searchLabel}
        placeholder={t.editor.linkToPage.placeholder}
        value={query}
        className="w-full rounded-sm border border-border-input bg-bg px-2 py-1 text-sm text-fg"
        onChange={(e) => {
          enterFor.current = null;
          setQuery(e.target.value);
        }}
        onKeyDown={(e) => {
          stop(e);
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, Math.min(pages.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const hit = pages[active];
            const words = e.currentTarget.value;
            if (answers !== words) enterFor.current = words;
            else if (hit) onPick(hit.id);
          }
        }}
      />
      <ul id={listId} role="listbox" aria-label={t.editor.linkToPage.searchLabel} className="mt-1">
        {pages.length === 0 ? <li className="px-1 text-sm text-faint">{t.editor.linkToPage.none}</li> : null}
        {pages.map((p, i) => (
          <li key={p.id} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={i === active ? 'rounded-sm bg-surface-hover' : undefined}>
            <button type="button" tabIndex={-1} data-testid="link-to-page-option" className="flex w-full items-center gap-1 rounded-sm px-1 py-0.5 text-left text-sm text-fg hover:bg-surface-hover" onClick={() => onPick(p.id)}>
              <span aria-hidden="true" className="inline-flex w-5 justify-center">{p.iconEmoji ?? <FileText size={14} strokeWidth={1.75} />}</span>
              {p.title === '' ? UNTITLED : p.title}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const linkToPageBlock = createReactBlockSpec(
  { type: 'linkToPage', propSchema: { pageId: { default: '' } }, content: 'none' },
  {
    render: ({ block, editor }) => {
      if (block.props.pageId === '') {
        if (!editor.isEditable) return <span className="text-faint">{t.editor.pageNotFound}</span>;
        return <PagePicker blockId={block.id} onPick={(pageId) => editor.updateBlock(block, { props: { pageId } })} />;
      }
      return (
        <button
          type="button"
          data-testid="link-to-page-block"
          data-page-id={block.props.pageId}
          className="flex w-full items-center gap-1 rounded-sm px-1 py-0.5 text-left font-medium text-fg underline decoration-border underline-offset-4 hover:bg-surface-hover"
          contentEditable={false}
          onClick={() => void openPage(block.props.pageId)}
        >
          <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-faint" />
          <LinkedPage pageId={block.props.pageId} />
        </button>
      );
    },
  },
);
