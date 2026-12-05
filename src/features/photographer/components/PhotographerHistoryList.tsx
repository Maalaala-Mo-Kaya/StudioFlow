import React from 'react';
import { CheckCircle2, RotateCcw } from 'lucide-react';
import type { Registration } from '../../../types';
import {
  formatClientName,
  formatJobOrderNo,
  formatQueueNumber,
} from '../../../utils/formatters';
import { clientDetail, clientGroup } from '../../../utils/clientInfo';
import { Paged } from '../../../components/common/ListPager';

// The Chooser has picked this client's photos (or production started): a retake is a paid retake
// through the admin. The server checks the rest.
const chooserStarted = (reg: Registration) =>
  !['', 'pending_shoot', 'shot_raw'].includes(reg.photo_status ?? '')
  || !['', 'none', 'pending_framing'].includes(reg.framing_status ?? '');

const chooserNote = (
  <span title="A retake after the client has chosen is a paid retake. Ask the admin."
    className="mt-1 inline-flex items-center gap-1 border border-neutral-500/40 px-2.5 py-1 font-mono text-[10px] font-black uppercase tracking-wider text-neutral-500">
    Chosen · retake via admin
  </span>
);

interface PhotographerHistoryListProps {
  recentlyDone: Registration[];
  busy?: boolean;
  /** Admin: opens the paid retake popup for a client who has already chosen. */
  onPaidRetake?: (reg: Registration) => void;
  /** Back to the queue for a re-shoot (before the client starts choosing). */
  onReshoot?: (reg: Registration) => void;
  admin?: boolean;
}

export const PhotographerHistoryList: React.FC<PhotographerHistoryListProps> = ({
  recentlyDone,
  onPaidRetake,
  onReshoot,
  busy = false,
  admin = false,
}) => {
  return (
    <div className="animate-enter bg-panel border-2 border-line shadow-lux p-5 sm:p-6">
      <div className="flex items-center justify-between pb-3 border-b-2 border-line mb-4">
        <h3 className="text-xs sm:text-sm font-black text-ink uppercase tracking-[0.15em]">
          <span className="font-mono text-gold-soft mr-2">LOG //</span>
          Completed Pictorial Sessions Today
        </h3>
        <span className="font-mono text-[10px] text-neutral-500 uppercase">
          {recentlyDone.length} Records
        </span>
      </div>
      {recentlyDone.length === 0 ? (
        <p className="font-mono text-xs text-neutral-400 py-8 text-center uppercase">
          No completed sessions recorded yet today.
        </p>
      ) : (
        <Paged items={recentlyDone} noun="sessions">{(page) => (
        <div className="divide-y divide-neutral-200 text-xs">
          {page.map((reg) => (
            <div
              key={reg.id}
              className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
            >
              <div className="flex items-center gap-3">
                <span className="font-mono font-black text-gold bg-obsidian px-2.5 py-1">
                  {formatQueueNumber(reg.queue_number)}
                </span>
                <div>
                  <span className="font-black text-ink uppercase text-sm">
                    {formatClientName(reg)}
                  </span>
                  <span className="text-red-600 ml-2 font-mono font-bold">
                    {formatJobOrderNo(reg.job_order_no)}
                  </span>
                  <div className="text-[11px] text-neutral-500 font-medium">
                    {clientGroup(reg, true)} •{' '}
                    {clientDetail(reg)}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-3 pl-11 sm:pl-0">
                <span className="inline-flex items-center gap-1 font-mono text-[10px] font-black uppercase tracking-wider text-ink bg-gold-wash px-2.5 py-1 border border-gold">
                  <CheckCircle2 className="w-3.5 h-3.5 text-gold-soft" /> Done Shooting
                </span>
                {!chooserStarted(reg) && onReshoot && (
                  <button type="button" disabled={busy} onClick={() => onReshoot(reg)}
                    title="Put the client back in the queue to shoot them again (free, before they start choosing)"
                    className="btn-tactile inline-flex min-h-9 items-center gap-1 border border-line bg-canvas px-2.5 text-[11px] font-black text-ink hover:border-gold cursor-pointer disabled:opacity-50">
                    <RotateCcw className="w-3.5 h-3.5 text-gold" /> Re-shoot
                  </button>
                )}
                {chooserStarted(reg) && (admin && onPaidRetake
                  ? <button type="button" disabled={busy} onClick={() => onPaidRetake(reg)}
                    title="The client chose already: start a paid retake (admin)"
                    className="btn-tactile mt-1 inline-flex min-h-9 items-center gap-1 border border-gold bg-obsidian px-2.5 font-mono text-[10px] font-black uppercase tracking-wider text-gold cursor-pointer disabled:opacity-50">
                    <RotateCcw className="w-3.5 h-3.5" /> Paid retake
                  </button>
                  : chooserNote)}
              </div>
            </div>
          ))}
        </div>
        )}</Paged>
      )}
    </div>
  );
};
