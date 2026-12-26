// The editor's block and inline types. Only types the adapter (adapter.ts) can store are
// switched on: one block the adapter cannot map would make every save of the page fail.
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { BlockNoteSchema, createCodeBlockSpec, createHeadingBlockSpec, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactBlockSpec, createReactInlineContentSpec, useEditorChange } from '@blocknote/react';
import { ColumnBlock, ColumnListBlock } from '@blocknote/xl-multi-column';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { FileText, Table } from 'lucide-react';
import { labelOf, openInNewTab, openPage, UNTITLED, useCommitBeforeLeave, usePageLabel } from '../state/app.ts';
import { t } from '../strings/index.ts';
import { mainKey } from '../lib/platform.ts';
import { audioBlock, bookmarkBlock, fileBlock, imageBlock, linkToPageBlock, pdfBlock, videoBlock } from './media.tsx';
import { DatabaseView } from '../components/database/DatabaseView.tsx';

function PageName({ pageId }: { pageId: string }) {
  const label = usePageLabel(pageId);
  if (label && !label.exists) return <span className="text-faint line-through" data-state="missing">{t.editor.pageNotFound}</span>;
  if (label?.trashed) {
    return (
      <span className="text-faint line-through" data-state="trashed">
        {t.editor.pageInTrash(label.title === '' ? UNTITLED : label.title)}
      </span>
    );
  }
  const title = label?.title ?? '';
  return (
    <>
      <span aria-hidden="true" className="inline-flex w-5 shrink-0 justify-center">
        {label?.iconEmoji ?? (label?.isDatabase ? <Table size={16} strokeWidth={1.75} /> : <FileText size={16} strokeWidth={1.75} />)}
      </span>
      <span className={title === '' ? 'text-faint' : undefined}>{title === '' ? UNTITLED : title}</span>
    </>
  );
}

/** The sub-page block: shows where a sub-page sits in its parent's body. Opens it on click. */
export const childPageBlock = createReactBlockSpec(
  { type: 'childPage', propSchema: { pageId: { default: '' } }, content: 'none' },
  {
    render: ({ block }) => (
      <button
        type="button"
        data-testid="child-page-block"
        data-page-id={block.props.pageId}
        className="flex w-full items-center gap-1 rounded-sm px-1 py-0.5 text-left font-medium text-fg underline decoration-border underline-offset-4 hover:bg-surface-hover"
        onClick={(e) => void (mainKey(e) ? openInNewTab(block.props.pageId) : openPage(block.props.pageId))}
        onAuxClick={(e) => {
          if (e.button === 1) void openInNewTab(block.props.pageId);
        }}
      >
        <PageName pageId={block.props.pageId} />
      </button>
    ),
  },
);

/**
 * The inline database block: shows a database inside this page (its views, toolbar and table).
 * Like the sub-page block, only the databases module makes one, and deleting it trashes the database.
 */
export const childDatabaseBlock = createReactBlockSpec(
  { type: 'childDatabase', propSchema: { databaseId: { default: '' } }, content: 'none' },
  {
    render: ({ block, editor }) => {
      const id = block.props.databaseId;
      return (
        <div className="my-1 w-full" data-testid="child-database-block" data-database-id={id} contentEditable={false}>
          {id === '' ? null : <InlineDatabase databaseId={id} readOnly={!editor.isEditable} />}
        </div>
      );
    },
  },
);

function InlineDatabase({ databaseId, readOnly }: { databaseId: string; readOnly: boolean }) {
  const label = usePageLabel(databaseId);
  if (label && !label.exists) return <span className="text-faint line-through" data-state="missing">{t.editor.pageNotFound}</span>;
  return <DatabaseView databaseId={databaseId} mode="inline" readOnly={readOnly} />;
}

/** A mention of a page inside a line of text. */
export const pageMention = createReactInlineContentSpec(
  { type: 'pageMention', propSchema: { pageId: { default: '' } }, content: 'none' },
  {
    render: ({ inlineContent }) => (
      <span
        role="link"
        tabIndex={-1}
        data-testid="page-mention"
        data-page-id={inlineContent.props.pageId}
        className="inline-flex cursor-pointer items-baseline gap-0.5 rounded-sm px-0.5 font-medium text-fg underline decoration-border underline-offset-4 hover:bg-surface-hover"
        onClick={(e) => {
          const label = labelOf(inlineContent.props.pageId);
          // a mention of a page that is gone or in the trash is not a link
          if (label && (!label.exists || label.trashed)) return;
          void (mainKey(e) ? openInNewTab(inlineContent.props.pageId) : openPage(inlineContent.props.pageId));
        }}
      >
        <PageName pageId={inlineContent.props.pageId} />
      </span>
    ),
  },
);

