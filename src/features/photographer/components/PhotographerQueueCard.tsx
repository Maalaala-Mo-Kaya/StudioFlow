import React, { useState } from 'react';
import { Check, Folder, Aperture, Gift, ListChecks, MousePointer2, Maximize2, Camera } from 'lucide-react';
import type { Registration } from '../../../types';
import { Modal } from '../../../components/common/Modal';
import { chosenOptionLines } from '../../../utils/packageOptions';
import {
  formatClientName,
  formatJobOrderNo,
  formatQueueNumber,
  orderInclusions,
  orderFreebies,
} from '../../../utils/formatters';
import { CopyPathButton } from '../../../components/common/CopyPathButton';
import { clientGroup } from '../../../utils/clientInfo';
import { CourseBadge } from './CourseBadge';

/** What the client bought: the package's inclusions, the options they picked and the freebies. */
export const BoughtDetails: React.FC<{ registration: Registration; dark?: boolean }> = ({ registration: reg, dark = false }) => {
  const inclusions = orderInclusions(reg);
  const freebies = orderFreebies(reg);
  const optionLines = chosenOptionLines(reg.package_options);
  const rule = dark ? 'border-neutral-800' : 'border-neutral-200';
  if (!inclusions.length && !optionLines.length && !freebies.length) {
    return <p className={`m-0 mt-2 text-[11px] ${dark ? 'text-neutral-400' : 'text-neutral-600'}`}>No package details.</p>;
  }
  return (
    <>
      {inclusions.length > 0 && (
        <ul className={`text-[11px] space-y-1 mt-2 border-t pt-2 ${rule} ${dark ? 'text-neutral-300' : 'text-neutral-600'}`}>
          {inclusions.map((inc, i) => (
            <li key={i} className="flex items-start gap-1.5">
              <span className="text-gold font-mono font-bold">+</span> {inc}
            </li>
          ))}
        </ul>
      )}
      {optionLines.length > 0 && (
        <ul className={`text-[11px] space-y-1 mt-2 border-t pt-2 font-bold ${rule} ${dark ? 'text-white' : 'text-ink'}`}>
          {optionLines.map((line) => (
            <li key={line} className="flex items-start gap-1.5">
              <ListChecks className="w-3 h-3 mt-0.5 shrink-0 text-gold" /> {line}
            </li>
          ))}
        </ul>
      )}
      {freebies.length > 0 && (
        <ul className={`text-[11px] space-y-1 mt-2 border-t pt-2 ${rule} ${dark ? 'text-gold' : 'text-gold-soft'}`}>
          {freebies.map((item, i) => (
            <li key={i} className="flex items-start gap-1.5 font-semibold">
              <Gift className="w-3 h-3 mt-0.5 shrink-0" /> {item}
            </li>
          ))}
        </ul>
      )}
    </>
  );
};

interface PhotographerQueueCardProps {
  registration: Registration;
  selected?: boolean;
  nextUp?: boolean;
  busy: boolean;
  onSelect?: (reg: Registration) => void;
  sessionActions?: React.ReactNode;
  /** Name of the camera currently sending photos to this client. */
  cameraName?: string;
  /** Queue view: name, job order, Copy Path and actions only; Full View opens the details. */
  compact?: boolean;
  /** This device's camera already shot the client (Shot here tab): Select shoots them again. */
  shotHere?: boolean;
  /** Another camera is on this client now ("Ana · Camera 1"): they can't be selected here. */
  lockedBy?: string;
}

/** Cameras that already shot this client (solo, group...), in the order they did. */
export const FloorVisits: React.FC<{ registration: Registration; dark?: boolean }> = ({ registration, dark = false }) => {
  const visits = registration.floor_visits ?? [];
  if (!visits.length) return null;
  return (
    <ul aria-label="Already shot at" className="m-0 flex flex-wrap gap-1.5 p-0 list-none">
      {visits.map((visit) => (
        <li key={visit.camera + visit.photographer}
          className={`inline-flex items-center gap-1 border px-1.5 py-0.5 font-mono text-[10px] font-bold ${dark
            ? 'border-emerald-700 text-emerald-400' : 'border-emerald-400 bg-emerald-50 text-emerald-800'}`}>
          <Check className="size-3 shrink-0" aria-hidden="true" />
          {visit.cameraName}{visit.photographerName && ` · ${visit.photographerName}`} · {visit.kept === 0 ? 'all shots deleted' : `${visit.kept ?? visit.shots} shot${(visit.kept ?? visit.shots) === 1 ? '' : 's'}`}
        </li>
      ))}
    </ul>
  );
};

