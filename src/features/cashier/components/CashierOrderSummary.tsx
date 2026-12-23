import type { Registration, RegistrationAddOn } from '../../../types';
import { COUNTER_PRICE_LABEL } from '../../../utils/counterPrice';
import { formatCurrency } from '../../../utils/formatters';
import { chosenOptionLines } from '../../../utils/packageOptions';
import { getRegistrationAddOns } from '../../../utils/registrationAddOns';
import { toCentavos } from '../../../utils/revenue';
import { feeLines, soldPackagePrice } from '../../receipts/receiptData';

interface CashierOrderSummaryProps {
  registration: Registration;
  originalCents: number;
  discountCents: number;
  discountLabel: string;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
}

function peso(cents: number) {
  return formatCurrency(cents / 100, { exact: true });
}

const isMua = (item: RegistrationAddOn & { requires_mua?: boolean }) => item.revenue_category === 'mua' || !!item.requires_mua;

/**
 * Everything on the job order, packed so the payment popup shows all of it without scrolling: the
 * add-on list goes to two columns when it is long.
 */
export function CashierOrderSummary({
  registration, originalCents, discountCents, discountLabel, totalCents, paidCents, balanceCents,
}: CashierOrderSummaryProps) {
  const snapshot = registration.package_snapshot;
  const livePackage = registration.expand?.package;
  const refundedCents = toCentavos(registration.refunded_amount);
  const addOns = getRegistrationAddOns(registration.add_ons);
  // Studio products first, then the make-up artist's services (marked), as on the job order.
  const lines = [...addOns.filter((item) => !isMua(item)), ...addOns.filter(isMua)];
  const options = chosenOptionLines(registration.package_options);
  const twoColumns = lines.length > 5;

  return (
    <section aria-label="Job order summary" className="flex shrink-0 flex-col gap-1.5 font-mono text-xs text-ink">
      <div className="flex items-start justify-between gap-2 border border-gold/50 bg-canvas px-2.5 py-1.5">
        <span className="min-w-0 font-black uppercase wrap-break-word">{snapshot?.name || livePackage?.name || 'Pictorial package'}</span>
        <span className="shrink-0 font-black text-gold-soft">{formatCurrency(soldPackagePrice(registration), { exact: true })}</span>
      </div>
      {options.length > 0 && <p className="m-0 text-[11px] leading-4 text-neutral-600 wrap-break-word">{options.join(' · ')}</p>}
      {lines.length > 0 && (
        <ul aria-label="Add-ons" className={`m-0 grid list-none gap-x-3 gap-y-0.5 p-0 text-[11px] leading-4 ${twoColumns ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {lines.map((item, index) => (
            <li key={index} className="flex items-start justify-between gap-1.5">
              <span className="min-w-0 text-neutral-700 wrap-break-word">
                {item.name}{item.detail && ` (${item.detail})`}
                {isMua(item) && <span className="font-bold text-gold-soft"> · MUA</span>}
              </span>
              <span className={`shrink-0 font-bold ${item.counter_priced && !item.priced ? 'text-amber-700' : ''}`}>
                {item.included ? 'Free' : item.counter_priced && !item.priced ? (twoColumns ? 'No price' : COUNTER_PRICE_LABEL) : `+${formatCurrency(item.amount, { exact: true })}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <dl className="m-0 border-t border-line pt-1.5">
        {feeLines(registration).map(([label, amount]) => (
          <SummaryLine key={label} label={label} amount={formatCurrency(amount, { exact: true })} />
        ))}
        {discountCents > 0 && (
          <>
            <SummaryLine label="Original amount" amount={peso(originalCents)} />
            <SummaryLine label={`Discount (${discountLabel})`} amount={`−${peso(discountCents)}`} tone="text-gold-soft" />
          </>
        )}
        <SummaryLine label="Total billed" amount={peso(totalCents)} />
        {refundedCents > 0 && (
          <>
            <SummaryLine label="Payments received" amount={peso(paidCents + refundedCents)} />
            <SummaryLine label="Refunded" amount={`−${peso(refundedCents)}`} />
          </>
        )}
        <SummaryLine label={refundedCents > 0 ? 'Net paid' : 'Already paid'} amount={peso(paidCents)}
          tone={paidCents > 0 ? 'text-emerald-700' : undefined} />
        <div className="mt-1 flex items-baseline justify-between gap-2 border-t-2 border-gold pt-1">
          <dt className="font-black uppercase text-gold-soft">Balance due</dt>
          <dd className="m-0 shrink-0 text-2xl font-black text-gold-soft">{peso(balanceCents)}</dd>
        </div>
      </dl>
    </section>
  );
}

function SummaryLine({ label, amount, tone = '' }: { label: string; amount: string; tone?: string }) {
  return (
    <div className="flex justify-between gap-2 leading-[18px]">
      <dt className="text-neutral-600">{label}</dt>
      <dd className={`m-0 shrink-0 font-bold ${tone}`}>{amount}</dd>
    </div>
  );
}
