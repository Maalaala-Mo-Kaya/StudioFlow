import type React from 'react';
import type { DataRequestState } from '../../../components/common/DataFeedback';
import { CreditCard, Banknote, Printer, PackageCheck, MessageSquare, Pencil, Plus, Tag, Trash2, Undo2, type LucideIcon } from 'lucide-react';
import { priorityDayLabel, priorityKey } from '../../../utils/priority';
import { refundableOf } from '../refund';
import { PickupNoticeInfo } from './PickupNoticeInfo';
import type { Registration } from '../../../types';
import { counterItems, unpricedItems } from '../../../utils/counterPrice';
import { RegistrationStatusBadge } from '../../../components/RegistrationStatusBadge';
import { isReadyForRelease, releaseBlocker } from '../../../utils/releaseReadiness';
import { formatClientName, formatCurrency, formatQueueNumber } from '../../../utils/formatters';
import { discountRate } from '../../../utils/revenue';
import { DataTable, tableActions } from '../../../components/common/DataTable';
import type { DataTableColumn } from '../../../components/common/DataTable';
import { CashierMobileCard } from './CashierMobileCard';
import { clientDetail, clientGroup, clientSummary } from '../../../utils/clientInfo';

interface CashierTableProps {
  registrations: Registration[];
  request: DataRequestState;
  filtered: boolean;
  searching: boolean;
  onOpenPayment: (reg: Registration) => void;
  onOpenEdit?: (reg: Registration) => void;
  editableIds: ReadonlySet<string>;
  onOpenDelete?: (reg: Registration) => void;
  deletableIds: ReadonlySet<string>;
  onOpenPrint: (reg: Registration) => void;
  onOpenRelease: (reg: Registration) => void;
  /** Add add-ons at the counter (open, unreleased orders). */
  onOpenAddOn?: (reg: Registration) => void;
  /** Price (and note) of add-ons priced at the counter, e.g. big frames. */
  onOpenCounterPrice?: (reg: Registration) => void;
  /** Give back money (an overpaid or cancelled order). */
  onOpenRefund?: (reg: Registration) => void;
  /** Ready for Pickup tab: shows when each order became ready and whether the client was told. */
  pickupMode?: boolean;
  onOpenNotify?: (reg: Registration) => void;
  /** Correct the priority number (wrong stub typed). */
  onOpenPriority?: (reg: Registration) => void;
  /** Paid tab: clients in priority-number order, as the stations take them. */
  priorityOrder?: boolean;
  /** Columns chosen under Advanced Filters → Show Columns (Actions always shows). */
  visibleColumns?: readonly string[];
}

