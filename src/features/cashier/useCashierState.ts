import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ClientResponseError } from 'pocketbase';
import { pb } from '../../db/pocketbase';
import { coalesce, mountSubscription, useRealtimeClient } from '../../hooks/useRealtimeClient';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { workflowApi, workflowError } from '../../hooks/useWorkflowData';
import type { PaymentRecord, RefundRecord, Registration } from '../../types';
import { studioDayOf, studioDayStartUtc } from '../../utils/studioDay';
import { matchesClientSearch } from '../../utils/clientSearch';
import { dayOf, type DayChoice } from '../../utils/dayChoice';
import { randomId } from '../../utils/randomId';
import { refreshClientDocuments } from '../receipts/clientDocuments';
import { isReadyForRelease } from '../../utils/releaseReadiness';
import { refundableOf } from './refund';
import { ALL_CLIENTS, matchesClientGroup } from '../../utils/clientGroup';
import type { CashierPaymentIntent } from './components/PaymentModal';
import {
  cashierFilterOptions, defaultCashierColumns, emptyCashierFilters, matchesCashierFilters,
  type CashierColumnId, type CashierFilterKey, type CashierFilters,
  defaultQuickButtons, maxQuickButtons, quickButtonChoices, type QuickButtonId,
} from './cashierFilters';

export type CollectionMode = 'full' | 'initial' | 'additional';
const toCentavos = (amount: number) => Math.round(amount * 100);
const fromCentavos = (amount: number) => amount / 100;

export function canUseCollectionMode(reg: Registration, mode: CollectionMode) {
  // Full / the first partial payment (the downpayment) are only for the first payment: anything received before
  // (even if later refunded) means a later payment (2nd payment onward, stored as 'additional').
  const received = toCentavos(reg.paid_amount) + toCentavos(reg.refunded_amount ?? 0);
  return toCentavos(reg.balance) > 0 && (mode === 'additional' || received <= 0);
}

export type CashierTab = 'pending' | 'paid' | 'balances' | 'ready' | 'refunds';

const CASHIER_COLUMNS_KEY = 'studioflow.cashier.visibleColumns';
/** Every column the device knew when the choice was saved: a column added since shows once, then follows the choice. */
const CASHIER_KNOWN_KEY = 'studioflow.cashier.knownColumns';
const LEGACY_COLUMNS: string[] = ['job', 'name', 'school', 'package', 'total', 'balance', 'status', 'pickup'];
function readCashierColumns(): CashierColumnId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CASHIER_COLUMNS_KEY) ?? 'null');
    const known: unknown = JSON.parse(localStorage.getItem(CASHIER_KNOWN_KEY) ?? 'null');
    const isNew = (id: string) => !(Array.isArray(known) ? known : LEGACY_COLUMNS).includes(id);
    const valid = Array.isArray(saved) ? defaultCashierColumns.filter((id) => saved.includes(id) || isNew(id)) : [];
    if (valid.length) return valid;
  } catch {
    // Storage unavailable: use the default columns.
  }
  return defaultCashierColumns;
}

const CASHIER_QUICK_KEY = 'studioflow.cashier.quickButtons';
function readQuickButtons(): QuickButtonId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CASHIER_QUICK_KEY) ?? 'null');
    if (Array.isArray(saved)) {
      return quickButtonChoices.map(({ id }) => id).filter((id) => saved.includes(id)).slice(0, maxQuickButtons);
    }
  } catch {
    // Storage unavailable: use the default buttons.
  }
  return defaultQuickButtons;
}

/** Orders waiting at the counter: ready for release and not yet claimed. */
export const isWaitingForPickup = (reg: Registration) => reg.status !== 'released' && isReadyForRelease(reg);

