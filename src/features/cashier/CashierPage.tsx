import { ALL_CLIENTS } from '../../utils/clientGroup';
import React, { useState } from 'react';
import type { Registration, RefundRecord } from '../../types';
import { RefundModal } from '../admin/components/LedgerActionModals';
import { PrintRefundSlipModal } from '../admin/components/PrintRefundSlipModal';
import { refundableOf } from './refund';
import { useMayGiveBack } from './moneyRights';
import { pb } from '../../db/pocketbase';
import { CashierAddOnModal } from './components/CashierAddOnModal';
import { CounterPriceModal } from './components/CounterPriceModal';
import { unpricedItems } from '../../utils/counterPrice';
import { PriorityNumberModal } from './components/PriorityNumberModal';
import { UpdatedJobOrderPrompt } from '../receipts/UpdatedJobOrderPrompt';
import { useToast } from '../../context/ToastContext';
import { refreshClientDocuments } from '../receipts/clientDocuments';
import { addedAddOnNames, hasPrintedJobOrder } from '../receipts/receiptData';
import { useCashierState } from './useCashierState';
import { CashierHeader } from './components/CashierHeader';
import { CashierFilterBar } from './components/CashierFilterBar';
import { CashierTable } from './components/CashierTable';
import { PaymentModal } from './components/PaymentModal';
import { PrintReceiptModal } from './components/PrintReceiptModal';
import { ReleaseDeliverableModal } from './components/ReleaseDeliverableModal';
import { NotifyPickupModal } from './components/NotifyPickupModal';
import { DeleteRegistrationModal } from './components/DeleteRegistrationModal';
import { CashierRegistrationEditor } from './components/CashierRegistrationEditor';
import { useStudioSettings } from '../../hooks/useStudioSettings';
import { DayCloseModal } from './components/DayCloseModal';
import { CashierExpenseModal } from '../expenses/CashierExpenseModal';
import { CashTakenModal } from '../expenses/CashTaken';

