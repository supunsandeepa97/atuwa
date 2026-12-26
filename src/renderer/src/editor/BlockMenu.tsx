// The block menu: opens from the block handle (the dotted grip left of a block).
// Turn into, colour, duplicate, move up and down, move to another page, delete.
import { SideMenuExtension } from '@blocknote/core/extensions';
import {
  BlockColorsItem,
  DragHandleMenu,
  RemoveBlockItem,
  TableColumnHeaderItem,
  TableRowHeaderItem,
  useBlockNoteEditor,
  useComponentsContext,
  useExtensionState,
  usePortalElement,
} from '@blocknote/react';
import { openBlockMove } from '../state/app.ts';
import { t } from '../strings/index.ts';
import type { NotesEditor } from './schema.tsx';

type AnyBlock = { id: string; type: string; props: Record<string, unknown>; content?: unknown; children?: AnyBlock[] };

/** A copy of a block with no ids, so the editor gives the copy new ones. */
export function withoutIds(block: AnyBlock): Record<string, unknown> {
  const { id: _id, children, ...rest } = block;
  return { ...rest, children: (children ?? []).map(withoutIds) };
}

/** What "Turn into" offers: a block with text can become any other block with text. */
const TURN_INTO: { label: string; type: string; props?: Record<string, unknown> }[] = [
  { label: t.editor.slash.paragraph!.title, type: 'paragraph' },
  { label: t.editor.slash.heading!.title, type: 'heading', props: { level: 1 } },
  { label: t.editor.slash.heading_2!.title, type: 'heading', props: { level: 2 } },
  { label: t.editor.slash.heading_3!.title, type: 'heading', props: { level: 3 } },
  { label: t.editor.slash.bullet_list!.title, type: 'bulletListItem' },
  { label: t.editor.slash.numbered_list!.title, type: 'numberedListItem' },
  { label: t.editor.slash.check_list!.title, type: 'checkListItem' },
  { label: t.editor.slash.toggle_list!.title, type: 'toggleListItem' },
  { label: t.editor.slash.quote!.title, type: 'quote' },
  { label: t.editor.custom.callout.title, type: 'callout' },
  { label: t.editor.slash.code_block!.title, type: 'codeBlock' },
];

const TEXT_TYPES = new Set(['paragraph', 'heading', 'bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem', 'quote', 'callout', 'codeBlock']);

/** Blocks the menu acts on: the selected blocks when the grip's block is among them, else that block. */
function targets(editor: NotesEditor, block: AnyBlock): AnyBlock[] {
  const sel = editor.getSelection()?.blocks as AnyBlock[] | undefined;
  return sel && sel.some((b) => b.id === block.id) ? sel : [block];
}

export function moveBlock(editor: NotesEditor, blockId: string, dir: 'up' | 'down'): void {
  const block = editor.getBlock(blockId) as AnyBlock | undefined;
  if (!block) return;
  const other = (dir === 'up' ? editor.getPrevBlock(blockId) : editor.getNextBlock(blockId)) as AnyBlock | undefined;
  if (!other) return;
  editor.transact(() => {
    editor.removeBlocks([blockId]);
    editor.insertBlocks([block as never], other.id, dir === 'up' ? 'before' : 'after');
  });
}

export function makeBlockMenu(opts: { pageId: string; moveToPage: (blockIds: string[], targetPageId: string) => Promise<void> }) {
  return function BlockMenu() {
    const Components = useComponentsContext()!;
    const editor = useBlockNoteEditor() as unknown as NotesEditor;
    const portal = usePortalElement();
    const block = useExtensionState(SideMenuExtension, { editor: editor as never, selector: (s) => s?.block }) as AnyBlock | undefined;
    if (block === undefined) return null;
    const m = t.editor.blockMenu;
    const sub = (label: string, testId: string, children: React.ReactNode) => (
      <Components.Generic.Menu.Root position="right" sub portalElement={portal}>
        <Components.Generic.Menu.Trigger sub>
          <Components.Generic.Menu.Item className="bn-menu-item" subTrigger>
            <span data-testid={testId}>{label}</span>
          </Components.Generic.Menu.Item>
        </Components.Generic.Menu.Trigger>
        <Components.Generic.Menu.Dropdown sub className="bn-menu-dropdown">
          {children}
        </Components.Generic.Menu.Dropdown>
      </Components.Generic.Menu.Root>
    );
    return (
      <DragHandleMenu>
        {TEXT_TYPES.has(block.type)
          ? sub(
              m.turnInto,
              'block-menu-turn-into',
              TURN_INTO.map((o) => (
                <Components.Generic.Menu.Item
                  key={o.label}
                  className="bn-menu-item"
                  checked={block.type === o.type && (o.props?.level === undefined || block.props.level === o.props.level)}
                  onClick={() => {
                    for (const b of targets(editor, block)) {
                      if (TEXT_TYPES.has(b.type)) editor.updateBlock(b.id, { type: o.type, props: o.props ?? {} } as never);
                    }
                  }}
                >
                  {o.label}
                </Components.Generic.Menu.Item>
              )),
            )
          : null}
        <BlockColorsItem>{m.colour}</BlockColorsItem>
        <Components.Generic.Menu.Item
          className="bn-menu-item"
          onClick={() => {
            const list = targets(editor, block);
            editor.insertBlocks(list.map(withoutIds) as never, list[list.length - 1]!.id, 'after');
          }}
        >
          <span data-testid="block-menu-duplicate">{m.duplicate}</span>
        </Components.Generic.Menu.Item>
        <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => moveBlock(editor, block.id, 'up')}>
          <span data-testid="block-menu-up">{m.moveUp}</span>
        </Components.Generic.Menu.Item>
        <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => moveBlock(editor, block.id, 'down')}>
          <span data-testid="block-menu-down">{m.moveDown}</span>
        </Components.Generic.Menu.Item>
        {block.type !== 'childPage' && block.type !== 'childDatabase' ? (
          <Components.Generic.Menu.Item
            className="bn-menu-item"
            onClick={() => {
              const ids = targets(editor, block).filter((b) => b.type !== 'childPage' && b.type !== 'childDatabase').map((b) => b.id);
              openBlockMove({ fromPageId: opts.pageId, run: (target) => void opts.moveToPage(ids, target) });
            }}
          >
            <span data-testid="block-menu-move-to">{m.moveTo}</span>
          </Components.Generic.Menu.Item>
        ) : null}
        <RemoveBlockItem>
          <span data-testid="block-menu-delete">{m.delete}</span>
        </RemoveBlockItem>
        <TableRowHeaderItem>{t.editor.tableMenu.headerRow}</TableRowHeaderItem>
        <TableColumnHeaderItem>{t.editor.tableMenu.headerColumn}</TableColumnHeaderItem>
      </DragHandleMenu>
    );
  };
}
