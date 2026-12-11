import React from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import type { Registration } from '../../../types';
import { DISCOUNT_REASONS, PAYMENT_METHOD_OPTIONS } from '../../../constants/studio';
import { formatClientName, formatCurrency, formatJobOrderNo, formatQueueNumber } from '../../../utils/formatters';
import { canUseCollectionMode, type CollectionMode } from '../useCashierState';
import { canEditOrderDiscount, discountCents, retakeFeeCents, revenueTerms, toCentavos } from '../../../utils/revenue';
import { CashierOrderSummary } from './CashierOrderSummary';
import { PaymentCounterPrice } from './PaymentCounterPrice';
import { unpricedItems } from '../../../utils/counterPrice';
import { usePriorityCheck } from '../../../hooks/usePriorityCheck';

export interface CashierPaymentIntent {
  balanceDue: number;
  /** A percentage, or a fixed peso `amount` off the Studio charges; reason only to correct the reason. */
  discount?: { percentage?: number; amount?: number; reason: string };
  amount?: number;
  /** First collection: the priority number on the stub handed to the client. */
  queueNumber?: number;
}
import { quickCashFor, wouldHandOver } from '../cashBills';

/** The list entry for a discount reason that has to be typed. */
const OTHER_REASON = '__other';
const SHOW_ME = 'btn-tactile ml-1 inline-block min-h-8 bg-[#dc2626] px-3 align-middle text-[11px] font-black uppercase text-[#fff] cursor-pointer';

interface PaymentModalProps {
  registration: Registration;
  onClose: () => void;
  onSubmit: (intent: CashierPaymentIntent) => void;
  isProcessing: boolean;
  paymentType: CollectionMode;
  onPaymentTypeChange: (type: CollectionMode) => void;
  amountPaid: string;
  onAmountPaidChange: (amount: string) => void;
  paymentMethod: 'cash' | 'gcash' | 'maya' | 'card';
  onPaymentMethodChange: (method: 'cash' | 'gcash' | 'maya' | 'card') => void;
  cashierName: string;
  remarks: string;
  onRemarksChange: (remarks: string) => void;
  cashReceived: string;
  onCashReceivedChange: (amount: string) => void;
  /** Why the server refused the last Confirm ('' = none). */
  submitError: string;
  /** Read the order again, keeping what is typed. */
  onReload: () => void;
  /** An add-on priced at the counter got its price here. */
  onPriceSaved: () => void;
}

type PaymentDialogProps = Omit<PaymentModalProps, 'registration'> & {
  preview: Registration;
  registration: Registration | null;
  loadError: string;
  onRetry: () => void;
};

export function PaymentModal({ preview, registration, loadError, onRetry, ...form }: PaymentDialogProps) {
  const titleId = React.useId();
  const selectedReg = registration ?? preview;
  const { onClose, isProcessing } = form;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 bg-obsidian/80 z-50 flex items-end sm:items-center justify-center p-0 sm:p-3"
    >
      {/* Reserve the form's space while its balance loads so the header and close button stay put.
          On a computer (lg) everything is in view at once; narrower screens scroll the columns. */}
      <div className="animate-modal flex h-[94dvh] w-full max-w-[1340px] flex-col border-2 border-line bg-panel shadow-lux-gold lg:h-[min(44rem,calc(100dvh-1.5rem))]">
        <div className="flex shrink-0 items-center gap-4 border-b-2 border-line px-4 py-2">
          <div className="min-w-0 flex-1">
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-gold-soft">
              POS // PAYMENT
            </span>
            <h3 id={titleId} title={formatClientName(selectedReg)} className="truncate text-xl font-black uppercase leading-7 text-ink">
              {formatClientName(selectedReg)}
            </h3>
          </div>
          <p className="m-0 shrink-0 text-right font-mono text-xs font-bold text-neutral-600">
            Job Order <span className="text-red-600">{formatJobOrderNo(selectedReg.job_order_no)}</span>
            <span className="block sm:ml-3 sm:inline">Priority {formatQueueNumber(selectedReg.queue_number)}</span>
          </p>
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            aria-label="Close payment"
            className="flex size-10 shrink-0 items-center justify-center bg-obsidian text-gold cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {registration ? (
          <PaymentForm key={registration.id} registration={registration} {...form} />
        ) : loadError ? (
          <div className="space-y-3 p-6 text-sm">
            <p role="alert" className="text-red-600">{loadError}</p>
            <button type="button" onClick={onRetry}
              className="btn-tactile min-h-11 border border-line px-4 font-bold text-ink cursor-pointer">
              Try again
            </button>
          </div>
        ) : (
          <p role="status" className="p-6 text-sm text-neutral-600">Loading the latest payment balance…</p>
        )}
      </div>
    </div>,
    document.body,
  );
}

