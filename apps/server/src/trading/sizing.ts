import { roundTripCharges } from '../backtest/charges.js';
import type { RiskSettings, SizingInput, SizingResult } from './types.js';

const floorToLot = (q: number, lot: number) => Math.floor(Math.max(0, q) / lot) * lot;

/**
 * Position size, exactly as specified:
 *   qty = floor((riskAmount − estimated charges) / (|entry − stop| + slippage)), rounded DOWN to the lot size,
 * then capped by available funds (× leverage) and by the broker margin check. Charges depend on qty, so the size is
 * recomputed until it stops shrinking. Below one lot the trade is SKIPPED — risk is never raised to fit a lot.
 * Also enforces reward:risk ≥ minRewardRisk AFTER charges. Prices in paise, money in rupees.
 */
export function sizePosition(input: SizingInput, settings: RiskSettings): SizingResult {
  const { entry, stop, target, lotSize, riskAmount } = input;
  const long = input.direction === 'BUY';
  const slip = (p: number) => p * settings.slippagePct / 100;
  const stopDist = long ? entry - stop : stop - entry;
  const targetDist = long ? target - entry : entry - target;
  const riskPerUnit = stopDist + slip(entry) + slip(stop);
  const base = { riskPerUnit, estCharges: 0, netRisk: 0, netReward: 0, rewardRisk: null, limits: { byRisk: 0, byFunds: 0, byMargin: input.maxQtyByMargin ?? null } };
  const skip = (reason: string, extra: Partial<SizingResult> = {}): SizingResult => ({ ...base, ...extra, qty: 0, skipped: true, reason });

  if (!Number.isInteger(lotSize) || lotSize < 1) return skip('Lot size missing or invalid in the scrip master');
  if (stopDist <= 0) return skip(`Stop ${long ? 'must be below' : 'must be above'} the entry`);
  if (targetDist <= 0) return skip(`Target ${long ? 'must be above' : 'must be below'} the entry`);
  if (riskAmount <= 0) return skip('No risk budget');

  const direction = long ? 'BULLISH' : 'BEARISH';
  const chargesAt = (q: number, exit: number) => (q > 0 ? roundTripCharges(settings.charges, direction, entry, exit, q) : 0);

  // Charges fall as qty falls, so iterate downwards until stable.
  let qty = floorToLot((riskAmount * 100) / riskPerUnit, lotSize);
  for (let k = 0; k < 50 && qty > 0; k++) {
    const next = floorToLot(((riskAmount - chargesAt(qty, stop)) * 100) / riskPerUnit, lotSize);
    if (next >= qty) break;
    qty = next;
  }
  const byRisk = qty;
  const byFunds = floorToLot((input.availableFunds * settings.leverage * 100) / (entry + slip(entry)), lotSize);
  qty = Math.min(byRisk, byFunds, input.maxQtyByMargin != null ? floorToLot(input.maxQtyByMargin, lotSize) : Infinity);
  const limits = { byRisk, byFunds, byMargin: input.maxQtyByMargin ?? null };

  if (qty < lotSize) {
    const why = byRisk < lotSize
      ? `Risk budget ₹${riskAmount.toFixed(2)} cannot cover one lot of ${lotSize} (₹${(riskPerUnit / 100).toFixed(2)}/unit to the stop incl. slippage, plus charges)`
      : byFunds < lotSize ? `Available funds ₹${input.availableFunds.toFixed(2)} cannot buy one lot of ${lotSize}` : 'Broker margin check allows less than one lot';
    return skip(`${why} — trade skipped (risk is never raised to fit a lot)`, { limits });
  }

  const estCharges = chargesAt(qty, stop);
  const chargesAtTarget = chargesAt(qty, target);
  const netRisk = (qty * riskPerUnit) / 100 + estCharges;
  const netReward = (qty * (targetDist - slip(entry) - slip(target))) / 100 - chargesAtTarget;
  const rewardRisk = netRisk > 0 ? netReward / netRisk : null;
  const result = { qty, riskPerUnit, estCharges, netRisk, netReward, rewardRisk, limits };
  if (rewardRisk == null || rewardRisk < settings.minRewardRisk) {
    return { ...result, qty: 0, skipped: true, reason: `Reward:risk after charges ${rewardRisk == null ? '—' : rewardRisk.toFixed(2)} < ${settings.minRewardRisk} — trade skipped` };
  }
  return { ...result, skipped: false, reason: `qty ${qty} (risk ₹${netRisk.toFixed(2)} incl. ₹${estCharges.toFixed(2)} charges; reward:risk ${rewardRisk.toFixed(2)} after charges)` };
}
