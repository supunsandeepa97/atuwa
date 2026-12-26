// The window's side of the command channel. Unwraps the reply envelope: a refusal from the
// data layer becomes a CommandError that still carries its code ('stale', 'not_found', ...).
import type { AppEventName, AppEvents, CommandInput, CommandName, CommandOutput, ErrorCode, NotesBridge } from '../../../shared/api.ts';

declare global {
  interface Window {
    notes: NotesBridge;
  }
}

export class CommandError extends Error {
  code: ErrorCode;
  detail: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, detail: Record<string, unknown>) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
    this.detail = detail;
  }
}

export async function call<K extends CommandName>(
  name: K,
  ...args: CommandInput<K> extends undefined ? [] : [input: CommandInput<K>]
): Promise<CommandOutput<K>> {
  const reply = await window.notes.invoke(name, args[0] as CommandInput<K>);
  if (reply.ok) return reply.value;
  throw new CommandError(reply.code, reply.message, reply.detail);
}

export function onEvent<E extends AppEventName>(event: E, handler: (payload: AppEvents[E]) => void): () => void {
  return window.notes.on(event, handler);
}

export function isCommandError(err: unknown, code?: ErrorCode): err is CommandError {
  return err instanceof CommandError && (code === undefined || err.code === code);
}
