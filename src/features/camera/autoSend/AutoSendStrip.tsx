import React, { useEffect, useState } from 'react';
import { Archive, Check, Play, Send } from 'lucide-react';
import type { CameraStatus } from '../cameraApi';
import type { AutoSend } from './useAutoSend';

/** How long the "this tab was asleep" line stays after the tab woke up. */
const asleepShownMs = 5 * 60_000;
/** Shots waiting longer than this with nothing sent: say so (EOS still writing, file locked). */
const slowAfterMs = 30_000;

type Tone = 'ok' | 'amber' | 'red' | 'quiet';

/**
 * Notices the photographer has read (OK). Kept for this page, shared by the strips on the on-set
 * popup and the full-screen review; a new notice (another file, another error) has its own key.
 */
const dismissed = new Set<string>();

/** A camera's own file name (IMG_0001, _MG_0001, DSC00001, DSCF0001…); anything else was copied in. */
const cameraName = /^_?[A-Z]{2,4}_?\d{3,6}/i;

function span(ms: number) {
  const minutes = Math.max(1, Math.round(Math.abs(ms) / 60_000));
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
}

/**
 * One line on the on-set popup and on the full-screen review: is this laptop sending the shots,
 * how many wait, when the last one went, and, when it is not sending, why, with the button that
 * fixes it right there (the Camera Auto-Import panel is hidden behind the popup).
 */