export const PhotographerQueueCard: React.FC<PhotographerQueueCardProps> = ({
  registration: reg,
  selected = false,
  nextUp = false,
  busy,
  onSelect,
  sessionActions,
  cameraName = '',
  compact = false,
  shotHere = false,
  lockedBy = '',
}) => {
  const [fullView, setFullView] = useState(false);

  const actions = sessionActions ?? (onSelect && (
    <div className="border-t border-neutral-500/20 pt-3">
      {lockedBy && (
        <p role="status" className="m-0 mb-2 flex items-center gap-1.5 border border-amber-500 bg-amber-50 px-2 py-1.5 text-[11px] font-bold text-amber-900">
          <Camera className="size-3.5 shrink-0" aria-hidden="true" /> Being shot · {lockedBy}
        </p>
      )}
      <button
        type="button"
        disabled={busy || !!lockedBy}
        title={lockedBy ? 'Another camera is on this client. Wait until they are done.' : undefined}
        onClick={() => { setFullView(false); onSelect(reg); }}
        className="btn-tactile flex min-h-[46px] w-full cursor-pointer items-center justify-center gap-1.5 border border-line bg-obsidian px-1 py-2.5 text-xs font-black uppercase tracking-wider text-white hover:border-gold disabled:cursor-default disabled:opacity-50"
      >
        <MousePointer2 className="size-4 shrink-0 text-gold" aria-hidden="true" />
        <span>{shotHere ? 'Select · shoot again' : 'Select'}</span>
      </button>
    </div>
  ));

  if (compact) {
    // The whole card selects the client: one real button stretched over it (after:inset-0), so it
    // stays a single, keyboard-reachable control; only Details sits above it (z-10).
    const blocked = busy || !!lockedBy || !onSelect;
    return (
      <article className={`card-interactive relative min-w-0 border-2 p-3 flex flex-col gap-2 bg-panel text-ink ${
        nextUp ? 'border-gold shadow-lux-gold' : 'border-line shadow-lux'} ${lockedBy ? 'opacity-60' : 'has-[button[data-select]:enabled]:hover:border-gold'}`}>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-sm font-black px-2 py-0.5 bg-obsidian text-gold">{formatQueueNumber(reg.queue_number)}</span>
          {nextUp && (
            <span className="border border-gold bg-gold-wash px-1.5 py-0.5 text-[10px] font-black text-gold-soft">Next up</span>
          )}
          {shotHere && (
            <span className="inline-flex items-center gap-1 border border-emerald-500 px-1.5 py-0.5 text-[10px] font-black text-emerald-700">
              <Check className="size-3" aria-hidden="true" /> Shot here
            </span>
          )}
          <button type="button" onClick={() => setFullView(true)} aria-label={`Details of ${formatClientName(reg)}`} title="Details"
            className="btn-tactile relative z-10 ml-auto inline-flex size-8 shrink-0 items-center justify-center border border-line bg-canvas text-gold hover:border-gold cursor-pointer">
            <Maximize2 className="size-3.5" aria-hidden="true" />
          </button>
        </div>
        <div className="min-w-0">
          <h3 className="m-0 text-[15px] font-black uppercase leading-tight text-ink wrap-anywhere">{formatClientName(reg)}</h3>
          <p className="m-0 font-mono text-xs font-black text-red-500">{formatJobOrderNo(reg.job_order_no)}</p>
        </div>
        <CourseBadge registration={reg} compact />
        {lockedBy && (
          <p role="status" className="m-0 flex items-center gap-1.5 border border-amber-500 bg-amber-50 px-2 py-1 text-[11px] font-bold text-amber-900">
            <Camera className="size-3.5 shrink-0" aria-hidden="true" /> Being shot · {lockedBy}
          </p>
        )}
        {onSelect && (
          <button type="button" data-select disabled={blocked}
            title={lockedBy ? 'Another camera is on this client. Wait until they are done.' : undefined}
            onClick={() => onSelect(reg)}
            className="mt-auto flex min-h-10 w-full cursor-pointer items-center justify-center gap-1.5 border border-line bg-obsidian text-xs font-black uppercase tracking-wider text-white after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold disabled:cursor-default disabled:opacity-50">
            <MousePointer2 className="size-4 shrink-0 text-gold" aria-hidden="true" />
            {lockedBy ? 'On another camera' : shotHere ? 'Shoot again' : 'Select'}
          </button>
        )}
        {fullView && (
          <Modal title={formatClientName(reg)} icon={Camera} size="md" onClose={() => setFullView(false)}
            subtitle={<>{formatJobOrderNo(reg.job_order_no)} · {formatQueueNumber(reg.queue_number)}</>}>
            <PhotographerQueueCard registration={reg} nextUp={nextUp} busy={busy} onSelect={onSelect && ((item) => { setFullView(false); onSelect(item); })}
              sessionActions={sessionActions} cameraName={cameraName} shotHere={shotHere} lockedBy={lockedBy} />
          </Modal>
        )}
      </article>
    );
  }

  return (
    <article
      className={`card-interactive min-w-0 border-2 p-4 sm:p-5 flex flex-col justify-between relative ${
        selected
          ? 'bg-obsidian text-white border-gold shadow-lux-gold'
          : nextUp
          ? 'bg-panel text-ink border-line shadow-lux-gold'
          : 'bg-panel text-ink border-line shadow-lux'
      }`}
    >
      {/* Top Row: Queue Badge & Job Order */}
      <div className="flex justify-between items-center mb-4 pb-3 border-b border-neutral-500/20">
        <div className="flex items-center gap-2">
          <span
            className={`font-mono text-lg font-black px-3 py-1 ${
              selected ? 'bg-gold text-on-gold' : 'bg-obsidian text-gold'
            }`}
          >
            {formatQueueNumber(reg.queue_number)}
          </span>
          {selected ? (
            <span className="bg-gold/20 text-gold font-mono text-[10px] font-black uppercase tracking-widest px-2 py-0.5 border border-gold animate-pulse">
              ON SET
            </span>
          ) : nextUp ? (
            <span className="bg-gold-wash text-gold-soft font-mono text-[10px] font-black uppercase tracking-widest px-2 py-0.5 border border-gold">
              NEXT UP
            </span>
          ) : null}
        </div>

        <span className="font-mono font-black text-red-500 text-sm">
          {formatJobOrderNo(reg.job_order_no)}
        </span>
      </div>

      {/* Client Details */}
      <div className="mb-5">
        <h3
          className={`text-xl font-black uppercase tracking-tight leading-snug ${
            selected ? 'text-white' : 'text-ink'
          }`}
        >
          {formatClientName(reg)}
        </h3>
        <div
          className={`text-xs font-bold mt-1 uppercase ${
            selected ? 'text-gold' : 'text-neutral-700'
          }`}
        >
          {clientGroup(reg, true) || 'School Organization'}
        </div>
        <div className="mt-2">
          <CourseBadge registration={reg} dark={selected} compact={compact} />
        </div>
        {reg.section && (
          <div className={`font-mono text-[11px] mt-1 ${selected ? 'text-neutral-400' : 'text-neutral-500'}`}>
            Section {reg.section}
          </div>
        )}

        {/* Package Spec Box */}
        <div
          className={`mt-4 p-3.5 border ${
            selected
              ? 'bg-obsidian-2 border-neutral-800 text-neutral-200'
              : 'bg-canvas border-neutral-300 text-ink'
          }`}
        >
          <div className="flex items-center justify-between font-mono text-xs font-black uppercase">
            <span className="text-gold-soft">{reg.expand?.package?.code || 'PKG-A'}</span>
            <span className="truncate ml-2">
              {reg.expand?.package?.name || 'Pictorial Package'}
            </span>
          </div>
          <BoughtDetails registration={reg} dark={selected} />

          {/* Safe Pictorial Directory Helper (T042 / AC021) */}
          <div className="mt-3 pt-2 border-t border-neutral-500/20 flex items-center justify-between text-[10px] font-mono">
            <span className="flex items-center gap-1 text-neutral-500">
              <Folder className="w-3 h-3 text-gold" /> Pictorial Folder:
            </span>
            <CopyPathButton registrationId={reg.id} />
          </div>
        </div>
      </div>

      {/* Camera auto-import link */}
      {cameraName && (
        <div role="status" className="mb-3 flex min-h-10 items-center gap-2 border-2 border-gold bg-gold px-3 py-2 font-mono text-[11px] font-black uppercase tracking-wider text-on-gold shadow-lux-gold">
          <Aperture className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 wrap-break-word">{cameraName} → sending photos here</span>
          <span aria-hidden="true" className="ml-auto size-2 shrink-0 rounded-full bg-emerald-700 motion-safe:animate-status-pulse" />
        </div>
      )}

      {/* Large Touch Action Buttons */}
      {actions}
    </article>
  );
};
