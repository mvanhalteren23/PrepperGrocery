/**
 * FIFO lot selection — SPEC 2.5.
 *
 * When a change names a catalog item but not a lot (barcode "used one", photo diff,
 * MCP, quick consume), it is split across that item's lots in the zone:
 * earliest date_value first, then oldest created_at. Lots with no date go last.
 * The same order decides which lot a rotation moves out of long-term storage.
 */

export interface FifoLot {
  id: string;
  /** Current derived quantity in packages. */
  qty: number;
  /** ISO date (YYYY-MM-DD) or null when the lot has no date. */
  date_value: string | null;
  /** ISO timestamp. */
  created_at: string;
}

export interface FifoPlan {
  takes: { lot_id: string; qty: number }[];
  /** Amount that could not be taken because stock ran out (0 when fully covered). */
  shortfall: number;
}

const toMilli = (n: number) => Math.round(n * 1000);
const fromMilli = (m: number) => m / 1000;

/** The FIFO order itself, for rotation and display. */
export function fifoOrder<T extends FifoLot>(lots: readonly T[]): T[] {
  return [...lots].sort((a, b) => {
    if (a.date_value !== b.date_value) {
      if (a.date_value === null) return 1;
      if (b.date_value === null) return -1;
      return a.date_value < b.date_value ? -1 : 1;
    }
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Plan how to take `amount` packages from `lots`. Never takes more than a lot holds. */
export function planFifoTake(lots: readonly FifoLot[], amount: number): FifoPlan {
  if (!(amount > 0)) throw new RangeError(`amount must be positive, got ${amount}`);
  let remaining = toMilli(amount);
  const takes: FifoPlan["takes"] = [];
  for (const lot of fifoOrder(lots)) {
    if (remaining <= 0) break;
    const available = toMilli(lot.qty);
    if (available <= 0) continue;
    const take = Math.min(available, remaining);
    takes.push({ lot_id: lot.id, qty: fromMilli(take) });
    remaining -= take;
  }
  return { takes, shortfall: fromMilli(Math.max(0, remaining)) };
}
