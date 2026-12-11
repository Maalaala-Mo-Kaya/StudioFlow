import { ClipboardCheck } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { DAY_CLOSE_METHODS, METHOD_LABELS, STATUS_LABEL, changedAfterCount, differenceLabel, peso, statusClass, totalOf, type DayCloseRow } from '../dayClose';

// One cashier's day in detail, for the admin (Analytics → Cashier Day Close) and the owner's website.
// No StudioFlow server code here: the owner's website shows it from the figures in Firebase.

const shortTime = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });
const timeOf = (value: string) => {
  const date = new Date(value.replace(' ', 'T'));
  return Number.isFinite(date.getTime()) ? shortTime.format(date) : '';
};

export function DayCloseDetails({ row, onClose }: { row: DayCloseRow; onClose: () => void }) {
  const close = row.close;
  return (
    <Modal title={`${row.cashierName || 'Not recorded'} · ${row.day}`} icon={ClipboardCheck} size="lg" onClose={onClose}
      subtitle={<span className={`inline-block border px-1.5 py-0.5 text-[10px] font-black uppercase ${statusClass(row.status)}`}>{STATUS_LABEL[row.status]}</span>}>
      <div className="space-y-4">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b-2 border-line text-left text-[10px] uppercase tracking-wider text-neutral-600">
              <th className="py-1.5">Method</th><th className="py-1.5 text-right">Collected</th><th className="py-1.5 text-right">Refunded</th>
              <th className="py-1.5 text-right">System</th><th className="py-1.5 text-right">Counted</th><th className="py-1.5 text-right">Difference</th>
            </tr>
          </thead>
          <tbody>
            {DAY_CLOSE_METHODS.map((method) => {
              const system = row.expected[method] + (method === 'cash' ? close?.float ?? 0 : 0);
              return (
                <tr key={method} className="border-b border-line">
                  <td className="py-1.5 font-black uppercase">{METHOD_LABELS[method]}{method === 'cash' && close?.float ? <span className="block text-[10px] font-normal normal-case text-neutral-500">+ {peso(close.float)} change fund</span> : null}
                    {method === 'cash' && row.spent ? <span className="block text-[10px] font-normal normal-case text-neutral-500">− {peso(row.spent)} expenses</span> : null}
                    {method === 'cash' && row.taken ? <span className="block text-[10px] font-normal normal-case text-neutral-500">− {peso(row.taken)} cash taken</span> : null}</td>
                  <td className="py-1.5 text-right">{peso(row.collected[method])}</td>
                  <td className="py-1.5 text-right">{row.refunded[method] ? `−${peso(row.refunded[method])}` : '—'}</td>
                  <td className="py-1.5 text-right">{peso(system)}</td>
                  <td className="py-1.5 text-right">{close ? peso(close.counted[method]) : '—'}</td>
                  <td className={`py-1.5 text-right font-bold ${row.difference && row.difference[method] !== 0 ? 'text-red-700' : 'text-emerald-700'}`}>{row.difference ? differenceLabel(row.difference[method]) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="m-0 font-sans text-[11px] text-neutral-600">
          {row.payments} payment{row.payments === 1 ? '' : 's'}{row.voids ? `, ${row.voids} voided (${peso(totalOf(row.voided))}, not counted)` : ''}
          {row.refunds ? `, ${row.refunds} refund${row.refunds === 1 ? '' : 's'}` : ''}.
          {row.receipts.length > 0 && ` Receipts: ${row.receipts.join(', ')}.`}
          {row.expenses ? ` Expenses paid from the drawer: ${row.expenses} (${(row.expenseNos ?? []).join(', ')}), ${peso(row.spent ?? 0)}, already taken off the cash.` : ''}
          {row.takes ? ` Cash taken from the drawer: ${row.takes} (${(row.takeNos ?? []).join(', ')}), ${peso(row.taken ?? 0)}, already taken off the cash.` : ''}
        </p>
        {row.afterClose && changedAfterCount(row.afterClose) && (
          <p role="alert" className="m-0 border border-amber-300 bg-amber-50 p-2.5 font-sans text-xs text-amber-900">
            After the count: {row.afterClose.payments} payment{row.afterClose.payments === 1 ? '' : 's'}{row.afterClose.receipts.length ? ` (${row.afterClose.receipts.join(', ')})` : ''}
            {row.afterClose.voids ? `, ${row.afterClose.voids} voided` : ''}{row.afterClose.unvoids ? `, ${row.afterClose.unvoids} unvoided` : ''}{row.afterClose.refundVoids ? `, ${row.afterClose.refundVoids} refund voided` : ''}{row.afterClose.refunds ? `, ${row.afterClose.refunds} refund${row.afterClose.refunds === 1 ? '' : 's'}` : ''}
            {row.afterClose.expenses ? `, ${row.afterClose.expenses} expense${row.afterClose.expenses === 1 ? '' : 's'}` : ''}
            {row.afterClose.takes ? `, ${row.afterClose.takes} cash taken` : ''}: {peso(row.afterClose.amount)}. The cashier should count again.
          </p>
        )}
        {!close && <p className="m-0 font-sans text-xs text-amber-800">The cashier has not counted this day yet (Cashier → Close my day).</p>}
        {row.history.length > 0 && (
          <div>
            <p className="m-0 mb-1 text-[11px] font-black uppercase">Counts ({row.history.length})</p>
            <ul className="m-0 list-none space-y-1 p-0 text-[11px]">
              {[...row.history].reverse().map((item) => (
                <li key={item.id} className="border border-line px-2 py-1.5">
                  <span className="font-bold">{item.closeNo}</span> · {timeOf(item.closedAt)}{item.recount ? ` · recount ${item.recount}` : ''}
                  {' '}· counted {peso(totalOf(item.counted))} · system then {peso(totalOf(item.expected))} · <b className={totalOf(item.difference) ? 'text-red-700' : 'text-emerald-700'}>{differenceLabel(totalOf(item.difference))}</b>
                  {item.note && <span className="block font-sans text-neutral-600">“{item.note}”</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}
