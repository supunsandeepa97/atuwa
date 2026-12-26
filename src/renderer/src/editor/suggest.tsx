// The lists that open with "/" and "@". The list for the letters just typed arrives a moment later.
// An Enter pressed before that used to choose from the list before it: "@Chi" and a quick Enter
// put today's date on the page instead of the page Child. Now that Enter, and what is typed after
// it, waits until the right list is there.
import { Fragment, useEffect, useMemo, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { SuggestionMenuController, useComponentsContext, useDictionary } from '@blocknote/react';
import type { DefaultReactSuggestionItem, SuggestionMenuProps } from '@blocknote/react';
import { SuggestionMenu as suggestionMenu } from '@blocknote/core/extensions';
import type { NotesEditor } from './schema.tsx';

type GetItems = (query: string) => Promise<DefaultReactSuggestionItem[]>;

/** No list takes this long; after it the keys go on without one. */
const GIVE_UP_MS = 2000;

export interface Suggest {
  /** Takes a key pressed in the editor; true when it was put aside. Call before the editor sees it. */
  hold: (e: KeyboardEvent) => boolean;
  /** Which list (its opening letter and the letters typed) is on screen now; null for none. */
  drawn: (key: string | null) => void;
}

/** One per editor. */
export function useSuggest(editor: NotesEditor): Suggest {
  const suggest = useMemo(() => {
    let onScreen: string | null = null;
    let waiting: string[] = [];
    let timer = 0;

    const open = () => {
      const s = editor.getExtension(suggestionMenu)?.store.state;
      return s?.show ? s : null;
    };
    /** The list the letters ask for. The emoji list (":") is the editor's own: it is never waited for. */
    const wanted = (): string | null => {
      const s = open();
      return s && (s.triggerCharacter === '/' || s.triggerCharacter === '@') ? s.triggerCharacter + s.query : null;
    };

    const ready = (): boolean => {
      const want = wanted();
      return want === null || want === onScreen;
    };

    /** Plays the keys put aside, up to an Enter that has to wait for the next list. */
    const go = (gaveUp = false): void => {
      window.clearTimeout(timer);
      const keys = waiting;
      waiting = [];
      try {
        const view = editor._tiptapEditor.view;
        for (let i = 0; i < keys.length; i += 1) {
          const key = keys[i]!;
          if (key === 'Enter' && !ready() && !(gaveUp && i === 0)) {
            waiting = keys.slice(i);
            timer = window.setTimeout(() => go(true), GIVE_UP_MS);
            return;
          }
          // the open list listens for Enter on the editor itself
          if (key === 'Enter' && open() !== null) view.dom.dispatchEvent(new window.KeyboardEvent('keydown', { key, code: key, keyCode: 13, bubbles: true, cancelable: true }));
          else if (key === 'Enter' || key === 'Backspace') editor._tiptapEditor.commands.keyboardShortcut(key);
          else {
            // as typed: a "/" or "@" among them opens its list
            const { from, to } = view.state.selection;
            const insert = () => view.state.tr.insertText(key, from, to);
            if (view.someProp('handleTextInput', (f) => f(view, from, to, key, insert)) !== true) view.dispatch(insert());
          }
        }
      } catch {
        // the page was closed meanwhile
      }
    };

    return {
      hold: (e: KeyboardEvent): boolean => {
        if (!e.nativeEvent.isTrusted || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return false;
        if (waiting.length === 0) {
          if (e.key !== 'Enter' || e.shiftKey || ready()) return false;
          timer = window.setTimeout(() => go(true), GIVE_UP_MS);
        } else if (e.key.length !== 1 && e.key !== 'Enter' && e.key !== 'Backspace') return false;
        waiting.push(e.key);
        e.preventDefault();
        e.stopPropagation();
        return true;
      },
      drawn: (key: string | null): void => {
        onScreen = key;
        if (waiting.length === 0) return;
        // after the list has hooked itself up to the keys, which it does right after this
        window.setTimeout(() => {
          if (waiting.length > 0 && ready()) go();
        }, 0);
      },
    };
  }, [editor]);
  return suggest;
}

/** The list as BlockNote draws it. (Its own does not come with the package, and it mixes up two pages of one name.) */
function List({ items, loadingState, selectedIndex, onItemClick }: SuggestionMenuProps<DefaultReactSuggestionItem>) {
  const Menu = useComponentsContext()!.SuggestionMenu;
  const dict = useDictionary();
  return (
    <Menu.Root id="bn-suggestion-menu" className="bn-suggestion-menu">
      {items.map((item, i) => (
        <Fragment key={i}>
          {item.group !== undefined && item.group !== items[i - 1]?.group && <Menu.Label className="bn-suggestion-menu-label">{item.group}</Menu.Label>}
          <Menu.Item
            className={item.size === 'small' ? 'bn-suggestion-menu-item bn-suggestion-menu-item-small' : 'bn-suggestion-menu-item'}
            item={item}
            id={`bn-suggestion-menu-item-${i}`}
            isSelected={i === selectedIndex}
            onClick={() => onItemClick?.(item)}
          />
        </Fragment>
      ))}
      {items.length === 0 && loadingState !== 'loading-initial' && (
        <Menu.EmptyItem className="bn-suggestion-menu-item">{dict.suggestion_menu.no_items_title}</Menu.EmptyItem>
      )}
      {loadingState !== 'loaded' && <Menu.Loader className="bn-suggestion-menu-loader" />}
    </Menu.Root>
  );
}

export function SuggestList({ suggest, trigger, getItems }: { suggest: Suggest; trigger: string; getItems: GetItems }) {
  const latest = useRef(getItems);
  useEffect(() => {
    latest.current = getItems;
  });
  const { load, Listed } = useMemo(() => {
    const askedFor = new WeakMap<DefaultReactSuggestionItem[], string>();
    return {
      load: async (query: string): Promise<DefaultReactSuggestionItem[]> => {
        const items = await latest.current(query);
        askedFor.set(items, trigger + query);
        return items;
      },
      Listed: (props: SuggestionMenuProps<DefaultReactSuggestionItem>) => {
        const { items } = props;
        useEffect(() => {
          suggest.drawn(askedFor.get(items) ?? null);
        }, [items]);
        useEffect(() => () => suggest.drawn(null), []);
        return <List {...props} />;
      },
    };
  }, [suggest, trigger]);
  return <SuggestionMenuController triggerCharacter={trigger} getItems={load} suggestionMenuComponent={Listed} />;
}
