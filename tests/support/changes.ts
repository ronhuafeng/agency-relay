import type { DatabaseSync } from "node:sqlite";

/** The objects one recorded change names, as sorted "type:id" strings. */
export function changeSubjects(sqlite: DatabaseSync, changeId: string): string[] {
  return (sqlite.prepare("SELECT subject_type || ':' || subject_id AS s FROM control_change_subjects WHERE change_id = ? ORDER BY s")
    .all(changeId) as Array<{ s: string }>).map(row => row.s);
}

/** Every change that names one object; `seq` orders them as they were recorded. */
export const CHANGES_ABOUT = `SELECT c.rowid AS seq, c.* FROM control_changes c
  JOIN control_change_subjects s ON s.change_id = c.id AND s.subject_type = ? AND s.subject_id = ?`;

/** A select-list column: the objects of the change row it is evaluated on, as sorted "type:id,…". */
export const SUBJECT_LIST = `(SELECT group_concat(s, ',') FROM (SELECT subject_type || ':' || subject_id AS s
  FROM control_change_subjects WHERE change_id = control_changes.id ORDER BY s)) AS subjects`;
