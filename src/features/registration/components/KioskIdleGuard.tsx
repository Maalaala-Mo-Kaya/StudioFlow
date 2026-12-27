import React, { useEffect, useEffectEvent, useState } from 'react';
import { ConfirmModal } from '../../../components/common/ConfirmModal';

/** No touch, tap or key for this long while a form is filled in: ask whether the client is still there. */
export const KIOSK_IDLE_MS = 5 * 60_000;
/** Then start over after this long without an answer. */
export const KIOSK_IDLE_COUNTDOWN_S = 60;

const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

/**
 * A shared kiosk must not show one client's name, number and choices to the next person: after
 * KIOSK_IDLE_MS without activity it asks "Still there?", and with no answer it starts the form over
 * (the saved draft is cleared with it). Only while `active` (the form has answers in it).
 */
export const KioskIdleGuard: React.FC<{ active: boolean; onReset: () => void; submitted?: boolean }> = ({ active, onReset, submitted }) => {
  const [asking, setAsking] = useState(false);
  const [left, setLeft] = useState(KIOSK_IDLE_COUNTDOWN_S);
  const reset = useEffectEvent(() => { setAsking(false); onReset(); });

  // Watch for activity; while the question is open only its buttons answer it.
  useEffect(() => {
    if (!active || asking) return;
    let timer = window.setTimeout(() => { setLeft(KIOSK_IDLE_COUNTDOWN_S); setAsking(true); }, KIOSK_IDLE_MS);
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { setLeft(KIOSK_IDLE_COUNTDOWN_S); setAsking(true); }, KIOSK_IDLE_MS);
    };
    ACTIVITY.forEach((type) => window.addEventListener(type, restart, { passive: true, capture: true }));
    return () => {
      window.clearTimeout(timer);
      ACTIVITY.forEach((type) => window.removeEventListener(type, restart, { capture: true }));
    };
  }, [active, asking]);

  // The countdown.
  useEffect(() => {
    if (!asking) return;
    const tick = window.setInterval(() => setLeft((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(tick);
  }, [asking]);
  useEffect(() => {
    if (asking && left === 0) reset();
  }, [asking, left]);

  return (
    <ConfirmModal
      isOpen={active && asking}
      title="Are you still there?"
      message={<>{submitted ? 'Your registration is saved. This screen' : 'This registration'} will be cleared in <strong>{left}</strong> second{left === 1 ? '' : 's'} so the next client starts fresh.</>}
      confirmText="Start over"
      cancelText="I'm still here"
      onConfirm={() => { setAsking(false); onReset(); }}
      onClose={() => setAsking(false)}
    />
  );
};
