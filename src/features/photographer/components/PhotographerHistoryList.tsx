import React, { useState } from 'react';
import { CheckCircle2, RotateCcw } from 'lucide-react';
import type { Registration } from '../../../types';
import {
  formatClientName,
  formatJobOrderNo,
  formatQueueNumber,
} from '../../../utils/formatters';
import { clientDetail, clientGroup } from '../../../utils/clientInfo';
import { Paged } from '../../../components/common/ListPager';
import { ConfirmModal } from '../../../components/common/ConfirmModal';

// The client has chosen already, or the order is in production: a re-shoot is still allowed, after a
// question, so it isn't done by a stray tap.
const alreadyChosen = (reg: Registration) =>
  ['client_selected', 'ready_to_print'].includes(reg.photo_status ?? '')
  || !['', 'none', 'pending_framing'].includes(reg.framing_status ?? '');

interface PhotographerHistoryListProps {
  recentlyDone: Registration[];
  busy?: boolean;
  /** Admin: opens the paid retake popup, to charge for it. */
  onPaidRetake?: (reg: Registration) => void;
  /** Back on set for a re-shoot. */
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
  const [asking, setAsking] = useState<Registration>();
  return (
    <div className="animate-enter bg-panel border-2 border-line shadow-lux p-5 sm:p-6">
      <div className="flex items-center justify-between pb-3 border-b-2 border-line mb-4">
        <h3 className="text-xs sm:text-sm font-black text-ink uppercase tracking-[0.15em]">
          <span className="font-mono text-gold-soft mr-2">LOG //</span>
          Done Shooting
        </h3>
        <span className="font-mono text-[10px] text-neutral-500 uppercase">
          {recentlyDone.length} Records
        </span>
      </div>
      {recentlyDone.length === 0 ? (
        <p className="font-mono text-xs text-neutral-400 py-8 text-center uppercase">
          Nobody is marked done on this day.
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
                {onReshoot && (
                  <button type="button" disabled={busy} onClick={() => (alreadyChosen(reg) ? setAsking(reg) : onReshoot(reg))}
                    title="Shoot this client again"
                    className="btn-tactile inline-flex min-h-9 items-center gap-1 border border-line bg-canvas px-2.5 text-[11px] font-black text-ink hover:border-gold cursor-pointer disabled:opacity-50">
                    <RotateCcw className="w-3.5 h-3.5 text-gold" /> Re-shoot
                  </button>
                )}
                {alreadyChosen(reg) && admin && onPaidRetake && (
                  <button type="button" disabled={busy} onClick={() => onPaidRetake(reg)}
                    title="Charge a retake fee (admin)"
                    className="btn-tactile inline-flex min-h-9 items-center gap-1 border border-gold bg-obsidian px-2.5 font-mono text-[10px] font-black uppercase tracking-wider text-gold cursor-pointer disabled:opacity-50">
                    <RotateCcw className="w-3.5 h-3.5" /> Paid retake
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        )}</Paged>
      )}
      <ConfirmModal isOpen={!!asking} title="Shoot this client again?" confirmText="Re-shoot"
        message={asking && <><strong>{formatClientName(asking)}</strong> has already chosen photos or is in production.
          Their choice stays; they can add from the new shots. A ready order goes back to In production.</>}
        onClose={() => setAsking(undefined)} onConfirm={() => { if (asking) onReshoot?.(asking); }} />
    </div>
  );
};
