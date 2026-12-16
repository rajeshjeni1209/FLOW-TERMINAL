import { LineStyle, type CreatePriceLineOptions } from 'lightweight-charts';
import type { PriceLevel } from '@flow/shared';

const KEY = new Set(['PDH', 'PDL', 'ORH', 'ORL']);
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Short name: "S ×3" / "R ×4 D" for swing zones (relative to `ref`), the level kind otherwise. */
export function levelName(l: PriceLevel, ref: number | null): string {
  if (l.kind !== 'ZONE' || !l.zone) return l.kind;
  return `${ref != null && l.price > ref ? 'R' : 'S'} ×${l.zone.touches}${l.zone.daily ? ' D' : ''}`;
}

/**
 * Chart price line for a level. Swing zones (price-action S/R) are the main lines: solid, thicker when stronger, with an
 * axis label. Previous-day / opening-range levels are solid; pivots, PDC and round numbers are thin dotted grey.
 */
export function levelLine(l: PriceLevel, ref: number | null): CreatePriceLineOptions {
  const up = css('--up'), down = css('--down'), grey = css('--text-3');
  const side = ref != null && l.price > ref ? down : up;
  if (l.kind === 'ZONE') return { price: l.price / 100, title: levelName(l, ref), color: side, lineStyle: LineStyle.Solid,
    lineWidth: (l.zone && l.zone.strength >= 5 ? 3 : 2) as 2 | 3, axisLabelVisible: true };
  const minor = l.kind === 'ROUND' || l.kind === 'P' || l.kind === 'PDC' || l.kind.startsWith('R') || l.kind.startsWith('S');
  return { price: l.price / 100, title: l.kind, color: KEY.has(l.kind) ? side : minor ? grey : side, lineWidth: 1,
    lineStyle: KEY.has(l.kind) ? LineStyle.Dashed : LineStyle.Dotted, axisLabelVisible: KEY.has(l.kind) };
}