export function CashierTable({
  registrations, request, filtered, searching, onOpenPayment, onOpenEdit, editableIds, onOpenDelete, deletableIds, onOpenPrint, onOpenRelease, onOpenAddOn, onOpenCounterPrice, onOpenRefund,
  pickupMode = false, onOpenNotify, onOpenPriority, priorityOrder = false, visibleColumns,
}: CashierTableProps) {
  const columns: DataTableColumn<Registration>[] = [
    {
      id: 'job', width: 128, header: 'JOB ORDER №', sortable: true, accessor: (reg) => reg.job_order_no,
      headerClassName: 'whitespace-nowrap',
      cell: (reg) => (
        <span className="whitespace-nowrap font-mono font-black text-red-600 text-sm">
          {reg.job_order_no?.trim() || '—'}
        </span>
      ),
    },
    {
      // The stub number the client holds (the stations call clients in this order); ✎ corrects it.
      id: 'priority', width: 96, header: 'PRIORITY', sortable: true, accessor: priorityKey,
      headerClassName: 'whitespace-nowrap',
      cell: (reg) => reg.queue_number ? (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span className="font-mono font-black text-sm" title={reg.queue_day ? `Numbered on ${reg.queue_day}` : undefined}>
            {formatQueueNumber(reg.queue_number)}
            {priorityDayLabel(reg.queue_day) && <span className="block text-[9px] font-bold text-neutral-500">{priorityDayLabel(reg.queue_day)}</span>}
          </span>
          {onOpenPriority && !['released', 'cancelled'].includes(reg.status) && (
            <button type="button" onClick={() => onOpenPriority(reg)} aria-label={`Change priority number of ${formatClientName(reg)}`}
              title="Change the priority number (wrong stub typed)"
              className="inline-flex size-7 items-center justify-center border border-line text-gold-soft hover:bg-gold-wash cursor-pointer">
              <Pencil className="w-3 h-3" />
            </button>
          )}
        </span>
      ) : <span className="text-neutral-400">—</span>,
    },
    {
      id: 'name', minWidth: 176, header: 'Client Name', sortable: true,
      accessor: (reg) => `${reg.family_name} ${reg.given_name}`,
      cell: (reg) => <>{formatClientName(reg)}
        {!reg.job_order_no && <span className="mt-0.5 block break-all font-mono text-[10px] normal-case text-neutral-500">Ref {reg.id}</span>}
      </>,
      cellClassName: 'font-black uppercase text-sm',
    },
    {
      id: 'school', minWidth: 166, header: 'School / Session', sortable: true, accessor: (reg) => clientSummary(reg, true),
      cell: (reg) => (
        <>
          <div className="font-bold text-ink">
            {clientGroup(reg, true) || 'School N/A'}
          </div>
          <div className="text-[11px] text-neutral-500 font-medium">
            {clientDetail(reg) || 'Gen Program'}{' '}
            {reg.section ? `• Sec ${reg.section}` : ''}
          </div>
        </>
      ),
    },
    {
      id: 'package', width: 110, header: 'Package', sortable: true, accessor: (reg) => reg.expand?.package?.code,
      cell: (reg) => (
        <span className="font-mono font-black text-xs bg-gold-wash border border-line text-ink px-2 py-0.5">
          {reg.expand?.package?.code || 'PKG'}
        </span>
      ),
    },
    {
      id: 'total', width: 102, header: 'Total', sortable: true, accessor: (reg) => reg.total_amount,
      cellClassName: 'font-mono font-black text-sm',
      cell: (reg) => formatCurrency(reg.total_amount),
    },
    {
      id: 'balance', width: 124, header: 'Paid / Balance', sortable: true, accessor: (reg) => reg.balance,
      cellClassName: 'font-mono',
      cell: (reg) => (
        <>
          <div className="text-emerald-700 font-black">
            {formatCurrency(reg.paid_amount)}
          </div>
          {reg.balance > 0 ? (
            <div className="text-red-600 font-black text-[11px]">
              Bal: {formatCurrency(reg.balance)}
            </div>
          ) : (
            <div className="text-neutral-400 font-bold text-[10px] uppercase">
              Settled
            </div>
          )}
          {/* A discounted order says so at a glance (its reason shows on hover). */}
          {reg.revenue_discount && reg.status !== 'cancelled' && (
            <div className="text-amber-700 font-bold text-[10px]" title={reg.revenue_discount.reason ? `Discount reason: ${reg.revenue_discount.reason}` : undefined}>
              Discount {discountRate(reg.revenue_discount, reg.total_amount)} · −{formatCurrency(((reg.revenue_discount.studio ?? 0) + (reg.revenue_discount.mua ?? 0)) / 100, { exact: true })}
            </div>
          )}
          {/* paid_amount is net of refunds: say when money was given back, so ₱0 paid isn't mistaken for "never paid". */}
          {(reg.refunded_amount ?? 0) > 0 && (
            <div className="text-neutral-600 font-bold text-[10px]" title="Money given back to the client (recorded by an admin)">
              Refunded {formatCurrency(reg.refunded_amount ?? 0)}
            </div>
          )}
        </>
      ),
    },
    {
      id: 'status', width: 136, header: 'Status', sortable: true, accessor: (reg) => reg.status,
      cell: (reg) => (
        <RegistrationStatusBadge status={reg.status} />
      ),
    },
    {
      id: 'pickup', minWidth: 164, header: 'Pickup Notice', sortable: true, visible: pickupMode,
      accessor: (reg) => reg.ready_at ?? '',
      cell: (reg) => <PickupNoticeInfo reg={reg} />,
    },
    {
      // One main action on top (what the cashier does next), the rest as small labelled tools under it,
      // so the table fits the screen without scrolling sideways.
      id: 'actions', width: 300, header: 'Actions', align: 'right',
      cell: (reg) => {
        const unpriced = unpricedItems(reg).length > 0;
        const refundable = refundableOf(reg);
        const open = !['released', 'cancelled'].includes(reg.status);
        const canRelease = reg.status !== 'pending_payment' && open;
        const releaseReady = canRelease && reg.balance <= 0 && isReadyForRelease(reg);
        return (
          <div className="flex flex-col items-end gap-1.5">
            <div className={tableActions + ' justify-end gap-1.5'}>
              {pickupMode && onOpenNotify && (
                <MainButton tone="gold" icon={MessageSquare} onClick={() => onOpenNotify(reg)} title="Text the client that the order is ready">Notify</MainButton>
              )}
              {unpriced && onOpenCounterPrice ? (
                <MainButton tone="amber" icon={Tag} onClick={() => onOpenCounterPrice(reg)} title="Type the price of the item priced at the counter (big frame)">Set price</MainButton>
              ) : reg.status === 'pending_payment' ? (
                <MainButton tone="gold" icon={CreditCard} onClick={() => onOpenPayment(reg)}>Pay now</MainButton>
              ) : reg.balance > 0 && reg.status !== 'cancelled' ? (
                <MainButton tone="red" icon={Banknote} onClick={() => onOpenPayment(reg)}>Settle {formatCurrency(reg.balance)}</MainButton>
              ) : releaseReady ? (
                <MainButton tone="green" icon={PackageCheck} onClick={() => onOpenRelease(reg)} title="Release the package to the client">Release</MainButton>
              ) : null}
              {onOpenRefund && refundable > 0 && (
                <MainButton tone="redOutline" icon={Undo2} onClick={() => onOpenRefund(reg)}
                  title="Give back what the client paid above the total (or what a cancelled order holds)">
                  Refund {formatCurrency(refundable, { exact: true })}
                </MainButton>
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-1">
              {onOpenEdit && (
                <ToolButton icon={Pencil} label="Edit" title={editableIds.has(reg.id) ? `Edit ${formatClientName(reg)}` : 'Cancelled: restore it first'}
                  disabled={!editableIds.has(reg.id)} onClick={() => onOpenEdit(reg)} />
              )}
              {onOpenAddOn && open && <ToolButton icon={Plus} label="Add-on" title="Add an add-on the client asks for" onClick={() => onOpenAddOn(reg)} />}
              {onOpenCounterPrice && reg.status !== 'cancelled' && !unpriced && counterItems(reg).length > 0 && (
                <ToolButton icon={Tag} label="Frame" title="Change the price or note of the item priced at the counter" onClick={() => onOpenCounterPrice(reg)} />
              )}
              {reg.job_order_no && <ToolButton icon={Printer} label="Print" title="Print the job order or a receipt" onClick={() => onOpenPrint(reg)} />}
              {canRelease && !releaseReady && (
                <ToolButton icon={PackageCheck} label="Release" muted onClick={() => onOpenRelease(reg)}
                  title={reg.balance > 0 ? 'Release blocked: there is a balance' : releaseBlocker(reg) ?? 'Release package to client'} />
              )}
              {onOpenDelete && deletableIds.has(reg.id) && (
                <ToolButton icon={Trash2} label="Delete" danger title={`Delete the unpaid registration of ${formatClientName(reg)}`} onClick={() => onOpenDelete(reg)} />
              )}
            </div>
          </div>
        );
      },
    },
  ];

  return (
    <DataTable
      key={pickupMode ? 'pickup' : priorityOrder ? 'priority' : 'all'}
      label={pickupMode ? 'Ready for Pickup' : 'Cashier & Receipt Desk'}
      rows={registrations}
      columns={columns}
      visibleColumnIds={visibleColumns ? [...visibleColumns, 'actions'] : undefined}
      getRowId={(reg) => reg.id}
      // Pickup list: longest-waiting orders first.
      defaultSort={pickupMode ? { column: 'pickup', direction: 'ascending' }
        : priorityOrder ? { column: 'priority', direction: 'ascending' } : { column: 'job', direction: 'ascending' }}
      {...request}
      loadingMessage="Loading cashier ledger…"
      filtered={filtered}
      searching={searching}
      emptyMessage={pickupMode ? 'No orders are waiting for pickup.' : 'No cashier records available.'}
      filteredEmptyMessage="No records matching current filter."
      className="animate-enter-delay-1"
      headerClassName="font-mono uppercase tracking-wider"
      rowClassName={() => 'hover:bg-gold-wash/50 transition'}
      renderCompactRow={(reg) => (
        <CashierMobileCard registration={reg} onOpenPayment={onOpenPayment}
          onOpenPrint={onOpenPrint} onOpenRelease={onOpenRelease} onOpenAddOn={onOpenAddOn} onOpenCounterPrice={onOpenCounterPrice} onOpenRefund={onOpenRefund}
          onOpenEdit={onOpenEdit} canEdit={editableIds.has(reg.id)}
          onOpenDelete={deletableIds.has(reg.id) ? onOpenDelete : undefined}
          onOpenNotify={pickupMode ? onOpenNotify : undefined} onOpenPriority={onOpenPriority} />
      )}
    />
  );
}

const mainTones = {
  gold: 'bg-gold text-on-gold border-line',
  red: 'bg-red-600 text-white border-red-700 hover:bg-red-700',
  green: 'bg-emerald-600 text-white border-emerald-500 hover:bg-emerald-500',
  amber: 'bg-amber-50 text-amber-900 border-amber-500 hover:bg-amber-100',
  redOutline: 'bg-canvas text-red-700 border-red-600 hover:bg-red-50',
};

/** The row's main action: what the cashier does next with this client. */
function MainButton({ tone, icon: Icon, onClick, title, children }: {
  tone: keyof typeof mainTones; icon: LucideIcon; onClick: () => void; title?: string; children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} title={title}
      className={`btn-tactile inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap border px-3.5 text-[11px] font-black uppercase tracking-wider cursor-pointer ${mainTones[tone]}`}>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" /> {children}
    </button>
  );
}

/** A smaller action under the main one: an icon with its name. */
function ToolButton({ icon: Icon, label, title, onClick, disabled, danger, muted }: {
  icon: LucideIcon; label: string; title: string; onClick: () => void; disabled?: boolean; danger?: boolean; muted?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title} aria-label={title}
      className={`btn-tactile inline-flex h-11 min-w-[50px] flex-col items-center justify-center gap-0.5 border bg-panel px-1.5 text-[9px] font-black uppercase tracking-wider cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
        danger ? 'border-red-600 text-red-700 enabled:hover:bg-red-50'
          : muted ? 'border-neutral-300 text-neutral-500 enabled:hover:border-gold'
            : 'border-line text-gold-soft enabled:hover:border-gold enabled:hover:bg-gold-wash'}`}>
      <Icon className="size-4" aria-hidden="true" />
      {label}
    </button>
  );
}
