// One job order's money, Studio and MUA apart: the owner master list and the Studio book share this rule.
// No export library here, so a light screen can import it.
import type { CatalogColumn, StudentExcelRow } from './studentExcel';

export const OTHER_FEES = 'otherFees';
const isMua = (column?: CatalogColumn) => column?.category === 'mua';
const sum = (values: Record<string, number>) => Object.values(values).reduce((total, value) => total + value, 0);

/** One job order's figures, Studio and MUA apart, in centavos. */
export interface OwnerFigures {
  /** Studio charges by column key (package:<id>, addon:<id>, otherFees), before the discount. */
  studio: Record<string, number>;
  /** MUA charges by column key (MUA package or add-ons). */
  mua: Record<string, number>;
  /** Studio share of each MUA add-on, by column key. */
  shares: Record<string, number>;
  full: number;
  /** Downpayment / initial payment (Studio part). */
  down: number;
  /** Every payment after the first (Studio part). */
  later: number;
  /** full + down + later − refund. */
  received: number;
  refund: number;
  /** The Studio add-ons bought. */
  additional: number;
  credit: number;
  balance: number;
  /** Studio part paid above its charges (to give back). */
  overpaid: number;
  muaBilled: number;
  muaCollected: number;
  muaToCollect: number;
  share: number;
  team: number;
}

export function ownerFigures(
  row: StudentExcelRow,
  packageOf: (id: string) => CatalogColumn | undefined,
  addOnOf: (id: string) => CatalogColumn | undefined,
): OwnerFigures {
  const studio: Record<string, number> = {};
  const mua: Record<string, number> = {};
  const shares: Record<string, number> = {};
  if (row.packageId) (isMua(packageOf(row.packageId)) ? mua : studio)[`package:${row.packageId}`] = row.packageAmount;
  for (const [id, amount] of Object.entries(row.addOns)) {
    const key = `addon:${id}`;
    if (isMua(addOnOf(id))) {
      mua[key] = (mua[key] ?? 0) + amount;
      const share = Math.min(row.shares?.[id] ?? 0, amount);
      if (share > 0) shares[key] = share;
    } else studio[key] = (studio[key] ?? 0) + amount;
  }
  if ((row.otherFees ?? 0) > 0) studio[OTHER_FEES] = row.otherFees ?? 0;

  // Each payment covers the MUA charges first, then Studio (allocateRevenue), in the order paid:
  // the downpayment, a full payment, then later payments.
  const muaBilled = sum(mua);
  let muaLeft = muaBilled;
  const studioPart = (amount: number) => {
    const toMua = Math.min(amount, muaLeft);
    muaLeft -= toMua;
    return amount - toMua;
  };
  const { full: fullPaid, down: downPaid, additional: laterPaid } = row.payments;
  const down = studioPart(downPaid);
  const full = studioPart(fullPaid);
  const later = studioPart(laterPaid);
  const refunded = row.payments.refunded ?? 0;
  const gross = fullPaid + downPaid + laterPaid;
  const net = gross - refunded;
  const muaGross = Math.min(gross, muaBilled);
  const muaCollected = Math.min(Math.max(0, net), muaBilled);
  // A refund comes off the Studio part first; past it, off the MUA part.
  const refund = refunded - (muaGross - muaCollected);

  const additional = Object.entries(studio).filter(([key]) => key.startsWith('addon:')).reduce((total, [, value]) => total + value, 0);
  const credit = row.discount ?? 0;
  const received = full + down + later - refund;
  const owed = sum(studio) - credit - received;
  const share = sum(shares);
  return {
    studio, mua, shares, full, down, later, refund, additional, credit, received,
    balance: Math.max(0, owed), overpaid: Math.max(0, -owed),
    muaBilled, muaCollected, muaToCollect: Math.max(0, muaBilled - muaCollected), share, team: muaBilled - share,
  };
}
