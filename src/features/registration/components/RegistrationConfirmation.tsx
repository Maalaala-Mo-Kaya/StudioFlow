import React from 'react';
import { Check } from 'lucide-react';
import type { Registration } from '../../../types';
import { formatCurrency } from '../../../utils/formatters';

interface RegistrationConfirmationProps {
  record: Registration;
  onReset: () => void;
}

export const RegistrationConfirmation: React.FC<RegistrationConfirmationProps> = ({
  record,
  onReset,
}) => {
  // What the client checks before going to the cashier (and what the cashier searches by: the name).
  const name = [record.family_name, [record.given_name, record.middle_name].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const downpayment = record.payment_type === 'downpayment' && Number(record.planned_downpayment) > 0;
  const rows: [string, string][] = [
    ['Name', name || '—'],
    ['Package', record.expand?.package?.name || '—'],
    ['Total job order', formatCurrency(record.total_amount, { exact: true })],
    ['To pay now', downpayment
      ? `Downpayment ${formatCurrency(record.planned_downpayment, { exact: true })}`
      : `Full payment ${formatCurrency(record.total_amount, { exact: true })}`],
  ];
  return (
    <div className="w-full max-w-[1200px] mx-auto px-4 sm:px-6 py-6 sm:py-10 animate-enter">
      <div className="no-print bg-obsidian text-white border-2 border-line p-6 sm:p-8 shadow-lux-gold mb-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-neutral-800">
          <div>
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.25em] text-gold block mb-1">
              Pending payment
            </span>
            <h2 className="text-2xl sm:text-3xl font-black text-white uppercase tracking-tight">
              Registration Complete
            </h2>
          </div>
          <div className="w-11 h-11 bg-gold text-on-gold flex items-center justify-center shrink-0">
            <Check className="w-6 h-6 stroke-[3]" />
          </div>
        </div>

        <p className="text-xs sm:text-sm text-neutral-300 mt-4 leading-relaxed">
          Proceed to the <strong className="text-gold uppercase">Cashier Counter</strong> and
          tell them your name, or show this screen, to pay. The cashier issues your official Job Order after payment.
        </p>

        {record.already_saved && (
          <p role="alert" className="mt-4 border-2 border-gold bg-obsidian-2 p-3 text-sm font-bold text-gold">
            Your first Submit had already reached the studio, so this is what was saved. If you changed
            anything after that, tell the cashier.
          </p>
        )}

        <dl className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-px border border-neutral-800 bg-neutral-800">
          {rows.map(([label, value]) => (
            <div key={label} className="bg-obsidian p-3">
              <dt className="font-mono text-[10px] font-bold uppercase tracking-widest text-neutral-400">{label}</dt>
              <dd className="mt-0.5 text-sm font-black text-white break-words">{value}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-4 border border-gold bg-obsidian-2 p-4">
          <span className="block font-mono text-[10px] font-bold uppercase tracking-widest text-gold">
            Registration reference
          </span>
          <span className="mt-1 block break-all font-mono text-xl font-black text-white">{record.id}</span>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 mt-7">
          <button
            type="button"
            onClick={onReset}
            className="btn-tactile flex-1 min-h-[48px] px-6 py-3 bg-gold text-on-gold font-black text-xs uppercase tracking-widest cursor-pointer"
          >
            Register Next Client
          </button>
        </div>
      </div>
    </div>
  );
};