export const CashierPage: React.FC = () => {
  const cashier = useCashierState();
  const { deleteReg } = cashier;
  const { pickupMessage, sessionTypes } = useStudioSettings();
  const { toast } = useToast();
  const [editId, setEditId] = useState('');
  // Add-ons the client asks for at the counter, then: print the updated job order or collect now.
  const [addOnReg, setAddOnReg] = useState<Registration | null>(null);
  const [afterAdd, setAfterAdd] = useState<{ reg: Registration; added: string[] } | null>(null);
  // Add-ons priced at the counter (big frames): the cashier types the price and note. `thenPay`: a
  // frame was just added, so the payment popup opens after. (The payment popup prices them itself.)
  const [counter, setCounter] = useState<{ reg: Registration; thenPay: boolean } | null>(null);
  // Refunds at the counter (an overpaid order after a price change, or a cancelled one): the refund
  // popup, then its slip to print and have the client sign. It comes off this cashier's drawer.
  const [refundReg, setRefundReg] = useState<Registration | null>(null);
  // The admin may limit refunds and paid-order discounts to chosen cashiers.
  const mayGiveBack = useMayGiveBack();
  const [refundSlip, setRefundSlip] = useState<{ registration: Registration; refund: RefundRecord } | null>(null);
  const [closingDay, setClosingDay] = useState(false);
  // Correcting a priority number typed wrong (the stub the client holds).
  const [priorityReg, setPriorityReg] = useState<Registration | null>(null);
  const [recordingExpense, setRecordingExpense] = useState(false);
  const [takingCash, setTakingCash] = useState(false);

  return (
    <div className="w-full max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 xl:px-12 py-6 sm:py-8">
      {/* Header Banner */}
      <CashierHeader hasLoaded={cashier.hasLoaded} loading={cashier.request.loading}
        totalCollectedToday={cashier.totalCollectedToday}
        paymentsToday={cashier.paymentsToday}
        refundsToday={cashier.refundsToday}
        refundedToday={cashier.refundedToday}
        lastPaymentAt={cashier.lastPaymentAt}
        ownToday={cashier.ownToday}
        onRefresh={cashier.fetchRegistrations}
        onCloseDay={() => setClosingDay(true)}
        onExpense={() => setRecordingExpense(true)}
        onCashTaken={() => setTakingCash(true)}
      />

      {/* Reload on close: after a blind count, "Yours" under Collected Today shows again. */}
      {closingDay && <DayCloseModal onClose={() => { setClosingDay(false); void cashier.fetchRegistrations(); }} />}
      {recordingExpense && <CashierExpenseModal onClose={() => setRecordingExpense(false)} />}
      {takingCash && <CashTakenModal onClose={() => setTakingCash(false)} />}

      {/* Filter Tabs & Search Bar */}
      <CashierFilterBar
        activeTab={cashier.activeTab}
        onSelectTab={cashier.setActiveTab}
        pendingCount={cashier.pendingCount}
        paidCount={cashier.paidCount}
        balanceCount={cashier.balanceCount}
        readyCount={cashier.readyCount}
        refundCount={cashier.refundCount}
        registrations={cashier.registrations}
        clientGroup={cashier.clientGroup}
        onClientGroupChange={cashier.setClientGroup}
        day={cashier.day}
        onDayChange={cashier.setDay}
        hiddenByDay={cashier.hiddenByDay}
        searchQuery={cashier.searchQuery}
        onSearchChange={cashier.setSearchQuery}
        filters={cashier.filters}
        filterOptions={cashier.filterOptions}
        onToggleFilter={cashier.toggleFilter}
        onClearFilters={cashier.clearFilters}
        visibleColumns={cashier.visibleColumns}
        onToggleColumn={cashier.toggleColumn}
        onResetColumns={cashier.resetColumns}
        quickButtons={cashier.quickButtons}
        onToggleQuickButton={cashier.toggleQuickButton}
      />

      <CashierTable
        registrations={cashier.filteredRegistrations}
        visibleColumns={cashier.visibleColumns}
        request={cashier.request}
        searching={Boolean(cashier.searchQuery.trim())}
        filtered={cashier.clientGroup !== ALL_CLIENTS || Object.values(cashier.filters).some((values) => values.length > 0)}
        onOpenPayment={cashier.openPaymentModal}
        onOpenEdit={(reg) => setEditId(reg.id)}
        editableIds={cashier.editableIds}
        onOpenDelete={cashier.activeTab === 'pending' ? cashier.openDeleteModal : undefined}
        deletableIds={cashier.deletableIds}
        quickButtons={cashier.quickButtons}
        onOpenPrint={(reg) => cashier.openPrintModal(reg)}
        onOpenRelease={cashier.openReleaseModal}
        onOpenAddOn={setAddOnReg}
        onOpenCounterPrice={(reg) => setCounter({ reg, thenPay: false })}
        onOpenRefund={mayGiveBack ? setRefundReg : undefined}
        pickupMode={cashier.activeTab === 'ready'}
        onOpenNotify={cashier.openNotifyModal}
        onOpenPriority={setPriorityReg}
        priorityOrder={cashier.activeTab === 'paid'}
      />

      {priorityReg && (
        <PriorityNumberModal registration={priorityReg} onClose={() => setPriorityReg(null)}
          onSaved={(saved, message) => {
            const before = priorityReg;
            setPriorityReg(null);
            toast.success(message);
            cashier.applyRegistrationEdit({ ...before, ...saved, expand: before.expand });
            // The job order and receipts print the number: the saved PDFs follow, and the stub on paper needs a reprint.
            if (saved.job_order_no) {
              refreshClientDocuments(saved.id, toast.warning);
              if (hasPrintedJobOrder(saved)) toast.warning(`Reprint JO ${saved.job_order_no} if the client's copy shows the old priority number.`);
            }
          }} />
      )}

      {editId && (
        <CashierRegistrationEditor key={editId} id={editId} sessionTypes={sessionTypes} mayGiveBack={mayGiveBack} onClose={() => setEditId('')}
          onSaved={(saved, before) => {
            cashier.applyRegistrationEdit(saved);
            setEditId('');
            toast.success('Job order updated.');
            // A paid job order, as after an admin's edit: its saved PDFs follow, a moved production is
            // said, the updated job order is offered (with the new balance to collect), and an
            // overpaid order is pointed to the refund.
            if (!saved.job_order_no) return;
            refreshClientDocuments(saved.id, toast.warning);
            if (saved.framing_status === 'in_production' && before.framing_status !== 'in_production') {
              toast.warning(`JO ${saved.job_order_no} is back in production for the new item. Don't release it until an admin marks it ready.`);
            }
            const added = addedAddOnNames(before.add_ons, saved.add_ons);
            const packageChanged = saved.package !== before.package;
            const totalChanged = saved.total_amount !== before.total_amount;
            if (hasPrintedJobOrder(saved) && (added.length || packageChanged || totalChanged)) {
              setAfterAdd({ reg: saved, added: [...added, ...(packageChanged ? [`Package: ${saved.package_snapshot?.name ?? 'changed'}`] : [])] });
            }
            // Now overpaid (a lower total): give the difference back right away.
            if (refundableOf(saved) > 0) {
              if (mayGiveBack) setRefundReg(saved);
              else toast.warning('This order is now overpaid. Ask the admin to give the refund.');
            }
            void cashier.fetchRegistrations();
          }} />
      )}

      {deleteReg && (
        <DeleteRegistrationModal
          registration={deleteReg}
          onClose={cashier.closeDeleteModal}
          onDelete={(reason) => cashier.deleteRegistration(deleteReg, reason)}
        />
      )}

      {addOnReg && (
        <CashierAddOnModal registration={addOnReg} onClose={() => setAddOnReg(null)}
          onSaved={(saved, added) => {
            setAddOnReg(null);
            toast.success(`Added ${added.join(', ')}. New balance ₱${saved.balance.toLocaleString('en-PH', { minimumFractionDigits: 2 })}.`);
            if (saved.framing_status === 'in_production' && addOnReg.framing_status !== 'in_production') {
              toast.warning(`JO ${saved.job_order_no} is back in production for the new item. Don't release it until an admin marks it ready.`);
            }
            if (saved.job_order_no) refreshClientDocuments(saved.id, toast.warning);
            void cashier.fetchRegistrations();
            // A frame priced at the counter was added: its price first.
            if (unpricedItems(saved).length) setCounter({ reg: saved, thenPay: saved.balance > 0 || !saved.job_order_no });
            else if (saved.job_order_no) setAfterAdd({ reg: saved, added });
            else if (saved.balance > 0) void cashier.openPaymentModal(saved);
          }} />
      )}
      {refundReg && (
        <RefundModal registration={refundReg} refundable={refundableOf(refundReg)} onClose={() => setRefundReg(null)}
          onRefund={(refund) => pb.send<RefundRecord>('/api/studioflow/refunds', { method: 'POST', body: refund, requestKey: null })}
          onRecorded={(refund) => {
            const registration = refundReg;
            setRefundReg(null);
            setRefundSlip({ registration, refund });
            toast.success(`${refund.refund_no}: ₱${refund.amount.toLocaleString('en-PH', { minimumFractionDigits: 2 })} given back. It comes off your drawer in Close my day.`);
            if (registration.job_order_no) refreshClientDocuments(registration.id, toast.warning);
            void cashier.fetchRegistrations();
          }} />
      )}
      {refundSlip && (
        <PrintRefundSlipModal registration={refundSlip.registration} refund={refundSlip.refund} justRecorded onClose={() => setRefundSlip(null)} />
      )}
      {afterAdd && (
        <UpdatedJobOrderPrompt registrationId={afterAdd.reg.id} added={afterAdd.added} cashierName={cashier.cashierName}
          balance={afterAdd.reg.balance}
          onCollect={() => { const reg = afterAdd.reg; setAfterAdd(null); void cashier.openPaymentModal(reg); }}
          onClose={() => setAfterAdd(null)} />
      )}

      {/* PAYMENT COLLECTION MODAL */}
      {cashier.paymentPreview && (
        <PaymentModal
          preview={cashier.paymentPreview}
          registration={cashier.selectedReg}
          loadError={cashier.paymentLoadError}
          onRetry={() => {
            if (cashier.paymentPreview) void cashier.openPaymentModal(cashier.paymentPreview);
          }}
          onClose={cashier.closePaymentModal}
          onSubmit={cashier.handleConfirmPayment}
          isProcessing={cashier.isProcessing}
          paymentType={cashier.paymentType}
          onPaymentTypeChange={cashier.setPaymentType}
          amountPaid={cashier.amountPaid}
          onAmountPaidChange={cashier.setAmountPaid}
          paymentMethod={cashier.paymentMethod}
          onPaymentMethodChange={cashier.setPaymentMethod}
          cashierName={cashier.cashierName}
          remarks={cashier.remarks}
          onRemarksChange={cashier.setRemarks}
          cashReceived={cashier.cashReceived}
          onCashReceivedChange={cashier.setCashReceived}
          submitError={cashier.submitError}
          onReload={() => void cashier.refreshPayment()}
          onPriceSaved={() => {
            const reg = cashier.selectedReg;
            if (reg?.job_order_no) refreshClientDocuments(reg.id, toast.warning);
            void cashier.refreshPayment();
          }}
        />
      )}
      {counter && (
        <CounterPriceModal registration={counter.reg} onClose={() => setCounter(null)} onSaved={() => {
          const { reg, thenPay } = counter;
          setCounter(null);
          if (reg.job_order_no) refreshClientDocuments(reg.id, toast.warning);
          void cashier.fetchRegistrations();
          if (thenPay) void cashier.openPaymentModal(reg);
        }} />
      )}

      {/* PRINT RECEIPT MODAL */}
      {cashier.printReg && (
        <PrintReceiptModal
          registration={cashier.printReg}
          paymentId={cashier.printPaymentId}
          cashierName={cashier.cashierName}
          onClose={cashier.closePrintModal}
        />
      )}

      {/* RELEASE DELIVERABLE GATE MODAL (T048 / AC022) */}
      {cashier.releaseReg && (
        <ReleaseDeliverableModal
          registration={cashier.releaseReg}
          onClose={cashier.closeReleaseModal}
          onConfirmRelease={cashier.handleReleaseDeliverable}
          onOpenPaymentModal={cashier.openPaymentModal}
        />
      )}

      {/* PICKUP NOTICE (text message to the client) */}
      {cashier.notifyReg && (
        <NotifyPickupModal
          registration={cashier.notifyReg}
          template={pickupMessage}
          onClose={cashier.closeNotifyModal}
          onMarkNotified={cashier.markNotified}
        />
      )}
    </div>
  );
};
