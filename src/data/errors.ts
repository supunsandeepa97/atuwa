// One error type for every rule the data layer refuses. The window shows a message per code.
export type DataErrorCode =
  | 'not_found' // the page, block or file does not exist
  | 'inside_itself' // a page cannot be moved inside itself or its own sub-page
  | 'target_trashed' // the target page is in the trash
  | 'in_trash' // the page itself is in the trash and cannot be changed
  | 'not_in_trash' // restore or delete-forever on a page that is not trashed
  | 'stale' // the page changed since the editor last loaded it
  | 'invalid' // bad input: unknown block type, bad order key, bad id, bad JSON
  | 'in_use' // a file is still used by a block
  | 'locked'; // the page is locked

export class DataError extends Error {
  code: DataErrorCode;
  detail: Record<string, unknown>;

  constructor(code: DataErrorCode, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.name = 'DataError';
    this.code = code;
    this.detail = detail;
  }
}

export function fail(code: DataErrorCode, message: string, detail: Record<string, unknown> = {}): never {
  throw new DataError(code, message, detail);
}

export function isDataError(err: unknown, code?: DataErrorCode): err is DataError {
  return err instanceof DataError && (code === undefined || err.code === code);
}
