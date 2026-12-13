import { limaDate, limaStartOfDay } from '../../common/time/lima';

/** Minutos desde las 00:00 de Lima de un `HH:mm`. */
export const clockMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Minutos desde las 00:00 de Lima del instante. */
export const limaMinutes = (instant: Date): number =>
  Math.round(
    (instant.getTime() - limaStartOfDay(limaDate(instant)).getTime()) / 60_000,
  );

export interface RuleBlock {
  id: string;
  position: number;
  startTime: string;
  endTime: string;
  optional: boolean;
  transferMinutes: number | null;
  tourRefIds: string[];
}

/**
 * Bloques cuyo traslado se recorre al pasar de `from` a `to` (posiciones `(from, to]`):
 * si se salta un bloque, su traslado igual se hace.
 */
export const between = <B extends { position: number }>(
  blocks: B[],
  from: B,
  to: B,
): B[] =>
  blocks.filter((b) => b.position > from.position && b.position <= to.position);

export interface RuleSegment {
  blockId: string;
  tourRefId: string;
  startsAt: Date;
  durationHours: number | null;
}

/**
 * Primer motivo por el que la elección no cumple la plantilla, o `null` si la cumple:
 * un tour por bloque y de ese bloque, todos el mismo día, cada salida dentro de la
 * ventana de su bloque, los bloques obligatorios elegidos, el mínimo de tours y,
 * entre dos tours seguidos, tiempo para terminar el primero y hacer el traslado.
 */
export function fullDayViolation(
  plan: { minTours: number; blocks: RuleBlock[] },
  segments: RuleSegment[],
): string | null {
  const byId = new Map(plan.blocks.map((b) => [b.id, b]));
  const seen = new Set<string>();
  for (const s of segments) {
    const block = byId.get(s.blockId);
    if (!block) return 'Unknown block for this plan';
    if (seen.has(s.blockId)) return 'Only one tour per block';
    seen.add(s.blockId);
    if (!block.tourRefIds.includes(s.tourRefId)) {
      return 'Tour is not offered in this block';
    }
    const at = limaMinutes(s.startsAt);
    if (
      at < clockMinutes(block.startTime) ||
      at >= clockMinutes(block.endTime)
    ) {
      return 'Departure is outside the block time window';
    }
  }
  if (segments.length < plan.minTours) return 'Not enough tours for a full day';
  if (new Set(segments.map((s) => limaDate(s.startsAt))).size > 1) {
    return 'All tours must be on the same day';
  }
  const missing = plan.blocks.find((b) => !b.optional && !seen.has(b.id));
  if (missing) return 'A required block has no tour';

  const ordered = [...segments].sort(
    (a, b) => byId.get(a.blockId)!.position - byId.get(b.blockId)!.position,
  );
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const next = ordered[i];
    const transfer = between(
      plan.blocks,
      byId.get(prev.blockId)!,
      byId.get(next.blockId)!,
    ).reduce((sum, block) => sum + (block.transferMinutes ?? 0), 0);
    const ready =
      prev.startsAt.getTime() +
      ((prev.durationHours ?? 0) * 60 + transfer) * 60_000;
    if (next.startsAt.getTime() < ready) {
      return 'Not enough time between tours';
    }
  }
  return null;
}

/** Descuento del full day sobre los tours (no el traslado), redondeado a la unidad menor. */
export const fullDayDiscount = (
  toursCents: number,
  tours: number,
  plan: { discountPercent: number; minTours: number },
): number =>
  tours >= Math.max(2, plan.minTours)
    ? Math.round((toursCents * plan.discountPercent) / 100)
    : 0;

/**
 * Reparte el descuento del día entre los tours según lo que cuesta cada uno;
 * el último absorbe el redondeo, así la suma es exacta.
 */
export function splitDiscount(
  tourCents: number[],
  discountCents: number,
): number[] {
  const total = tourCents.reduce((sum, c) => sum + c, 0);
  if (total === 0) return tourCents.map(() => 0);
  const shares = tourCents.map((c) => Math.floor((discountCents * c) / total));
  shares[shares.length - 1] +=
    discountCents - shares.reduce((s, c) => s + c, 0);
  return shares;
}