export const AutoSendStrip: React.FC<{ autoSend: AutoSend; camera: CameraStatus | null; compact?: boolean }> = ({ autoSend, camera, compact = false }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!camera || autoSend.status === 'loading') return null;

  const { status, state, folderName, asleep, problem } = autoSend;
  const first = (camera.client?.name ?? '').split(' ')[0];
  const lines: { tone: Tone; text: React.ReactNode; action?: React.ReactNode }[] = [];
  /** A notice that needs nothing more than being read: shown until OK. */
  const notice = (key: string, tone: Tone, text: React.ReactNode) => {
    if (dismissed.has(key)) return;
    lines.push({ tone, text, action: <Action onClick={() => { dismissed.add(key); setNow(Date.now()); }} icon="ok">OK</Action> });
  };

  if (!camera.enabled) {
    lines.push({ tone: 'amber', text: `${camera.name} is turned off: its shots are not imported.` });
  } else if (status === 'insecure' || status === 'unsupported') {
    lines.push({ tone: 'amber', text: 'Auto-send can’t run in this browser, so shots stay on the laptop. See Camera Auto-Import (close this popup).' });
  } else if (status === 'off') {
    lines.push({
      tone: 'amber', text: 'Auto-send is off: new shots stay in the EOS folder on this laptop.',
      action: folderName ? <Action onClick={() => void autoSend.resume()} icon="play">Start from {folderName}</Action>
        : <Action onClick={() => void autoSend.choose()} icon="play">Choose EOS folder</Action>,
    });
  } else if (status === 'needs-permission') {
    lines.push({
      tone: 'red', text: <>Auto-send is paused: the browser wants a click before it may read <strong>{folderName}</strong> again.</>,
      action: <Action onClick={() => void autoSend.resume()} icon="play">Resume</Action>,
    });
  } else if (status === 'other-tab') {
    lines.push({ tone: 'amber', text: 'Auto-send is running in another tab of this browser. Shots are sent from there.' });
  } else if (!state) {
    lines.push({ tone: 'quiet', text: `Auto-send starting from ${folderName}…` });
  } else if (state.phase === 'offline' || state.phase === 'refused' || state.phase === 'paused') {
    lines.push({ tone: 'red', text: <>Not sending: {state.error || 'Auto-send stopped.'}{state.waiting ? ` · ${state.waiting} waiting on this laptop` : ''}</> });
  } else if (state.phase === 'no-client') {
    lines.push({ tone: 'amber', text: `No client linked to ${camera.name}: ${state.waiting} shot${state.waiting === 1 ? ' waits' : 's wait'} on this laptop.` });
  } else {
    const sinceSent = state.lastSentAt === null ? null : now - state.lastSentAt;
    const slow = state.waiting > 0 && (sinceSent === null || sinceSent > slowAfterMs);
    lines.push({
      tone: slow ? 'amber' : 'ok',
      text: <>
        Auto-send · {state.waiting} waiting · {state.sent} sent · last {sinceSent === null ? 'none yet' : `${ago(Math.round(sinceSent / 1000))}`}
        {slow && ' · still waiting: EOS may still be saving or have the file open'}
      </>,
    });
  }
  if (status === 'running' && autoSend.reviewOn && autoSend.review.length) {
    const count = autoSend.review.length;
    lines.push({
      tone: 'amber',
      text: `${count} new shot${count === 1 ? '' : 's'} to check on this laptop: ${count === 1 ? 'it is' : 'they are'} sent once you choose Keep or a type.`,
    });
  }
  if (status === 'running' && state?.rawKept) {
    lines.push({
      tone: 'quiet',
      text: `${state.rawKept} RAW file${state.rawKept === 1 ? ' stays' : 's stay'} on this laptop: "Also import RAW files" is off for ${camera.name}. `
        + 'They are sent if it is turned on.',
    });
  }
  // A shot whose file time can't be when it was saved. Nothing went wrong (it was filed by when it
  // appeared); the photographer reads it and presses OK. A copied picture says so plainly.
  if (status === 'running' && state?.clockOff) {
    const { name, offsetMs } = state.clockOff;
    notice(`clock:${name}:${Math.round(offsetMs / 60_000)}`, 'amber', cameraName.test(name)
      ? `${name} is dated ${span(offsetMs)} ${offsetMs > 0 ? 'ahead of' : 'behind'} this laptop: the camera's date and time look wrong. `
        + 'The shot went to the client linked when it arrived. Set the camera\'s date and time (camera menu → Date/Time) when you can.'
      : `${name} is not a new camera shot: it is a picture copied into the EOS folder (dated ${span(offsetMs)} before it appeared). `
        + 'It went to the client linked when it appeared. If it does not belong to them, delete it in the gallery.');
  }
  if (status === 'running' && state?.unsupported.length) {
    const count = state.unsupported.length;
    lines.push({
      tone: 'red',
      text: `${count === 20 ? '20+' : count} file${count === 1 ? '' : 's'} in the EOS folder can't be sent (${state.unsupported.slice(0, 2).join(', ')}${count > 2 ? '…' : ''}): `
        + 'StudioFlow takes JPEG and RAW only. Set the camera to JPEG (not HEIF), and keep videos out of this folder.',
      action: <Action onClick={autoSend.setAside} icon="aside">Move aside</Action>,
    });
  }
  if (status === 'running' && state && state.held > 0 && camera.client) {
    lines.push({
      tone: 'amber', text: `${state.held} shot${state.held === 1 ? ' was' : 's were'} taken while no client was linked and ${state.held === 1 ? 'waits' : 'wait'} on this laptop.`,
      action: <Action onClick={autoSend.sendHeld} icon="send">Send to {first}</Action>,
    });
  }
  if (status === 'running' && state?.retrying.length && state.phase !== 'paused') {
    const [shot] = state.retrying;
    lines.push({
      tone: 'amber',
      text: `${state.retrying.length === 1 ? shot.name : `${state.retrying.length} shots`} failed to send and ${state.retrying.length === 1 ? 'is' : 'are'} tried again (the others keep going): ${shot.reason}`,
    });
  }
  if (status === 'running' && state?.rejected.length) {
    const [first] = state.rejected;
    lines.push({
      tone: 'red',
      text: `${state.rejected.length === 1 ? first.name : `${state.rejected.length} files`} refused by the server (${first.reason}). `
        + 'Left on this laptop and tried again every few minutes; move ' + (state.rejected.length === 1 ? 'it' : 'them') + ' aside if ' + (state.rejected.length === 1 ? 'it is' : 'they are') + ' not a real shot.',
      action: <Action onClick={autoSend.setAside} icon="aside">Move aside</Action>,
    });
  }
  if (status === 'running' && autoSend.restarted && now - autoSend.restarted.at < asleepShownMs) {
    notice(`restarted:${autoSend.restarted.at}`, 'amber', `Auto-send ${autoSend.restarted.why} and was started again by itself. Nothing was lost.`);
  }
  if (problem) lines.push({ tone: 'red', text: <>Auto-send: {problem}</> });
  // The server's own import problem: the admin fixes it (Camera Import); the photographer can hide it.
  if (camera.enabled && camera.lastError) {
    notice(`server:${camera.id}:${camera.lastError}`, 'red', <>Server import: {camera.lastError} · Tell the admin (Admin → Camera Import).</>);
  }
  if (status === 'running' && asleep && now - asleep.at < asleepShownMs) {
    notice(`asleep:${asleep.at}`, 'amber',
      `The browser put this tab to sleep for ${duration(asleep.ms)}, so nothing was sent then (it is sending again). Turn off Sleeping tabs / Memory Saver for this site.`);
  }

  return (
    <div role="status" aria-live="polite" className={compact ? 'flex min-w-0 flex-col gap-1' : 'mt-3 flex flex-col gap-1.5'}>
      {lines.map((line, index) => (
        <div key={index} className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border px-2.5 ${compact ? 'py-1 text-[11px]' : 'py-1.5 text-xs'} ${toneClass[line.tone]}`}>
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dotClass[line.tone]}`} />
          <span className={`min-w-0 flex-1 ${compact ? 'truncate' : ''}`}>{line.text}</span>
          {line.action}
        </div>
      ))}
    </div>
  );
};

const toneClass: Record<Tone, string> = {
  ok: 'border-emerald-400 bg-emerald-50 font-mono text-emerald-900',
  amber: 'border-amber-300 bg-amber-50 text-amber-900',
  red: 'border-red-300 bg-red-50 font-bold text-red-800',
  quiet: 'border-line bg-canvas text-neutral-600',
};
const dotClass: Record<Tone, string> = {
  ok: 'bg-emerald-500 motion-safe:animate-status-pulse',
  amber: 'bg-amber-500',
  red: 'bg-red-500',
  quiet: 'bg-neutral-400',
};

const actionIcons = { play: Play, send: Send, ok: Check, aside: Archive };

function Action({ onClick, icon, children }: { onClick: () => void; icon: keyof typeof actionIcons; children: React.ReactNode }) {
  const Icon = actionIcons[icon];
  return (
    <button type="button" onClick={onClick}
      className="btn-tactile inline-flex min-h-8 shrink-0 items-center gap-1.5 bg-gold px-2.5 text-[10px] font-black uppercase tracking-wider text-on-gold cursor-pointer">
      <Icon className="size-3" aria-hidden="true" /> {children}
    </button>
  );
}

function ago(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined) return 'none yet';
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}