export function useCashierState() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [deletableIds, setDeletableIds] = useState<ReadonlySet<string>>(() => new Set());
  const [editableIds, setEditableIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deleteReg, setDeleteReg] = useState<Registration | null>(null);
  const fetchGeneration = useRef(0);
  const [collectedTodayCentavos, setCollectedTodayCentavos] = useState(0);
  const [paymentsToday, setPaymentsToday] = useState(0);
  const [refundsToday, setRefundsToday] = useState(0);
  const [refundedTodayCentavos, setRefundedTodayCentavos] = useState(0);
  const [lastPaymentAt, setLastPaymentAt] = useState('');
  // This account's own part of today's total; null while a blind count hides it.
  const [ownToday, setOwnToday] = useState<number | null>(null);
  // The studio day (Manila midnight) the total belongs to; when it changes, the total reloads.
  const [studioDay, setStudioDay] = useState(studioDayStartUtc);
  const [request, setRequest] = useState({ ready: false, pending: true, error: '' });
  const [activeTab, setActiveTab] = useState<CashierTab>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  // School / walk-in picker next to the search box.
  const [clientGroup, setClientGroup] = useState(ALL_CLIENTS);
  // Clients registered today (studio day) by default; All days or one day on demand.
  // Two day settings, so the filter shown is always the one in use: New and Paid start on today's
  // clients; Balances, Ready for Pickup and a search start on every day (the client at the counter
  // may have registered before) and can be narrowed too.
  const [newDay, setNewDay] = useState<DayChoice>('today');
  const [wideDay, setWideDay] = useState<DayChoice>('all');
  // Advanced Filters panel (funnel button) and the columns shown, kept per device.
  const [filters, setFilters] = useState<CashierFilters>(emptyCashierFilters);
  const [visibleColumns, setVisibleColumns] = useState<CashierColumnId[]>(readCashierColumns);
  useEffect(() => {
    try {
      localStorage.setItem(CASHIER_COLUMNS_KEY, JSON.stringify(visibleColumns));
      localStorage.setItem(CASHIER_KNOWN_KEY, JSON.stringify(defaultCashierColumns));
    } catch { /* optional */ }
  }, [visibleColumns]);
  // Which actions have their own button in each row (per computer).
  const [quickButtons, setQuickButtons] = useState<QuickButtonId[]>(readQuickButtons);
  const toggleQuickButton = (id: QuickButtonId) => setQuickButtons((current) => {
    const next = current.includes(id) ? current.filter((item) => item !== id)
      : current.length < maxQuickButtons ? [...current, id] : current;
    try { localStorage.setItem(CASHIER_QUICK_KEY, JSON.stringify(next)); } catch { /* per computer only */ }
    return next;
  });
  const toggleFilter = (key: CashierFilterKey, id: string) => setFilters((current) => ({
    ...current,
    [key]: current[key].includes(id) ? current[key].filter((item) => item !== id) : [...current[key], id],
  }));
  const toggleColumn = (id: CashierColumnId) => setVisibleColumns((current) => {
    if (!current.includes(id)) return [...current, id];
    return current.length > 1 ? current.filter((item) => item !== id) : current;
  });

  // Payment Processing Modal State
  const [paymentPreview, setPaymentPreview] = useState<Registration | null>(null);
  const [paymentLoadError, setPaymentLoadError] = useState('');
  const paymentRequest = useRef<AbortController | null>(null);
  const [selectedReg, setSelectedReg] = useState<Registration | null>(null);
  const [paymentType, setPaymentType] = useState<CollectionMode>('full');
  const [amountPaid, setAmountPaid] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'gcash' | 'maya' | 'card'>('cash');
  const [cashierName] = useState(user?.name || user?.username || '');
  const [remarks, setRemarks] = useState('');
  // Why the server refused the last Confirm, shown in the payment popup until something is changed.
  const [submitError, setSubmitError] = useState('');
  const [cashReceived, setCashReceived] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const submittingPayment = useRef(false);
  // Sent with the payment so a retried request can find the payment the server already saved.
  const confirmationAttempt = useRef<{ payload: string; key: string } | null>(null);

  // Print Modal State
  const [printReg, setPrintReg] = useState<Registration | null>(null);
  const [printPaymentId, setPrintPaymentId] = useState<string | undefined>();

  // Release Modal State
  const [releaseReg, setReleaseReg] = useState<Registration | null>(null);

  const fetchRegistrations = useCallback(async () => {
    const generation = ++fetchGeneration.current;
    setRequest((current) => ({ ...current, pending: true, error: '' }));
    try {
      const [records, todaysPayments, todaysRefunds, lastPayment, eligibleIds, editIds, dayClose] = await Promise.all([
        pb.collection('registrations').getFullList<Registration>({
          sort: '-created',
          expand: 'organization,level,course,package,session_type',
          requestKey: null,
        }),
        // Only payments received today (studio time) that were not voided or refunded.
        pb.collection('payments').getFullList<PaymentRecord>({
          filter: pb.filter("created >= {:start} && (status = 'completed' || status = '')", { start: studioDayStartUtc() }),
          fields: 'amount,cashier_id',
          requestKey: null,
        }),
        // Refunds given today come off today's total. (Older servers have no refunds: treat as none.)
        pb.collection('refunds').getFullList<RefundRecord>({
          filter: pb.filter('created >= {:start}', { start: studioDayStartUtc() }),
          fields: 'amount,refunded_by_id',
          requestKey: null,
        }).catch((error: unknown) => {
          if (error instanceof ClientResponseError && error.status === 404) return [];
          throw error;
        }),
        // The most recent counted payment, shown under the total (e.g. when today is still ₱0).
        pb.collection('payments').getList<PaymentRecord>(1, 1, {
          filter: "status = 'completed' || status = ''",
          sort: '-created',
          fields: 'created',
          requestKey: null,
        }),
        pb.send<string[]>('/api/studioflow/deletable-registrations', { requestKey: null, cache: 'no-store' }),
        pb.send<string[]>('/api/studioflow/cashier-editable-registrations', { requestKey: null, cache: 'no-store' }),
        pb.send<{ blind?: boolean }>('/api/studioflow/day-close', { requestKey: null, cache: 'no-store' }).catch(() => null),
      ]);
      if (generation !== fetchGeneration.current) return;
      setRegistrations(records);
      setDeletableIds(new Set(Array.isArray(eligibleIds) ? eligibleIds : []));
      setEditableIds(new Set(Array.isArray(editIds) ? editIds : []));
      const refundedToday = todaysRefunds.reduce((sum, refund) => sum + toCentavos(refund.amount), 0);
      setCollectedTodayCentavos(todaysPayments.reduce((sum, payment) => sum + toCentavos(payment.amount), 0) - refundedToday);
      setRefundedTodayCentavos(refundedToday);
      const me = pb.authStore.record?.id;
      setOwnToday(!dayClose || dayClose.blind ? null
        : todaysPayments.reduce((sum, payment) => sum + (payment.cashier_id === me ? toCentavos(payment.amount) : 0), 0)
          - todaysRefunds.reduce((sum, refund) => sum + (refund.refunded_by_id === me ? toCentavos(refund.amount) : 0), 0));
      setRefundsToday(todaysRefunds.length);
      setPaymentsToday(todaysPayments.length);
      setLastPaymentAt(lastPayment.items[0]?.created ?? '');
      setRequest({ ready: true, pending: false, error: '' });
    } catch (err) {
      if (generation !== fetchGeneration.current) return;
      console.error('Failed to fetch registrations:', err);
      setRequest((current) => ({ ...current, pending: false, error: 'Could not load the latest cashier records.' }));
    }
  }, []);

  const live = useRealtimeClient();
  useEffect(() => {
    void fetchRegistrations();
    // A burst of live events (one payment sends several) reloads the list once.
    const reload = coalesce(fetchRegistrations);
    const stopRegistrations = mountSubscription(
      (listener) => live.collection('registrations').subscribe('*', listener), reload);
    const stopDeleted = mountSubscription(
      (listener) => live.realtime.subscribe('studioflow-registration-deleted', listener), reload);
    return () => {
      fetchGeneration.current += 1;
      reload.cancel();
      stopRegistrations();
      stopDeleted();
    };
  }, [live, fetchRegistrations]);

  const deleteRegistration = async (reg: Registration, reason: string) => {
    try {
      await pb.send(`/api/studioflow/registrations/${reg.id}/delete`, { method: 'POST', body: { reason }, requestKey: null });
      setRegistrations((current) => current.filter((item) => item.id !== reg.id));
      setDeleteReg(null);
      toast.success('Registration deleted.');
    } catch (error) {
      if (error instanceof ClientResponseError) {
        if (error.status === 409 || error.status === 404) {
          setDeleteReg(null);
          toast.error(error.response.message || 'This registration is no longer available.');
          return;
        }
        if (error.status === 401 || error.status === 403) return 'Your account does not have permission to delete this registration.';
        if (error.status === 400) return error.response.message || 'Check the deletion reason and try again.';
        if (error.status >= 500) return 'The server could not delete the registration. Try again.';
      }
      return 'Deletion could not be confirmed. Check your connection and try again.';
    } finally {
      void fetchRegistrations();
    }
  };

  // At Manila midnight "Collected Today" starts over on its own, even if the screen was left open.
  // A sleeping PC can miss the timer, so the day is also checked when the window gets focus.
  useEffect(() => {
    const rollOver = () => {
      const today = studioDayStartUtc();
      if (today !== studioDay) {
        setStudioDay(today);
        void fetchRegistrations();
      }
    };
    const nextMidnight = Date.parse(studioDay.replace(' ', 'T')) + 86_400_000;
    const timer = setTimeout(rollOver, Math.max(1_000, nextMidnight - Date.now() + 1_000));
    window.addEventListener('focus', rollOver);
    document.addEventListener('visibilitychange', rollOver);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', rollOver);
      document.removeEventListener('visibilitychange', rollOver);
    };
  }, [studioDay, fetchRegistrations]);

  useEffect(() => () => paymentRequest.current?.abort(), []);

  // The order as the payment popup needs it: balance worked out from its receipts, read fresh.
  const loadPaymentOrder = useCallback(async (reg: Registration, signal: AbortSignal) => {
    const options = { requestKey: null, cache: 'no-store' as const, signal };
    const [latest, payments, refunds] = await Promise.all([
      pb.collection('registrations').getOne<Registration>(reg.id, {
        ...options, expand: 'organization,level,course,package,session_type',
      }),
      pb.collection('payments').getFullList<PaymentRecord>({
        filter: pb.filter('registration = {:registration}', { registration: reg.id }),
        ...options,
      }),
      pb.collection('refunds').getFullList<RefundRecord>({
        filter: pb.filter('registration = {:registration}', { registration: reg.id }),
        ...options,
      }).catch((error: unknown) => {
        if (error instanceof ClientResponseError && error.status === 404) return [];
        throw error;
      }),
    ]);
    const refundedCentavos = refunds.reduce((sum, refund) => sum + toCentavos(refund.amount), 0);
    // Net paid: counted payments minus money given back.
    const paidCentavos = payments.reduce((sum, payment) =>
      (payment.status || 'completed') === 'completed' ? sum + toCentavos(payment.amount) : sum, 0) - refundedCentavos;
    const totalCentavos = toCentavos(latest.total_amount || 0);
    const balanceCentavos = Math.max(0, totalCentavos - paidCentavos);
    const hydrated = {
      ...latest,
      paid_amount: fromCentavos(paidCentavos),
      refunded_amount: fromCentavos(refundedCentavos),
      balance: fromCentavos(balanceCentavos),
    };
    return { latest, hydrated };
  }, []);

  const openPaymentModal = useCallback(async (reg: Registration) => {
    if (submittingPayment.current) return;
    paymentRequest.current?.abort();
    const controller = new AbortController();
    paymentRequest.current = controller;
    const { signal } = controller;
    setPaymentPreview(reg);
    setSelectedReg(null);
    setPaymentLoadError('');
    setSubmitError('');
    try {
      const { latest, hydrated } = await loadPaymentOrder(reg, signal);
      if (signal.aborted) return;
      const mode: CollectionMode = !canUseCollectionMode(hydrated, 'full')
        ? 'additional' : latest.payment_type === 'downpayment' ? 'initial' : 'full';
      confirmationAttempt.current = null;
      setSelectedReg(hydrated);
      setPaymentType(mode);
      // Never carried over from the last client: cash recorded as GCash breaks the day close.
      setPaymentMethod('cash');
      // Downpayment: start from what the client said at the kiosk; the cashier types what is handed over.
      setAmountPaid(mode === 'initial' && (latest.planned_downpayment ?? 0) > 0 ? String(latest.planned_downpayment) : '');
      setRemarks('');
      setCashReceived('');
    } catch (err) {
      if (signal.aborted) return;
      console.error('Failed to load current payment balance:', err);
      setPaymentLoadError('Could not load the latest payment balance.');
    } finally {
      if (paymentRequest.current === controller) paymentRequest.current = null;
    }
  }, [loadPaymentOrder]);

  // Reload the open order without losing what was typed (after a price was set, or when the server
  // says the order changed). The form stays mounted: only the order's figures are replaced.
  const refreshPayment = useCallback(async () => {
    if (!selectedReg || submittingPayment.current) return;
    const controller = new AbortController();
    paymentRequest.current?.abort();
    paymentRequest.current = controller;
    try {
      const { hydrated } = await loadPaymentOrder(selectedReg, controller.signal);
      if (controller.signal.aborted) return;
      confirmationAttempt.current = null;
      setSubmitError('');
      setSelectedReg(hydrated);
      setPaymentPreview(hydrated);
      setPaymentType((mode) => canUseCollectionMode(hydrated, mode) ? mode : canUseCollectionMode(hydrated, 'full') ? 'full' : 'additional');
      void fetchRegistrations();
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Failed to reload the order:', error);
      setSubmitError('Could not reload the order. Check the connection and try again.');
    }
  }, [selectedReg, loadPaymentOrder, fetchRegistrations]);

  const closePaymentModal = useCallback(() => {
    if (submittingPayment.current) return;
    paymentRequest.current?.abort();
    setSelectedReg(null);
    setPaymentPreview(null);
  }, []);

  const openPrintModal = useCallback((reg: Registration, paymentId?: string) => {
    setPrintReg(reg);
    setPrintPaymentId(paymentId);
  }, []);

  const closePrintModal = useCallback(() => {
    setPrintReg(null);
  }, []);

  const openReleaseModal = useCallback((reg: Registration) => {
    setReleaseReg(reg);
  }, []);

  const closeReleaseModal = useCallback(() => {
    setReleaseReg(null);
  }, []);

  const handleReleaseDeliverable = async (id: string, claimedBy: string) => {
    try {
      await pb.collection('registrations').update(id, {
        status: 'released',
        framing_status: 'released',
        claimed_by: claimedBy,
        released_at: new Date().toISOString(),
      });
      toast.success(`Deliverable package released to ${claimedBy}`);
      fetchRegistrations();
    } catch (err) {
      console.error('Failed to release deliverable:', err);
      toast.error('Failed to release package: ' + (err instanceof Error ? err.message : 'Unknown error'));
    }
  };

  const handleConfirmPayment = async ({ balanceDue, discount, amount, queueNumber }: CashierPaymentIntent) => {
    if (!selectedReg || submittingPayment.current) return;
    const request = {
      updated: selectedReg.updated,
      balanceDue,
      discount,
      queueNumber,
      payment: amount === undefined ? undefined : {
        // A first payment of the whole balance is a Full payment.
        amount, type: paymentType === 'initial' && toCentavos(amount) >= balanceDue ? 'full' : paymentType, method: paymentMethod, cashierName,
        cash: paymentMethod === 'cash' ? Number(cashReceived) : 0,
        remarks: remarks.trim(),
      },
    };
    const payload = JSON.stringify(request);
    if (confirmationAttempt.current?.payload !== payload) {
      confirmationAttempt.current = { payload, key: randomId() };
    }
    const clientKey = confirmationAttempt.current.key;
    submittingPayment.current = true;
    setIsProcessing(true);
    setSubmitError('');
    try {
      const confirm = () => pb.send<{ registration: Registration; paymentId: string; changeAmount: number }>(
        `${workflowApi}/registrations/${selectedReg.id}/confirm-payment`,
        { method: 'POST', body: { ...request, clientKey }, requestKey: null },
      );
      const result = await confirm().catch((error: unknown) => {
        if (error instanceof ClientResponseError && (error.status === 0 || error.status >= 500)) return confirm();
        throw error;
      });
      const updated = { ...result.registration, expand: selectedReg.expand };
      setRegistrations((prev) => prev.map((reg) => reg.id === updated.id ? updated : reg));
      setSelectedReg(null);
      setPaymentPreview(null);
      setPrintReg(updated);
      setPrintPaymentId(result.paymentId || undefined);
      refreshClientDocuments(updated.id, toast.warning);
      toast.success(result.changeAmount
        ? `Payment recorded. Change: ₱${result.changeAmount.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`
        : result.paymentId ? 'Payment recorded successfully.' : 'Discount settlement recorded.');
      void fetchRegistrations();
    } catch (error: unknown) {
      setSubmitError(workflowError(error));
    } finally {
      submittingPayment.current = false;
      setIsProcessing(false);
    }
  };

  // Orders matching the school picker and the Advanced Filters; the tabs and their counts use this.
  const inGroupAllDays = useMemo(
    () => registrations.filter((r) => matchesClientGroup(r, clientGroup) && matchesCashierFilters(r, filters)),
    [registrations, clientGroup, filters]
  );
  // The day filters (registered that studio day); each tab's count follows its own.
  const onDay = useCallback((list: Registration[], choice: DayChoice) => {
    const wanted = dayOf(choice);
    return wanted ? list.filter((r) => studioDayOf(r.created) === wanted) : list;
  }, []);
  const inGroup = useMemo(() => onDay(inGroupAllDays, newDay), [onDay, inGroupAllDays, newDay]);
  const inGroupWide = useMemo(() => onDay(inGroupAllDays, wideDay), [onDay, inGroupAllDays, wideDay]);
  const filterOptions = useMemo(() => cashierFilterOptions(registrations), [registrations]);

  const pendingCount = useMemo(
    () => inGroup.filter((r) => r.status === 'pending_payment').length,
    [inGroup]
  );

  const paidCount = useMemo(
    () => inGroup.filter((r) => r.status !== 'pending_payment' && r.status !== 'cancelled').length,
    [inGroup]
  );

  // Balances and Ready for Pickup are about older orders (a client back to pay the rest or to pick up):
  // they use the every-day setting (All days unless the cashier narrows it).
  const balanceCount = useMemo(
    // Cancelled orders owe nothing, so they are not in Balances.
    () => inGroupWide.filter((r) => r.balance > 0 && r.status !== 'cancelled').length,
    [inGroupWide]
  );

  const readyCount = useMemo(() => inGroupWide.filter(isWaitingForPickup).length, [inGroupWide]);
  // Money to give back: overpaid orders, and cancelled ones still holding money.
  const refundCount = useMemo(() => inGroupWide.filter((r) => refundableOf(r) > 0).length, [inGroupWide]);

  // Pickup notice: the modal shows the text message; "Mark as notified" records it on the server.
  const [notifyReg, setNotifyReg] = useState<Registration | null>(null);
  const markNotified = async (reg: Registration) => {
    try {
      await pb.send(`/api/studioflow/pickup-notified/${reg.id}`, { method: 'POST' });
      toast.success(`JO ${reg.job_order_no} marked as notified.`);
      setNotifyReg(null);
      fetchRegistrations();
    } catch (err) {
      toast.error('Could not record the notice: ' + (err instanceof Error ? err.message : 'Unknown error'));
    }
  };

  const totalCollectedToday = fromCentavos(collectedTodayCentavos);

  const inTab = useCallback((list: Registration[]) => list.filter((r) => {
      if (!matchesClientSearch(r, searchQuery)) return false;

      if (activeTab === 'pending') {
        return r.status === 'pending_payment';
      }
      if (activeTab === 'paid') {
        return r.status !== 'pending_payment' && r.status !== 'cancelled';
      }
      if (activeTab === 'balances') {
        return r.balance > 0 && r.status !== 'cancelled';
      }
      if (activeTab === 'refunds') {
        return refundableOf(r) > 0;
      }
      if (activeTab === 'ready') {
        return isWaitingForPickup(r);
      }
      return true;
    }), [searchQuery, activeTab]);
  // Which day setting is in use: New and Paid's own, or the every-day one (Balances, Ready for Pickup,
  // and a search: a name typed is looked for on every day unless the cashier narrows it).
  const everyDay = activeTab === 'balances' || activeTab === 'ready' || activeTab === 'refunds' || !!searchQuery.trim();
  const day = everyDay ? wideDay : newDay;
  const setDay = everyDay ? setWideDay : setNewDay;
  const shownGroup = everyDay ? inGroupWide : inGroup;
  const filteredRegistrations = useMemo(() => inTab(shownGroup), [inTab, shownGroup]);
  // Matches on other days, left out by the day filter (the page offers "Show all days").
  const hiddenByDay = useMemo(() => (shownGroup === inGroupAllDays ? 0 : inTab(inGroupAllDays).length - filteredRegistrations.length),
    [inTab, shownGroup, inGroupAllDays, filteredRegistrations]);

  return {
    registrations,
    editableIds,
    applyRegistrationEdit: (saved: Registration) => {
      setRegistrations((current) => current.map((reg) => reg.id === saved.id ? saved : reg));
      void fetchRegistrations();
    },
    deletableIds,
    deleteReg,
    openDeleteModal: setDeleteReg,
    closeDeleteModal: () => setDeleteReg(null),
    deleteRegistration,
    filteredRegistrations,
    request: {
      loading: request.pending && !request.ready, refreshing: request.pending && request.ready,
      error: request.error, onRetry: fetchRegistrations,
    },
    hasLoaded: request.ready,
    activeTab,
    setActiveTab,
    searchQuery,
    setSearchQuery,
    clientGroup,
    setClientGroup,
    day,
    setDay,
    /** The day setting shown is the every-day one (Balances, Ready for Pickup, a search). */
    everyDay,
    hiddenByDay,
    filters,
    filterOptions,
    toggleFilter,
    clearFilters: () => setFilters(emptyCashierFilters),
    visibleColumns,
    toggleColumn,
    quickButtons,
    toggleQuickButton,
    resetColumns: () => setVisibleColumns(defaultCashierColumns),
    pendingCount,
    paidCount,
    balanceCount,
    readyCount,
    refundCount,
    ownToday: ownToday === null ? null : fromCentavos(ownToday),
    notifyReg,
    openNotifyModal: setNotifyReg,
    closeNotifyModal: () => setNotifyReg(null),
    markNotified,
    totalCollectedToday,
    paymentsToday,
    refundsToday,
    refundedToday: fromCentavos(refundedTodayCentavos),
    lastPaymentAt,
    fetchRegistrations,
    // Payment Modal
    paymentPreview,
    paymentLoadError,
    selectedReg,
    openPaymentModal,
    closePaymentModal,
    paymentType,
    setPaymentType,
    amountPaid,
    setAmountPaid,
    paymentMethod,
    setPaymentMethod,
    cashierName,
    submitError,
    refreshPayment,
    remarks,
    setRemarks,
    cashReceived,
    setCashReceived,
    isProcessing,
    handleConfirmPayment,
    // Print Modal
    printReg,
    printPaymentId,
    openPrintModal,
    closePrintModal,
    // Release Modal
    releaseReg,
    openReleaseModal,
    closeReleaseModal,
    handleReleaseDeliverable,
  };
}
