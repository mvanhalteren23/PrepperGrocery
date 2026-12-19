/**
 * Per-field last-write-wins rows — SPEC 2.4.
 *
 * Every field remembers the HLC of the edit that set it. An incoming edit wins
 * only if its HLC is later. Deletes are a separate HLC: a row is deleted while its
 * delete HLC is later than every field edit, so an edit made after a delete revives
 * the row, and a delete made after every edit wins. All decisions come from HLC
 * maxima, so applying the same ops in any order gives the same row.
 *
 * The server (sync_push) implements the same rules in SQL; keep them identical.
 */
import { compareHlc } from "./hlc";

export interface LwwRow {
  id: string;
  values: Record<string, unknown>;
  /** HLC of the edit that last set each field. */
  fieldHlc: Record<string, string>;
  /** Latest delete HLC seen, or null. */
  deletedHlc: string | null;
}

export type RowOp =
  | { op: "create"; row_id: string; hlc: string; values: Record<string, unknown> }
  | { op: "patch"; row_id: string; hlc: string; field: string; value: unknown }
  | { op: "delete"; row_id: string; hlc: string };

const later = (a: string | null | undefined, b: string) => !a || compareHlc(b, a) > 0;

function setField(row: LwwRow, field: string, value: unknown, hlc: string): void {
  const current = row.fieldHlc[field];
  // Equal HLCs only happen for the same op replayed; keep the first value.
  if (later(current, hlc)) {
    row.values[field] = value;
    row.fieldHlc[field] = hlc;
  }
}

/** Apply one op to a row (or to nothing yet). Returns a new row; never mutates the input. */
export function applyRowOp(row: LwwRow | undefined, op: RowOp): LwwRow {
  const next: LwwRow = row
    ? { id: row.id, values: { ...row.values }, fieldHlc: { ...row.fieldHlc }, deletedHlc: row.deletedHlc }
    : { id: op.row_id, values: {}, fieldHlc: {}, deletedHlc: null };

  switch (op.op) {
    case "create":
      // A create is a set of field edits at one HLC, so it commutes with patches.
      for (const [field, value] of Object.entries(op.values)) setField(next, field, value, op.hlc);
      break;
    case "patch":
      setField(next, op.field, op.value, op.hlc);
      break;
    case "delete":
      if (later(next.deletedHlc, op.hlc)) next.deletedHlc = op.hlc;
      break;
  }
  return next;
}

/** Latest HLC of any field edit, or null for a row that only has a delete. */
export function lastEditHlc(row: LwwRow): string | null {
  let max: string | null = null;
  for (const h of Object.values(row.fieldHlc)) if (!max || compareHlc(h, max) > 0) max = h;
  return max;
}

/** SPEC 2.4: delete wins if its HLC is later than every edit; otherwise the edit revives the row. */
export function isDeleted(row: LwwRow): boolean {
  if (!row.deletedHlc) return false;
  const edit = lastEditHlc(row);
  return !edit || compareHlc(row.deletedHlc, edit) > 0;
}

/** Fold a set of ops into rows by id. Order of `ops` does not matter. */
export function foldRowOps(ops: readonly RowOp[], start: ReadonlyMap<string, LwwRow> = new Map()): Map<string, LwwRow> {
  const rows = new Map(start);
  for (const op of ops) rows.set(op.row_id, applyRowOp(rows.get(op.row_id), op));
  return rows;
}
