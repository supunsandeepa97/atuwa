// The words shown when the app cannot start. Without them a double click on the icon did nothing at
// all: the reason only went to a log nobody sees. Pure, so it is unit tested.

export interface StartProblem {
  message: string;
  detail: string;
}

export function startProblem(err: unknown, dataDir: string): StartProblem {
  const text = err instanceof Error ? err.message : String(err);
  const code = String((err as { code?: unknown } | null)?.code ?? '');
  const where = `Your notes are in:\n${dataDir}`;
  if (/newer version/i.test(text)) return { message: 'These notes were last used with a newer version of Atuwa.', detail: `Install the newest version to open them. Nothing was changed.\n\n${where}` };
  if (/malformed|not a database|corrupt/i.test(text)) {
    return {
      message: 'The notes file is damaged and cannot be opened.',
      detail: `Do not delete anything. Daily copies are in the "backups" folder next to it: close Atuwa, rename notes.db to notes-damaged.db, then copy the newest backup there and name it notes.db.\n\n${where}`,
    };
  }
  if (/locked|busy/i.test(text)) return { message: 'Another program is using the notes file.', detail: `Close it (a backup or sync program, for example) and start Atuwa again.\n\n${where}` };
  if (/readonly|read-only|unable to open/i.test(text) || /^(EACCES|EPERM|EROFS)$/.test(code)) {
    return { message: 'Atuwa cannot write to its notes folder.', detail: `Check that the folder is not read-only and that no security program blocks it, then start Atuwa again.\n\n${where}` };
  }
  if (/full/i.test(text) || code === 'ENOSPC') return { message: 'The disk is full, so Atuwa cannot open your notes safely.', detail: `Free some space and start Atuwa again.\n\n${where}` };
  return { message: 'Atuwa could not start.', detail: `${text}\n\n${where}` };
}
