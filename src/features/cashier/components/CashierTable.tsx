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
import { DataTable } from '../../../components/common/DataTable';
import type { DataTableColumn } from '../../../components/common/DataTable';
import { CashierMobileCard } from './CashierMobileCard';
import { RowMenu, type RowMenuItem } from '../../../components/common/RowMenu';
import { quickButtonChoices, type QuickButtonId } from '../cashierFilters';
import { clientDetail, clientGroup, clientSummary } from '../../../utils/clientInfo';

/** Cashiers see and collect exact amounts (never ₱12.4K). */
const peso = (amount: number | undefined) => formatCurrency(amount, { exact: true });

type NextAction = { tone: keyof typeof mainTones; icon: LucideIcon; label: string; run: () => void; title?: string };

interface CashierTableProps {
  /** Actions with their own button in each row; the rest are under "⋯". */
  quickButtons: readonly QuickButtonId[];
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
  pickupMode = false, onOpenNotify, onOpenPriority, priorityOrder = false, visibleColumns, quickButtons,
}: CashierTableProps) {
  const columns: DataTableColumn<Registration>[] = [
    {
      id: 'job', width: 84, header: 'JO №', sortable: true, accessor: (reg) => reg.job_order_no,
      headerClassName: 'whitespace-nowrap',
      cell: (reg) => (
        <span className="whitespace-nowrap font-mono font-black text-red-600 text-sm">
          {reg.job_order_no?.trim() || '—'}
        </span>
      ),
    },
    {
      // The stub number the client holds (the stations call clients in this order); ✎ corrects it.
      id: 'priority', width: 104, header: 'PRIORITY', sortable: true, accessor: priorityKey,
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
      id: 'name', minWidth: 144, header: 'Client Name', sortable: true,
      accessor: (reg) => `${reg.family_name} ${reg.given_name}`,
      cell: (reg) => <>{formatClientName(reg)}
        {!reg.job_order_no && <span className="mt-0.5 block break-all font-mono text-[10px] normal-case text-neutral-500">Ref {reg.id}</span>}
      </>,
      cellClassName: 'font-black uppercase text-sm',
    },
    {
      id: 'school', minWidth: 132, header: 'School / Session', sortable: true, accessor: (reg) => clientSummary(reg, true),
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
      id: 'package', width: 100, header: 'Package', sortable: true, accessor: (reg) => reg.expand?.package?.code,
      cell: (reg) => (
        <span className="font-mono font-black text-xs bg-gold-wash border border-line text-ink px-2 py-0.5">
          {reg.expand?.package?.code || 'PKG'}
        </span>
      ),
    },
    {
      id: 'balance', width: 124, header: 'Payment', sortable: true, accessor: (reg) => reg.balance,
      cellClassName: 'font-mono',
      cell: (reg) => (
        <>
          <div className="font-black text-sm" title="Job order total">
            {peso(reg.total_amount)}
          </div>
          <div className="text-emerald-700 font-black text-[11px]">
            Paid {peso(reg.paid_amount)}
          </div>
          {reg.balance > 0 ? (
            <div className="text-red-600 font-black text-[11px]">
              Bal {peso(reg.balance)}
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
              Refunded {peso(reg.refunded_amount ?? 0)}
            </div>
          )}
        </>
      ),
    },
    {
      id: 'status', width: 108, header: 'Status', sortable: true, accessor: (reg) => reg.status,
      cell: (reg) => (
        <RegistrationStatusBadge status={reg.status} />
      ),
    },
    {
      id: 'pickup', minWidth: 140, header: 'Pickup Notice', sortable: true, visible: pickupMode,
      accessor: (reg) => reg.ready_at ?? '',
      cell: (reg) => <PickupNoticeInfo reg={reg} />,
    },
    {
      // One line: what the cashier does next, the chosen quick buttons, and the rest under "⋯".
      id: 'actions', width: pickupMode ? 410 : 356, header: 'Actions', align: 'right',
      cell: (reg) => {
        const name = formatClientName(reg);
        const unpriced = unpricedItems(reg).length > 0;
        const refundable = refundableOf(reg);
        const open = !['released', 'cancelled'].includes(reg.status);
        const canRelease = reg.status !== 'pending_payment' && open;
        const releaseReady = canRelease && reg.balance <= 0 && isReadyForRelease(reg);

        // Money and release actions, most urgent first: the first is the main button.
        const next: NextAction[] = [];
        if (unpriced && onOpenCounterPrice) {
          // With money due, the price is typed on the payment screen itself, then the payment follows.
          const payable = reg.status === 'pending_payment' || (reg.balance > 0 && reg.status !== 'cancelled');
          next.push({ tone: 'amber', icon: Tag, label: 'Set price', run: () => (payable ? onOpenPayment : onOpenCounterPrice)(reg), title: 'Type the price of the item priced at the counter (big frame)' });
        } else if (reg.status === 'pending_payment') {
          next.push({ tone: 'gold', icon: CreditCard, label: 'Pay now', run: () => onOpenPayment(reg) });
        } else if (reg.balance > 0 && reg.status !== 'cancelled') {
          next.push({ tone: 'red', icon: Banknote, label: `Settle ${peso(reg.balance)}`, run: () => onOpenPayment(reg) });
        }
        if (onOpenRefund && refundable > 0) {
          next.push({ tone: 'redOutline', icon: Undo2, label: `Refund ${peso(refundable)}`, run: () => onOpenRefund(reg), title: 'Give back what the client paid above the total (or what a cancelled order holds)' });
        }
        if (releaseReady) {
          next.push({ tone: 'green', icon: PackageCheck, label: 'Release', run: () => onOpenRelease(reg), title: 'Release the package to the client' });
        }
        const [main, ...others] = next;

        const tools: Partial<Record<QuickButtonId, RowMenuItem>> = {};
        if (reg.job_order_no) tools.print = { label: 'Print', icon: Printer, onClick: () => onOpenPrint(reg) };
        if (onOpenEdit) {
          const editable = editableIds.has(reg.id);
          tools.edit = { label: 'Edit', icon: Pencil, disabled: !editable, note: editable ? undefined : 'Cancelled: restore it first', onClick: () => onOpenEdit(reg) };
        }
        if (onOpenAddOn && open) tools.addon = { label: 'Add-on', icon: Plus, onClick: () => onOpenAddOn(reg) };
        const quick = quickButtonChoices.filter(({ id }) => quickButtons.includes(id) && tools[id]).map(({ id }) => tools[id]!);

        const menu: RowMenuItem[] = [
          ...others.map((action) => ({ label: action.label, icon: action.icon, onClick: action.run })),
          ...quickButtonChoices.filter(({ id }) => !quickButtons.includes(id) && tools[id]).map(({ id }) => tools[id]!),
        ];
        if (onOpenCounterPrice && reg.status !== 'cancelled' && !unpriced && counterItems(reg).length > 0) {
          menu.push({ label: 'Frame price', icon: Tag, onClick: () => onOpenCounterPrice(reg) });
        }
        if (canRelease && !releaseReady) {
          menu.push({ label: 'Release', icon: PackageCheck, onClick: () => onOpenRelease(reg),
            note: reg.balance > 0 ? 'Blocked: there is a balance' : releaseBlocker(reg) ?? undefined });
        }
        if (onOpenDelete && deletableIds.has(reg.id)) {
          menu.push({ label: 'Delete', icon: Trash2, danger: true, note: 'This unpaid registration', onClick: () => onOpenDelete(reg) });
        }

        return (
          <div className="flex items-center justify-end gap-1.5">
            {pickupMode && onOpenNotify && (
              <ToolButton icon={MessageSquare} label="Notify" title="Text the client that the order is ready" onClick={() => onOpenNotify(reg)} />
            )}
            {main && <MainButton tone={main.tone} icon={main.icon} onClick={main.run} title={main.title}>{main.label}</MainButton>}
            {quick.map((tool) => (
              <ToolButton key={tool.label} icon={tool.icon} label={tool.label} disabled={tool.disabled}
                title={tool.note ?? `${tool.label}: ${name}`} onClick={tool.onClick} />
            ))}
            <RowMenu label={`More actions for ${name}`} items={menu} />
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
      visibleColumnIds={[...(visibleColumns ?? columns.map((column) => column.id)), 'actions']
        .filter((id) => !pickupMode || !['package', 'priority'].includes(id))}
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
      compactBelow="xl"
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
      className={`btn-tactile inline-flex h-11 items-center gap-1.5 whitespace-nowrap border px-3.5 text-[11px] font-black uppercase tracking-wider cursor-pointer ${mainTones[tone]}`}>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" /> {children}
    </button>
  );
}

/** A smaller action beside the main one: an icon with its name. */
function ToolButton({ icon: Icon, label, title, onClick, disabled }: {
  icon: LucideIcon; label: string; title: string; onClick: () => void; disabled?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title} aria-label={title}
      className="btn-tactile inline-flex h-11 min-w-[50px] flex-col items-center justify-center gap-0.5 border border-line bg-panel px-1.5 text-[9px] font-black uppercase tracking-wider text-gold-soft cursor-pointer enabled:hover:border-gold enabled:hover:bg-gold-wash disabled:cursor-not-allowed disabled:opacity-40">
      <Icon className="size-4" aria-hidden="true" />
      {label}
    </button>
  );
}