const PaymentForm: React.FC<PaymentModalProps> = ({
  registration: selectedReg,
  onClose,
  onSubmit,
  isProcessing,
  paymentType,
  onPaymentTypeChange,
  amountPaid,
  onAmountPaidChange,
  paymentMethod,
  onPaymentMethodChange,
  cashierName,
  remarks,
  onRemarksChange,
  cashReceived,
  onCashReceivedChange,
  submitError,
  onReload,
  onPriceSaved,
}) => {
  // An add-on priced at the counter (a big frame) needs its price before any money is taken.
  const unpriced = unpricedItems(selectedReg);
  const savedDiscount = selectedReg.revenue_discount;
  const canEditDiscount = canEditOrderDiscount(selectedReg);
  const currentCredit = discountCents(selectedReg);
  const originalBilledCents = toCentavos(selectedReg.total_amount) + currentCredit;
  const originalPercentage = savedDiscount?.percentage ?? (currentCredit ? currentCredit * 100 / originalBilledCents : 0);
  const savedPercentage = Number(originalPercentage.toFixed(2));
  const savedFixed = Boolean(savedDiscount?.fixed);
  const savedFixedPesos = savedFixed ? String((savedDiscount?.studio ?? 0) / 100) : '';
  const [percentage, setPercentage] = React.useState(String(savedPercentage));
  const [priority, setPriority] = React.useState('');
  const [fixedInput, setFixedInput] = React.useState(savedFixedPesos);
  // A discount is a percentage of the Studio charges, or a fixed peso amount off them.
  const [kind, setKind] = React.useState<'percent' | 'amount'>(savedFixed ? 'amount' : 'percent');
  const [reason, setReason] = React.useState(savedDiscount?.reason ?? '');
  // The discount box opens only when needed: on for an order that has a discount, off otherwise.
  const [discountOn, setDiscountOn] = React.useState(currentCredit > 0);
  const savedKey = [savedPercentage, savedFixedPesos, savedDiscount?.reason ?? '', currentCredit > 0].join('|');
  const [seenKey, setSeenKey] = React.useState(savedKey);
  if (seenKey !== savedKey) {
    setSeenKey(savedKey);
    setPercentage(String(savedPercentage));
    setFixedInput(savedFixedPesos);
    setKind(savedFixed ? 'amount' : 'percent');
    setReason(savedDiscount?.reason ?? '');
    setDiscountOn(currentCredit > 0);
  }
  // The reason is picked from the list; one not on it is typed.
  const [typingReason, setTypingReason] = React.useState(false);
  const typedReason = typingReason || (reason !== '' && !(DISCOUNT_REASONS as readonly string[]).includes(reason));
  const toggleDiscount = (on: boolean) => {
    setDiscountOn(on);
    // Off removes an existing discount on confirm (0%); on, or off with none, keeps what is saved.
    const removing = !on && currentCredit > 0;
    setKind(removing ? 'percent' : savedFixed ? 'amount' : 'percent');
    setPercentage(String(removing ? 0 : savedPercentage));
    setFixedInput(savedFixedPesos);
    setReason(savedDiscount?.reason ?? '');
  };
  const terms = revenueTerms(selectedReg);
  // Retake fees are never discounted (as on the server).
  const eligibleBaseCents = Math.max(0, terms.studio + (savedDiscount?.studio ?? 0) - retakeFeeCents(selectedReg));
  const paidCents = toCentavos(selectedReg.paid_amount);
  const reasonText = reason.trim().replace(/\s+/g, ' ');
  // Compared the way the server saves it: an empty box against a discount saved without a reason is no change.
  const savedReason = (savedDiscount?.reason ?? '').trim().replace(/\s+/g, ' ');
  // Percent
  const percentageNumber = Number(percentage);
  const validPercentage = percentage === String(savedPercentage) || (/^\d+$/.test(percentage) && percentageNumber <= 100);
  const replacingRate = canEditDiscount && kind === 'percent' && validPercentage && (percentageNumber !== savedPercentage || savedFixed);
  const removingCredit = replacingRate && percentageNumber === 0;
  // Whole pesos, rounded to the nearest peso (as the server does): payments are whole pesos.
  const studioCredit = Math.round(eligibleBaseCents * percentageNumber / 10000) * 100;
  // Fixed amount (whole pesos)
  const fixedCents = /^\d+$/.test(fixedInput) ? Number(fixedInput) * 100 : NaN;
  const replacingFixed = canEditDiscount && kind === 'amount' && Number.isFinite(fixedCents) && fixedCents >= 100
    && (!savedFixed || fixedCents !== (savedDiscount?.studio ?? 0));
  const rateChanged = replacingRate || replacingFixed;
  const discountChanged = canEditDiscount && (rateChanged
    || (currentCredit > 0 && discountOn && reasonText !== '' && reasonText !== savedReason));
  const previewCredit = removingCredit ? 0
    : replacingRate ? studioCredit
    : replacingFixed ? (fixedCents <= eligibleBaseCents ? fixedCents : currentCredit)
    : currentCredit;
  // Charges with no revenue type (neither Studio nor MUA): a percentage can't be worked out on them.
  const unclassified = [
    ...(selectedReg.package_snapshot && !['studio', 'mua'].includes(selectedReg.package_snapshot.revenue_category ?? '') ? [selectedReg.package_snapshot.name || 'the package'] : []),
    ...(Array.isArray(selectedReg.add_ons) ? selectedReg.add_ons : [])
      .filter((item) => item && !['studio', 'mua'].includes(item.revenue_category ?? '')).map((item) => item.name),
  ];
  const overpaid = discountChanged && previewCredit > originalBilledCents - paidCents;
  const percentError = kind !== 'percent' ? ''
    : !validPercentage ? 'Enter a whole percentage from 0 to 100.'
    : replacingRate && percentageNumber > 0 && terms.unallocated > 0
      ? `${formatCurrency(terms.unallocated / 100, { exact: true })} of this order${unclassified.length ? ` (${unclassified.join(', ')})` : ''} has no revenue type yet, so a percentage can't be worked out. Use a fixed amount instead, or ask an admin to classify it (Clients Directory → Edit → Revenue review).`
    : replacingRate && percentageNumber > 0 && studioCredit <= 0 ? 'This order has no Studio charges to discount.'
    : overpaid ? 'This discount would leave the order overpaid.' : '';
  const amountDiscountError = kind !== 'amount' || !discountOn ? ''
    : !fixedInput ? 'Enter the discount amount in whole pesos.'
    : !Number.isFinite(fixedCents) || fixedCents < 100 ? 'Enter a whole peso amount of at least ₱1.'
    : fixedCents > eligibleBaseCents ? `The discount can't be more than the Studio charges (${formatCurrency(eligibleBaseCents / 100, { exact: true })}).`
    : overpaid ? 'This discount would leave the order overpaid.' : '';
  const discountError = canEditDiscount ? percentError || amountDiscountError : '';
  const reasonError = discountChanged && !removingCredit && reasonText.length < 3
    ? 'Enter a discount reason (at least 3 characters).' : '';
  const rateLabel = replacingFixed || (savedFixed && !rateChanged) ? 'Fixed amount'
    : `${replacingRate ? percentageNumber : savedPercentage}%`;
  const totalCentavos = originalBilledCents - previewCredit;
  const balanceCentavos = Math.max(0, totalCentavos - paidCents);
  const needsPayment = balanceCentavos > 0;
  const noPayment = !needsPayment && discountChanged && previewCredit > 0;
  const complimentary = noPayment && totalCentavos === 0 && paidCents === 0;
  const modeAllowed = (mode: CollectionMode) => canUseCollectionMode({ ...selectedReg, balance: balanceCentavos / 100 }, mode);
  const modeDisabled = (mode: CollectionMode) => isProcessing || !modeAllowed(mode);

  // Full: the whole balance. Payment: any amount typed. It is recorded as the downpayment when it is the
  // client's first payment, and as a later payment (2nd payment onward) after that; a first payment of the
  // whole balance is recorded as Full when confirmed (handleConfirmPayment).
  const partialMode: CollectionMode = modeAllowed('full') ? 'initial' : 'additional';
  const paymentValue = paymentType === 'full' ? String(balanceCentavos / 100) : amountPaid;
  const plannedDownpayment = selectedReg.planned_downpayment ?? 0;
  const amount = Number(paymentValue);
  const amountCentavos = toCentavos(amount);
  // Payments are whole pesos (the payments table refuses centavos); discounts are whole pesos too.
  const allowDecimal = false;
  const moneyPattern = /^\d+$/;
  const amountError = !paymentValue ? 'Payment amount is required.'
    : /^\d+\.\d*$/.test(paymentValue) ? 'Payments are in whole pesos. Enter the amount without centavos.'
    : !/^\d+$/.test(paymentValue) || !Number.isFinite(amount) ? 'Enter a valid payment amount.'
    : amountCentavos <= 0 ? 'Enter a positive payment amount.'
    : amountCentavos > balanceCentavos ? 'Payment cannot exceed the remaining balance.' : '';
  // What the payment will be called on the receipt and in the Excel files.
  const recordedAs = paymentType === 'full' || (paymentType === 'initial' && !amountError && amountCentavos >= balanceCentavos) ? 'Full payment'
    : paymentType === 'initial' ? 'Downpayment (1st payment)' : '2nd payment onward';
  const projectedBalance = Math.max(0, balanceCentavos - (amountError ? 0 : amountCentavos));
  const isCash = paymentMethod === 'cash';
  const cashCentavos = toCentavos(Number(cashReceived));
  const cashError = !isCash || amountError ? ''
    : !cashReceived ? 'Enter the cash handed over by the client.'
    : !moneyPattern.test(cashReceived) || !Number.isSafeInteger(cashCentavos) ? 'Enter a valid cash amount.'
    : cashCentavos < amountCentavos ? 'Cash received is less than the payment amount.' : '';
  const changeCentavos = isCash && !amountError && !cashError ? cashCentavos - amountCentavos : 0;
  // Cash nobody would hand over for this amount (a typing slip) is checked before it is recorded.
  const [countedCash, setCountedCash] = React.useState('');
  const cashKey = `${cashCentavos}/${amountCentavos}`;
  const oddCash = isCash && !amountError && !cashError && countedCash !== cashKey
    && !wouldHandOver(cashCentavos / 100, amountCentavos / 100);
  // GCash / Maya / card: the reference number, so the day close can be matched against the statement.
  const referenceError = isCash || !needsPayment || amountError ? ''
    : remarks.trim().length < 4 ? `Enter the ${paymentMethod === 'card' ? 'card approval / slip' : paymentMethod === 'maya' ? 'Maya' : 'GCash'} reference number.` : '';
  // First collection: the cashier types the priority number on the stub handed to the client.
  const needsPriority = !selectedReg.queue_number && !selectedReg.job_order_no;
  const priorityNumber = Number(priority);
  const priorityFormatError = !needsPriority ? ''
    : !priority.trim() ? 'Enter the priority number on the stub you give the client.'
    : !/^\d+$/.test(priority.trim()) || priorityNumber < 1 || priorityNumber > 9999 ? 'The priority number is a whole number from 1 to 9999.' : '';
  // Checked on the server as it is typed: a number another client already has today is caught at once.
  const priorityCheck = usePriorityCheck(needsPriority && !priorityFormatError ? priorityNumber : 0, selectedReg.id);
  const priorityError = priorityFormatError || (priorityCheck.state === 'taken'
    ? `Priority #${priorityNumber} is already given to ${priorityCheck.holder.name}${priorityCheck.holder.jobOrder ? ` (JO ${formatJobOrderNo(priorityCheck.holder.jobOrder)})` : ''} today. Check the stub and enter another number.`
    : '');
  const canSubmit = !isProcessing && !unpriced.length && !discountError && !reasonError && !priorityError && (noPayment
    || (needsPayment && modeAllowed(paymentType) && !amountError && !cashError && !oddCash && !referenceError && cashierName.trim().length > 0));
  // Why Confirm is off, shown beside it (the field's own message may be out of view), with the field to fix.
  const blocker: [string, string] | null = isProcessing || canSubmit ? null
    : unpriced.length ? [`Set the price of ${unpriced.map((item) => item.name).join(', ')} first.`, 'pos-counter-price']
    : priorityError ? [priorityError, 'pos-priority-number']
    : reasonError ? ['The discount needs a reason. Choose one from the list.', 'pos-discount-reason']
    : discountError ? [discountError, 'pos-discount-value']
    : !needsPayment ? null
    : !modeAllowed(paymentType) ? ['Choose a collection mode.', '']
    : amountError ? [amountError, 'pos-payment-amount']
    : cashError ? [cashError, 'pos-cash-received']
    : oddCash ? ['Check the cash received.', 'pos-cash-received']
    : referenceError ? [referenceError, 'pos-payment-reference']
    : !cashierName.trim() ? ['Enter who prepared the payment (cashier).', 'pos-cashier-name'] : null;
  // Quick cash: the exact amount, then the next round amounts a client is likely to hand over.
  const due = amountError ? 0 : amountCentavos / 100;
  const quickCash = quickCashFor(due);
  const [noteOpen, setNoteOpen] = React.useState(false);

  // The field "Show me" last pointed at; it flashes (index.css) until it is no longer the problem.
  const [pointed, setPointed] = React.useState({ id: '', times: 0 });
  const showField = (id: string) => {
    const field = id ? document.getElementById(id) : null;
    field?.scrollIntoView({ block: 'nearest' });
    field?.focus();
    setPointed((last) => ({ id, times: last.times + 1 }));
  };

  // Start where the cashier types first.
  const firstField = React.useRef(needsPriority ? 'pos-priority-number' : isCash ? 'pos-cash-received' : 'pos-payment-reference');
  React.useEffect(() => { document.getElementById(firstField.current)?.focus({ preventScroll: true }); }, []);

  // The server's refusal stays up until something is changed; it points at the field it is about.
  const signature = JSON.stringify([priority, paymentType, paymentValue, paymentMethod, remarks, cashReceived, percentage, fixedInput, kind, reason, discountOn]);
  const [sent, setSent] = React.useState('');
  const refusal = submitError && sent === signature ? submitError : '';
  const refusalField = /reference number/i.test(refusal) ? 'pos-payment-reference'
    : /priority number/i.test(refusal) ? 'pos-priority-number' : '';
  const flashing = pointed.id && (pointed.id === blocker?.[1] || pointed.id === refusalField) ? pointed.id : '';
  React.useLayoutEffect(() => {
    const field = flashing ? document.getElementById(flashing) : null;
    if (!field) return;
    const marked = [field, ...document.querySelectorAll<HTMLElement>(`label[for="${flashing}"]`)];
    void field.offsetWidth; // so that pressing Show me again starts the flashing again
    marked.forEach((element) => element.setAttribute('data-attention', ''));
    return () => marked.forEach((element) => element.removeAttribute('data-attention'));
  }, [flashing, pointed.times]);

  // A button beside a problem that solves it.
  const wholeStudio = Math.floor(eligibleBaseCents / 100);
  const discountFix: [string, () => void] | null = !discountError || (kind === 'amount' && !fixedInput) ? null
    : kind === 'percent' && terms.unallocated > 0 && percentageNumber > 0 ? ['Use a fixed amount instead', () => setKind('amount')]
    : kind === 'amount' && fixedCents > eligibleBaseCents && wholeStudio >= 1 ? [`Use ${formatCurrency(wholeStudio, { exact: true })}`, () => setFixedInput(String(wholeStudio))]
    : ['Remove the discount', () => toggleDiscount(false)];
  const nextFree = priorityCheck.state === 'taken' ? priorityCheck.next : undefined;

  // A step's number turns into a green check once nothing in it is missing.
  const orderDone = !unpriced.length && !discountError && !reasonError;
  const paymentDone = !priorityError && (!needsPayment || (modeAllowed(paymentType) && !amountError));
  const moneyDone = !needsPayment || (!amountError && !cashError && !oddCash && !referenceError);
  const confirmLabel = isProcessing ? 'Processing…' : complimentary ? 'Confirm Complimentary Settlement & Print'
    : needsPayment && !amountError ? `Confirm ${formatCurrency(amount, { exact: true })} & Print` : 'Confirm & Print Receipt';

  const selectMode = (mode: CollectionMode) => {
    if (modeDisabled(mode) || mode === paymentType) return;
    onPaymentTypeChange(mode);
    if (mode === 'initial' && !amountPaid && plannedDownpayment > 0) onAmountPaidChange(String(plannedDownpayment));
  };

  const amountFix: [string, () => void] | null = !amountError || !needsPayment ? null
    : amountCentavos > balanceCentavos && balanceCentavos % 100 === 0 ? [`Use ${formatCurrency(balanceCentavos / 100, { exact: true })}`, () => onAmountPaidChange(String(balanceCentavos / 100))]
    : null;

  return (
    <form noValidate className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        // Enter confirms when everything is in; until then it goes to the field still missing.
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || canSubmit) return;
        event.preventDefault();
        if (blocker) showField(blocker[1]);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSubmit) return;
        setSent(signature);
        onSubmit({
          balanceDue: balanceCentavos,
          discount: !discountChanged ? undefined
            : replacingFixed ? { amount: fixedCents / 100, reason: reasonText }
            : { percentage: replacingRate ? percentageNumber : undefined, reason: reasonText },
          amount: needsPayment ? amount : undefined,
          queueNumber: needsPriority ? priorityNumber : undefined,
        });
      }}>
      <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,10fr)_minmax(0,11fr)_minmax(0,11fr)] lg:grid-rows-[minmax(0,1fr)] lg:overflow-visible">
        {/* 1. What the client owes. A very long order scrolls here rather than spilling out. */}
        <Step number={1} title="The order" done={orderDone} className="lg:overflow-y-auto lg:border-r">
          <CashierOrderSummary registration={selectedReg} originalCents={originalBilledCents}
            discountCents={previewCredit} discountLabel={rateLabel} totalCents={totalCentavos}
            paidCents={paidCents} balanceCents={balanceCentavos} />
          {canEditDiscount && (
            <fieldset disabled={isProcessing} className={`m-0 mt-auto shrink-0 space-y-1.5 border p-2 ${discountOn || currentCredit > 0 ? 'border-gold' : 'border-line'}`}>
              <legend className="sr-only">Discount credit</legend>
              {!discountOn && (
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 text-xs font-bold text-neutral-600">{removingCredit ? 'Discount will be removed' : 'No discount'}</span>
                  <button type="button" role="switch" aria-checked={false} aria-label="Apply a discount" onClick={() => toggleDiscount(true)}
                    className="min-h-8 shrink-0 border border-gold px-3 text-[11px] font-black uppercase text-gold-soft cursor-pointer">
                    + Discount
                  </button>
                </div>
              )}
              {!discountOn && currentCredit > 0 && (
                <p className="m-0 text-[11px] font-bold text-red-600">The {savedFixed ? 'fixed' : `${savedPercentage}%`} discount ({formatCurrency(currentCredit / 100, { exact: true })}) will be removed when you confirm.</p>
              )}
              {discountOn && (<>
                <div className="flex gap-1.5">
                  <div role="radiogroup" aria-label="Discount type" className="grid flex-1 grid-cols-2 gap-1.5">
                    {([['percent', 'Percent'], ['amount', 'Fixed ₱']] as const).map(([value, label]) => (
                      <button key={value} type="button" role="radio" aria-checked={kind === value} onClick={() => setKind(value)}
                        className={`h-8 border text-[11px] font-black uppercase cursor-pointer ${kind === value ? 'border-gold bg-gold-wash text-ink' : 'border-neutral-300 text-neutral-600'}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                  <span className={`flex h-8 w-24 items-center border bg-canvas ${discountError ? 'border-red-600' : 'border-line'}`}>
                    <span className="pl-2 font-black text-gold-soft" aria-hidden="true">{kind === 'percent' ? '%' : '₱'}</span>
                    <input id="pos-discount-value" type="text" inputMode="numeric" maxLength={kind === 'percent' ? 3 : 7}
                      aria-label={kind === 'percent' ? 'Discount percentage' : 'Discount amount'}
                      aria-invalid={Boolean(discountError)} placeholder={kind === 'percent' ? '0' : 'e.g. 200'}
                      className="w-full min-w-0 bg-transparent px-2 text-sm font-black text-ink outline-none"
                      value={kind === 'percent' ? percentage : fixedInput}
                      onChange={(event) => {
                        const typed = event.target.value;
                        // Percent: whole numbers from 0 to 100 only. Amount: digits.
                        if (kind === 'percent') { if (/^\d{0,3}$/.test(typed) && (typed === '' || Number(typed) <= 100)) setPercentage(typed); }
                        else if (/^\d{0,7}$/.test(typed)) setFixedInput(typed);
                      }} />
                  </span>
                  <button type="button" role="switch" aria-checked aria-label="Apply a discount" onClick={() => toggleDiscount(false)}
                    className="h-8 shrink-0 border border-neutral-400 px-2 text-[11px] font-black uppercase text-neutral-700 cursor-pointer">
                    Off
                  </button>
                </div>
                {discountError && <Problem fix={discountFix}>{discountError}</Problem>}
                {typedReason ? (
                  <div className="flex gap-1.5">
                    <input id="pos-discount-reason" aria-label="Discount reason" maxLength={500} placeholder="Type the reason"
                      autoFocus={typingReason} aria-invalid={Boolean(reasonError)} value={reason} onChange={(event) => setReason(event.target.value)}
                      className={`block h-8 w-full min-w-0 border bg-canvas px-2 text-xs text-ink ${reasonError ? 'border-red-600' : 'border-line'}`} />
                    <button type="button" onClick={() => { setTypingReason(false); setReason(''); }}
                      className="h-8 shrink-0 border border-neutral-400 px-2 text-[11px] font-black uppercase text-neutral-700 cursor-pointer">
                      List
                    </button>
                  </div>
                ) : (
                  <select id="pos-discount-reason" aria-label="Discount reason" aria-invalid={Boolean(reasonError)} value={reason}
                    onChange={(event) => {
                      if (event.target.value === OTHER_REASON) { setTypingReason(true); setReason(''); }
                      else setReason(event.target.value);
                    }}
                    className={`block h-8 w-full border bg-canvas px-2 text-xs text-ink cursor-pointer ${reasonError ? 'border-red-600' : 'border-line'}`}>
                    <option value="">Choose the reason…</option>
                    {DISCOUNT_REASONS.map((preset) => <option key={preset} value={preset}>{preset}</option>)}
                    <option value={OTHER_REASON}>Other (type it)</option>
                  </select>
                )}
              </>)}
            </fieldset>
          )}
        </Step>

        {/* 2. What is being paid. */}
        <Step number={2} title="The payment" done={paymentDone} className="lg:border-r">
          {needsPriority && (
            <div>
              <Label htmlFor="pos-priority-number">Priority number <span className="text-red-600">*</span> <span className="font-bold normal-case tracking-normal text-neutral-600">on the stub you give the client</span></Label>
              <input id="pos-priority-number" type="text" inputMode="numeric" autoComplete="off" maxLength={4}
                value={priority} onChange={(event) => setPriority(event.target.value.replace(/\D/g, ''))}
                aria-invalid={!!priority && !!priorityError} disabled={isProcessing} placeholder="e.g. 45"
                className={`h-12 w-36 border-2 bg-canvas px-3 font-mono text-2xl font-black text-ink focus-visible:outline-2 focus-visible:outline-gold ${priority && priorityError ? 'border-red-600' : 'border-gold'}`} />
              <div className="mt-1 min-h-4 text-[11px] leading-4">
                {priority && priorityError ? (
                  <Problem fix={nextFree ? [`Use #${nextFree} (free)`, () => setPriority(String(nextFree))] : null}>{priorityError}</Problem>
                ) : priorityCheck.state === 'checking' ? <span className="text-neutral-600">Checking #{priorityNumber}…</span>
                  : priorityCheck.state === 'free' ? <span role="status" className="font-bold text-emerald-700">✓ #{priorityNumber} is free today.</span>
                  : priorityCheck.state === 'error' ? <span className="text-amber-700">Could not check the number now. It is checked again when you confirm.</span>
                  : null}
              </div>
            </div>
          )}
          {!needsPayment ? (
            <p className="m-0 border border-line bg-canvas p-3 text-xs font-bold text-neutral-700">
              {noPayment ? 'Nothing more to collect: confirming saves the discount and settles the order.' : 'Nothing to collect on this order.'}
            </p>
          ) : (
            <fieldset disabled={isProcessing} className="m-0 min-w-0 space-y-3 border-0 p-0">
              <Choices label="Collection" value={modeAllowed(paymentType) ? paymentType : ''} onChange={selectMode}
                options={[['full', 'Full'], [partialMode, 'Payment']] as const}
                isDisabled={modeDisabled} />
              <Choices label="Method" value={paymentMethod} onChange={onPaymentMethodChange}
                options={PAYMENT_METHOD_OPTIONS.map((option) => [option.value, option.label] as const)} />
              <div>
                <Label htmlFor="pos-payment-amount">Amount to pay (₱)</Label>
                <input
                  id="pos-payment-amount"
                  type="number"
                  inputMode={allowDecimal ? 'decimal' : 'numeric'}
                  min={allowDecimal ? '0.01' : '1'}
                  max={(balanceCentavos / 100).toFixed(2)}
                  step={allowDecimal ? '0.01' : '1'}
                  value={paymentValue}
                  placeholder="Type the amount"
                  readOnly={paymentType === 'full' || modeDisabled(paymentType)}
                  aria-invalid={Boolean(amountError)}
                  onKeyDown={(e) => {
                    if (['-', '+', ',', 'e', 'E'].includes(e.key) || (!allowDecimal && e.key === '.')) e.preventDefault();
                  }}
                  onChange={(e) => {
                    if ((allowDecimal ? /^\d*(\.\d{0,2})?$/ : /^\d*$/).test(e.target.value)) onAmountPaidChange(e.target.value);
                  }}
                  className={`h-12 w-full border-2 bg-canvas px-3 font-mono text-xl font-black text-ink read-only:cursor-not-allowed read-only:opacity-80 ${amountError && paymentValue ? 'border-red-600' : 'border-line'}`}
                />
                <div className="mt-1 min-h-4 text-[11px] leading-4">
                  {amountError ? <Problem fix={amountFix}>{amountError}</Problem>
                    : <span className="text-neutral-600">
                      Recorded as: <strong className="text-ink">{recordedAs}</strong>
                      {paymentType === 'initial' && plannedDownpayment > 0 && <span className="text-gold-soft"> · At the kiosk the client said {formatCurrency(plannedDownpayment, { exact: true })}.</span>}
                    </span>}
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-t border-line pt-2">
                <span className="text-[11px] font-black uppercase tracking-wider text-ink">Balance after this</span>
                <strong className={`font-mono text-xl font-black ${projectedBalance > 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                  {formatCurrency(projectedBalance / 100, { exact: true })}
                </strong>
              </div>
            </fieldset>
          )}
        </Step>

        {/* 3. The money in the cashier's hand (or the transfer's number). */}
        <Step number={3} title="Money received" done={moneyDone && !unpriced.length} className="bg-gold-wash">
          {unpriced.map((item, index) => (
            <PaymentCounterPrice key={item.id ?? item.name} inputId={index === 0 ? 'pos-counter-price' : undefined} registrationId={selectedReg.id} item={item} disabled={isProcessing} onSaved={onPriceSaved} />
          ))}
          {needsPayment && (
            <fieldset disabled={isProcessing} className="m-0 min-w-0 space-y-2 border-0 p-0">
              {isCash ? (<>
                <div>
                  <Label htmlFor="pos-cash-received">Cash received (₱)</Label>
                  <input
                    id="pos-cash-received"
                    type="number"
                    inputMode={allowDecimal ? 'decimal' : 'numeric'}
                    min="0"
                    step={allowDecimal ? '0.01' : '1'}
                    value={cashReceived}
                    placeholder={due ? `e.g. ${due}` : ''}
                    aria-invalid={!!cashReceived && !!cashError}
                    onKeyDown={(e) => {
                      if (['-', '+', ',', 'e', 'E'].includes(e.key) || (!allowDecimal && e.key === '.')) e.preventDefault();
                    }}
                    onChange={(e) => {
                      if ((allowDecimal ? /^\d*(\.\d{0,2})?$/ : /^\d*$/).test(e.target.value)) onCashReceivedChange(e.target.value);
                    }}
                    className={`h-14 w-full border-2 bg-panel px-3 font-mono text-3xl font-black text-ink ${cashReceived && cashError ? 'border-red-600' : 'border-gold'}`}
                  />
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {quickCash.map((value, index) => (
                    <button key={value} type="button" onClick={() => onCashReceivedChange(String(value))} aria-pressed={cashReceived === String(value)}
                      className={`btn-tactile h-10 border-2 font-mono text-xs font-black cursor-pointer ${cashReceived === String(value) ? 'border-gold bg-obsidian text-gold' : 'border-line bg-panel text-ink'}`}>
                      {index === 0 ? 'EXACT' : formatCurrency(value, { exact: true })}
                    </button>
                  ))}
                </div>
                <div className="flex items-baseline justify-between gap-2 border-2 border-line bg-panel px-3 py-2">
                  <span className="text-[11px] font-black uppercase tracking-wider text-ink">Change</span>
                  <span className={`font-mono text-4xl font-black ${changeCentavos > 0 ? 'text-emerald-700' : 'text-neutral-500'}`} aria-live="polite">
                    {formatCurrency(changeCentavos / 100, { exact: true })}
                  </span>
                </div>
                {oddCash && (
                  <div role="alert" className="border-2 border-amber-500 p-2 text-xs font-bold text-amber-700">
                    <p className="m-0">Check the cash: nobody needs to hand over {formatCurrency(cashCentavos / 100, { exact: true })} to pay {formatCurrency(amountCentavos / 100, { exact: true })}.</p>
                    <button type="button" onClick={() => setCountedCash(cashKey)}
                      className="mt-1.5 min-h-8 border border-amber-500 px-2 text-[11px] font-black uppercase cursor-pointer">
                      It is correct, I counted it
                    </button>
                  </div>
                )}
                {cashReceived && cashError && (
                  <Problem fix={due ? [`Use exact ${formatCurrency(due, { exact: true })}`, () => onCashReceivedChange(String(due))] : null}>
                    {cashCentavos < amountCentavos ? `Short by ${formatCurrency((amountCentavos - cashCentavos) / 100, { exact: true })}.` : cashError}
                  </Problem>
                )}
                {noteOpen || remarks ? (
                  <input id="pos-payment-reference" aria-label="Remarks" maxLength={120} placeholder="Note (optional)" value={remarks}
                    autoFocus={noteOpen && !remarks} onChange={(e) => onRemarksChange(e.target.value)}
                    className="h-9 w-full border border-neutral-400 bg-panel px-3 text-xs text-ink" />
                ) : (
                  <button type="button" onClick={() => setNoteOpen(true)} className="min-h-8 text-xs font-bold text-gold-soft underline cursor-pointer">+ Add a note</button>
                )}
              </>) : (<>
                <div className="flex items-baseline justify-between gap-2 border-2 border-line bg-panel px-3 py-2">
                  <span className="text-[11px] font-black uppercase tracking-wider text-ink">Receive by {PAYMENT_METHOD_OPTIONS.find((option) => option.value === paymentMethod)?.label}</span>
                  <span className="font-mono text-4xl font-black text-gold-soft">{formatCurrency(due, { exact: true })}</span>
                </div>
                <div>
                  <Label htmlFor="pos-payment-reference">Reference number <span className="text-red-600">*</span></Label>
                  <input id="pos-payment-reference" type="text" maxLength={120} value={remarks} onChange={(e) => onRemarksChange(e.target.value)}
                    placeholder={paymentMethod === 'card' ? 'Approval code on the card slip' : "From the client's screen"}
                    aria-invalid={Boolean(referenceError || refusalField === 'pos-payment-reference')}
                    className={`h-14 w-full border-2 bg-panel px-3 font-mono text-lg font-black text-ink ${refusalField === 'pos-payment-reference' ? 'border-red-600' : 'border-gold'}`} />
                  <p className="m-0 mt-1 text-[11px] text-neutral-600">Required. A number already used is refused.</p>
                </div>
              </>)}
            </fieldset>
          )}
        </Step>
      </div>

      {/* Always in view: what is missing or what the server said, and Confirm. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t-2 border-line px-4 py-2">
        <p role="status" className={`m-0 min-w-0 flex-1 basis-60 text-xs font-bold ${refusal || blocker ? 'text-red-600' : 'text-emerald-700'}`}>
          {refusal ? (<>
            Not saved: {refusal.replace(/Reopen payment to review.*$/, 'Press Reload order to see the latest. What you typed is kept.')}{' '}
            {refusalField && <button type="button" onClick={() => showField(refusalField)} className={`mr-2 ${SHOW_ME}`}>Show me ➜</button>}
            <button type="button" onClick={onReload} className="underline cursor-pointer">Reload order</button>
          </>) : blocker ? (<>
            Can't confirm yet: {blocker[0]}{' '}
            {blocker[1] && <button type="button" onClick={() => showField(blocker[1])} className={SHOW_ME}>Show me ➜</button>}
          </>) : canSubmit ? '✓ Ready to confirm. Press Enter.' : null}
        </p>
        <span id="pos-cashier-name" tabIndex={-1} className="text-[11px] text-neutral-600">Cashier: <b>{cashierName}</b></span>
        <button type="button" onClick={onClose} disabled={isProcessing}
          className="btn-tactile h-12 border border-line px-5 text-xs font-bold uppercase text-ink cursor-pointer">
          Cancel
        </button>
        <button type="submit" disabled={!canSubmit}
          className="btn-tactile h-12 grow border-2 border-line bg-gold px-4 font-mono text-sm font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:cursor-not-allowed disabled:bg-obsidian disabled:text-neutral-500 sm:grow-0 sm:basis-96">
          {confirmLabel}
        </button>
      </div>
    </form>
  );
};

/** One of the three columns, with its number turning into a check when it is complete. */
function Step({ number, title, done, className = '', children }: {
  number: number; title: string; done: boolean; className?: string; children: React.ReactNode;
}) {
  return (
    <section aria-label={title} data-pos-step={number} className={`flex min-h-0 min-w-0 flex-col gap-3 border-line px-4 py-3 ${className}`}>
      <h4 className="m-0 flex shrink-0 items-center gap-2 font-mono text-xs font-black uppercase tracking-[0.14em] text-gold-soft">
        <span className={`flex size-5 items-center justify-center ${done ? 'bg-emerald-600 text-white' : 'bg-gold text-on-gold'}`}>
          {done ? <Check className="size-3.5" aria-label="complete" /> : number}
        </span>
        {title}
      </h4>
      {children}
    </section>
  );
}

function Label({ htmlFor, children }: { htmlFor: string; children: React.ReactNode }) {
  return <label htmlFor={htmlFor} className="mb-1 block text-[11px] font-black uppercase tracking-wider text-ink">{children}</label>;
}

/** What is wrong, with a button that solves it when there is one. */
function Problem({ fix, children }: { fix?: [string, () => void] | null; children: React.ReactNode }) {
  return (
    <div className="text-[11px] font-bold leading-4 text-red-600">
      {children}
      {fix && (
        <button type="button" onClick={fix[1]} className="ml-2 border border-red-600 px-2 py-0.5 text-[11px] font-black uppercase text-red-700 cursor-pointer">
          {fix[0]}
        </button>
      )}
    </div>
  );
}

/** One-tap choices in a row (instead of a dropdown). */
function Choices<Value extends string>({ label, value, options, onChange, isDisabled }: {
  label: string; value: Value | ''; options: ReadonlyArray<readonly [Value, string]>; onChange: (value: Value) => void; isDisabled?: (value: Value) => boolean;
}) {
  return (
    <div role="group" aria-label={label}>
      <span className="mb-1 block text-[11px] font-black uppercase tracking-wider text-ink">{label}</span>
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
        {options.map(([option, text]) => (
          <button key={option} type="button" onClick={() => onChange(option)} disabled={isDisabled?.(option)} aria-pressed={value === option}
            className={`btn-tactile h-11 border-2 px-1 text-[11px] font-black uppercase cursor-pointer disabled:cursor-not-allowed disabled:border-neutral-300 disabled:bg-neutral-100 disabled:text-neutral-500 ${
              value === option ? 'border-gold bg-obsidian text-gold' : 'border-neutral-300 bg-panel text-neutral-700 enabled:hover:border-line'}`}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
