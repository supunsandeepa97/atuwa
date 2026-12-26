// Rename, recolour and delete the options of a select, multi-select or status property.
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Property, SelectOption } from '../../../../data/dbtypes.ts';
import { OPTION_COLOURS } from '../../../../data/dbtypes.ts';
import { call } from '../../lib/bridge.ts';
import { useCommitBeforeLeave } from '../../state/app.ts';
import { t } from '../../strings/index.ts';

const d = t.db;

export function OptionList({ prop, onDelete }: { prop: Property; onDelete: (option: SelectOption) => void }) {
  const [error, setError] = useState<string | null>(null);
  const list = (prop.config as { options?: SelectOption[] }).options ?? [];
  return (
    <div data-testid="option-list" className="flex flex-col gap-1 p-1">
      {list.length === 0 ? <p className="px-1 py-1 text-xs text-faint">{d.options.none}</p> : null}
      {list.map((o) => (
        <OptionLine key={o.id} prop={prop} option={o} onError={setError} onDelete={() => onDelete(o)} canDelete={prop.type !== 'status' || list.length > 1} />
      ))}
      {error !== null ? (
        <p role="alert" data-testid="option-error" className="px-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function OptionLine({ prop, option, onError, onDelete, canDelete }: { prop: Property; option: SelectOption; onError: (text: string | null) => void; onDelete: () => void; canDelete: boolean }) {
  const [name, setName] = useState(option.name);
  const update = async (patch: { name?: string; colour?: string }): Promise<boolean> => {
    try {
      await call('property.updateOption', { propertyId: prop.id, optionId: option.id, ...patch });
      onError(null);
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };
  const commit = async (): Promise<boolean> => (name.trim() === option.name ? true : update({ name: name.trim() }));
  useCommitBeforeLeave(commit);
  return (
    <div className="flex items-center gap-1" data-testid="option-line">
      <input
        aria-label={d.options.name}
        data-testid="option-name"
        value={name}
        className="h-8 min-w-0 flex-1 rounded-md border border-border-input bg-bg px-2 text-sm text-fg outline-none focus-visible:border-accent"
        onChange={(e) => setName(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void commit();
          }
        }}
      />
      <select
        aria-label={d.options.colour(option.name)}
        data-testid="option-colour"
        value={option.colour}
        className="h-8 w-24 rounded-md border border-border-input bg-bg px-1.5 text-sm text-fg outline-none focus-visible:border-accent"
        onChange={(e) => void update({ colour: e.target.value })}
      >
        {OPTION_COLOURS.map((c) => (
          <option key={c} value={c}>
            {d.colours[c]}
          </option>
        ))}
      </select>
      <button
        type="button"
        data-testid="option-delete"
        disabled={!canDelete}
        aria-label={d.options.deleteOne(option.name)}
        title={d.options.deleteOne(option.name)}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-hover disabled:text-disabled"
        onClick={onDelete}
      >
        <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}