// ---------- date mention ----------

/** A date as people read it, in the computer's own language settings. */
export function formatDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

function DateChip({ date, editable, onChange }: { date: string; editable: boolean; onChange: (date: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <span className="relative inline-flex items-baseline" data-testid="date-mention" data-date={date}>
      <button
        type="button"
        aria-label={t.editor.date.change}
        disabled={!editable}
        className="rounded-sm px-0.5 text-muted underline decoration-border underline-offset-4 hover:bg-surface-hover"
        onClick={() => input.current?.showPicker?.()}
      >
        @{formatDate(date)}
      </button>
      <input
        ref={input}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={date}
        className="pointer-events-none absolute left-0 top-full size-0 opacity-0"
        onChange={(e) => {
          if (e.target.value !== '') onChange(e.target.value);
        }}
      />
    </span>
  );
}

export const dateMention = createReactInlineContentSpec(
  { type: 'dateMention', propSchema: { date: { default: '' } }, content: 'none' },
  {
    render: ({ inlineContent, updateInlineContent, editor }) => (
      <DateChip
        date={inlineContent.props.date}
        editable={editor.isEditable}
        onChange={(date) => updateInlineContent({ type: 'dateMention', props: { date } })}
      />
    ),
  },
);

// ---------- callout ----------

export const CALLOUT_EMOJI = ['💡', '📌', '⚠️', '✅', '❗', '📝', 'ℹ️', '🔥', '⭐', '❓', '📎', '🎯'];

const CALLOUT_BG: Record<string, string> = {
  default: 'bg-surface',
  gray: 'bg-block-gray-bg',
  brown: 'bg-block-brown-bg',
  red: 'bg-block-red-bg',
  orange: 'bg-block-orange-bg',
  yellow: 'bg-block-yellow-bg',
  green: 'bg-block-green-bg',
  blue: 'bg-block-blue-bg',
  purple: 'bg-block-purple-bg',
  pink: 'bg-block-pink-bg',
};

function EmojiButton({ value, editable, onPick }: { value: string; editable: boolean; onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = (): HTMLButtonElement[] => [...(box.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
  useEffect(() => {
    if (!open) return undefined;
    (items()[Math.max(0, CALLOUT_EMOJI.indexOf(value))] ?? items()[0])?.focus();
    const onDown = (e: PointerEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const onKeyDown = (e: ReactKeyboardEvent): void => {
    if (!open) return;
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 6, ArrowUp: -6 };
    if (e.key in step) list[at + (step[e.key] ?? 0)]?.focus();
    else if (e.key === 'Escape' || e.key === 'Tab') {
      setOpen(false);
      button.current?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <span ref={box} className="relative shrink-0" contentEditable={false} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        data-testid="callout-emoji"
        aria-label={t.editor.callout.pickEmoji}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!editable}
        className="flex size-7 items-center justify-center rounded-sm text-lg hover:bg-surface-hover"
        onClick={() => setOpen((o) => !o)}
      >
        {value}
      </button>
      {open ? (
        <span role="menu" className="absolute left-0 top-8 z-(--tk-z-popover) grid w-max grid-cols-6 gap-0.5 rounded-md border border-border bg-surface-raised p-1 shadow-md">
          {CALLOUT_EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              role="menuitem"
              className="flex size-7 items-center justify-center rounded-sm text-lg hover:bg-surface-hover"
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                onPick(e);
              }}
            >
              {e}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

export const calloutBlock = createReactBlockSpec(
  {
    type: 'callout',
    propSchema: {
      emoji: { default: '💡' },
      backgroundColor: { default: 'gray' },
      textColor: { default: 'default' },
    },
    content: 'inline',
  },
  {
    render: ({ block, editor, contentRef }) => (
      <div data-testid="callout" className={`flex w-full items-start gap-2 rounded-md px-3 py-3 ${CALLOUT_BG[block.props.backgroundColor] ?? 'bg-surface'}`}>
        <EmojiButton value={block.props.emoji} editable={editor.isEditable} onPick={(emoji) => editor.updateBlock(block, { props: { emoji } })} />
        <div ref={contentRef} className="min-w-0 flex-1 pt-0.5" />
      </div>
    ),
  },
);

// ---------- equation (block) ----------

function renderTex(expression: string): { html: string; error: boolean } {
  try {
    return { html: katex.renderToString(expression, { displayMode: true, throwOnError: true, output: 'html' }), error: false };
  } catch {
    return { html: '', error: true };
  }
}

function EquationView({ expression, editable, onChange }: { expression: string; editable: boolean; onChange: (expr: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(expression);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing) area.current?.focus();
  }, [editing]);
  const shown = editing ? draft : expression;
  const out = shown.trim() === '' ? null : renderTex(shown);
  const finish = (): void => {
    setEditing(false);
    if (draft !== expression) onChange(draft);
  };
  useCommitBeforeLeave(() => {
    if (editing) finish();
  });
  return (
    <div className="w-full" contentEditable={false} data-testid="equation">
      <button
        type="button"
        className="block w-full rounded-sm px-2 py-2 text-center hover:bg-surface-hover"
        aria-label={t.editor.equation.inputLabel}
        disabled={!editable}
        onClick={() => {
          setDraft(expression);
          setEditing(true);
        }}
      >
        {out === null ? (
          <span className="text-faint">{t.editor.equation.empty}</span>
        ) : out.error ? (
          <span className="text-danger">{t.editor.equation.error}</span>
        ) : (
          <span data-testid="equation-render" dangerouslySetInnerHTML={{ __html: out.html }} />
        )}
      </button>
      {editing ? (
        <div className="mt-1 flex items-start gap-2 rounded-md border border-border bg-surface-raised p-2">
          <textarea
            ref={area}
            data-testid="equation-input"
            aria-label={t.editor.equation.inputLabel}
            value={draft}
            rows={2}
            spellCheck={false}
            className="min-w-0 flex-1 resize-y rounded-sm border border-border-input bg-bg px-2 py-1 font-mono text-sm text-fg"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') {
                e.preventDefault();
                finish();
              }
            }}
            onBlur={finish}
          />
          <button type="button" className="h-(--tk-control-sm) rounded-md bg-accent px-2 text-sm text-on-accent hover:bg-accent-hover" onMouseDown={(e) => e.preventDefault()} onClick={finish}>
            {t.editor.equation.done}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export const equationBlock = createReactBlockSpec(
  { type: 'equation', propSchema: { expression: { default: '' } }, content: 'none' },
  {
    render: ({ block, editor }) => (
      <EquationView expression={block.props.expression} editable={editor.isEditable} onChange={(expression) => editor.updateBlock(block, { props: { expression } })} />
    ),
  },
);

// ---------- table of contents ----------

export interface Heading {
  id: string;
  level: number;
  text: string;
}

type Inline = { type: string; text?: string; content?: Inline[]; props?: Record<string, unknown> };
/** The words of a heading as they are read: link texts, page names and dates included. */
function wordsOf(content: readonly Inline[]): string {
  return content
    .map((n) => {
      if (n.type === 'link') return wordsOf(n.content ?? []);
      if (n.type === 'dateMention') return formatDate(String(n.props?.date ?? ''));
      if (n.type === 'pageMention') {
        const title = labelOf(String(n.props?.pageId ?? ''))?.title ?? '';
        return title === '' ? UNTITLED : title;
      }
      return n.text ?? '';
    })
    .join('');
}

/** The headings of a page, for Contents and the outline. */
export function headingsOf(blocks: readonly { id: string; type: string; props: Record<string, unknown>; content?: unknown; children?: unknown[] }[], out: Heading[] = []): Heading[] {
  for (const b of blocks) {
    if (b.type === 'heading' && Array.isArray(b.content)) out.push({ id: b.id, level: Number(b.props.level) || 1, text: wordsOf(b.content as Inline[]) });
    if (Array.isArray(b.children)) headingsOf(b.children as never, out);
  }
  return out;
}

function TableOfContents({ editor }: { editor: Parameters<Parameters<typeof useEditorChange>[0]>[0] }) {
  const [list, setList] = useState<Heading[]>(() => headingsOf(editor.document as never));
  const timer = useRef<number | null>(null);
  // a moment after the typing, not on every key: it reads the whole page
  useEditorChange(() => {
    timer.current ??= window.setTimeout(() => {
      timer.current = null;
      try {
        setList(headingsOf(editor.document as never));
      } catch {
        // the page was left meanwhile
      }
    }, 150);
  }, editor);
  useEffect(() => () => window.clearTimeout(timer.current ?? undefined), []);
  if (list.length === 0) return <div className="py-1 text-sm text-faint" contentEditable={false}>{t.editor.toc.empty}</div>;
  return (
    <nav aria-label={t.editor.toc.label} contentEditable={false} data-testid="toc" className="w-full py-1">
      {list.map((h) => (
        <button
          key={h.id}
          type="button"
          data-testid="toc-item"
          style={{ paddingInlineStart: `${(h.level - 1) * 16 + 4}px` }}
          className="block w-full rounded-sm py-0.5 text-left text-sm text-muted underline decoration-border underline-offset-4 hover:bg-surface-hover hover:text-fg"
          onClick={() => {
            editor.setTextCursorPosition(h.id, 'end');
            editor.focus();
            document.querySelector(`[data-id="${h.id}"]`)?.scrollIntoView({ block: 'center' });
          }}
        >
          {h.text === '' ? t.editor.placeholders.heading : h.text}
        </button>
      ))}
    </nav>
  );
}

export const tableOfContentsBlock = createReactBlockSpec(
  { type: 'tableOfContents', propSchema: {}, content: 'none' },
  { render: ({ editor }) => <TableOfContents editor={editor as never} /> },
);

// ---------- code block: our language list ----------

export const CODE_LANGUAGES: Record<string, { name: string; aliases?: string[] }> = {
  text: { name: 'Plain text', aliases: ['txt', 'plain'] },
  bash: { name: 'Bash', aliases: ['sh', 'shell'] },
  c: { name: 'C' },
  cpp: { name: 'C++', aliases: ['c++'] },
  csharp: { name: 'C#', aliases: ['cs', 'c#'] },
  css: { name: 'CSS' },
  go: { name: 'Go' },
  html: { name: 'HTML' },
  java: { name: 'Java' },
  javascript: { name: 'JavaScript', aliases: ['js'] },
  json: { name: 'JSON' },
  kotlin: { name: 'Kotlin' },
  markdown: { name: 'Markdown', aliases: ['md'] },
  php: { name: 'PHP' },
  powershell: { name: 'PowerShell', aliases: ['ps1'] },
  python: { name: 'Python', aliases: ['py'] },
  ruby: { name: 'Ruby', aliases: ['rb'] },
  rust: { name: 'Rust', aliases: ['rs'] },
  sql: { name: 'SQL' },
  swift: { name: 'Swift' },
  typescript: { name: 'TypeScript', aliases: ['ts'] },
  vba: { name: 'VBA', aliases: ['vb'] },
  xml: { name: 'XML' },
  yaml: { name: 'YAML', aliases: ['yml'] },
};

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    paragraph: defaultBlockSpecs.paragraph,
    heading: createHeadingBlockSpec({ levels: [1, 2, 3] }),
    bulletListItem: defaultBlockSpecs.bulletListItem,
    numberedListItem: defaultBlockSpecs.numberedListItem,
    checkListItem: defaultBlockSpecs.checkListItem,
    toggleListItem: defaultBlockSpecs.toggleListItem,
    quote: defaultBlockSpecs.quote,
    codeBlock: createCodeBlockSpec({ defaultLanguage: 'text', supportedLanguages: CODE_LANGUAGES }),
    divider: defaultBlockSpecs.divider,
    table: defaultBlockSpecs.table,
    childPage: childPageBlock(),
    childDatabase: childDatabaseBlock(),
    callout: calloutBlock(),
    equation: equationBlock(),
    tableOfContents: tableOfContentsBlock(),
    columnList: ColumnListBlock,
    column: ColumnBlock,
    // M4. Order matters for pasted and dropped files: the last block that accepts a file wins,
    // so `file` (accepts everything) comes before the specific ones.
    file: fileBlock(),
    image: imageBlock(),
    video: videoBlock(),
    audio: audioBlock(),
    pdf: pdfBlock(),
    bookmark: bookmarkBlock(),
    linkToPage: linkToPageBlock(),
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    pageMention,
    dateMention,
  },
});

export type NotesEditor = typeof schema.BlockNoteEditor;
export type NotesBlock = typeof schema.Block;
export type NotesPartialBlock = typeof schema.PartialBlock;
