import { useState } from 'react';
import { ClientResponseError } from 'pocketbase';
import { pb } from '../../db/pocketbase';
import { workflowApi, workflowError } from '../../hooks/useWorkflowData';
import { useToast } from '../../context/ToastContext';
import { ConfirmModal } from '../../components/common/ConfirmModal';

/** The server refused only because a laptop that may hold the client's shots is offline (studio_photography_done.js). */
function offlineLaptop(error: unknown) {
  if (!(error instanceof ClientResponseError) || error.status !== 409) return false;
  const data = error.response?.data as Record<string, { code?: string }> | undefined;
  return data?.laptopOffline?.code === 'laptop_offline';
}

/**
 * The camera just moved off the client and its laptop hasn't reported since (studio_photography_done.js
 * "just moved off"): it will within seconds, so this refusal is only a matter of waiting.
 */
function justMovedOff(error: unknown) {
  return error instanceof ClientResponseError && error.status === 409 && /just moved off this client/.test(error.message);
}

/** How long Mark done keeps asking while a laptop that just moved off reports in (it does within ~15 s). */
const SETTLE_MS = 30_000;

/**
 * "Done with photos" for a client (the Chooser and For Edits): closes their photography. When a
 * Photo Floor laptop that had them is offline (Wi-Fi down), it says so and offers to close anyway:
 * shots that arrive later are then kept on the server for the admin, never lost.
 */
export function useClosePhotography(onClosed: () => void) {
  const { toast } = useToast();
  const [closing, setClosing] = useState(false);
  const [ask, setAsk] = useState<{ id: string; name: string; message: string } | null>(null);

  /** `laptop`: this laptop's own report for its camera (Mark done), so the server needn't wait for its heartbeat. */
  const send = (id: string, force: boolean, laptop?: { station: string; held: number }) =>
    pb.send(`${workflowApi}/photography-done/${id}`, {
      method: 'POST', requestKey: null, body: { done: true, ...(force ? { force } : {}), ...(laptop ? { laptop } : {}) },
    });

  const done = (name: string) => {
    toast.success(`${name} is done with photos and leaves the Photo Floor.`);
    onClosed();
  };

  /**
   * Resolves true once the client is closed (false: refused, or waiting for the offline question).
   * `settle`: the camera has just moved off them (Mark done on the Photo Floor): while its laptop is
   * still reporting in, ask again every second instead of showing the refusal.
   */
  const close = async (id: string, name: string, settle = false, laptop?: { station: string; held: number }) => {
    setClosing(true);
    const started = Date.now();
    try {
      for (;;) {
        try {
          await send(id, false, laptop);
          break;
        } catch (error) {
          if (!settle || !justMovedOff(error) || Date.now() - started > SETTLE_MS) throw error;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      done(name);
      return true;
    } catch (error) {
      if (offlineLaptop(error)) setAsk({ id, name, message: workflowError(error) });
      else toast.error(workflowError(error));
      return false;
    } finally {
      setClosing(false);
    }
  };

  const dialog = (
    <ConfirmModal
      isOpen={!!ask}
      title={ask ? `${ask.name}: a Photo Floor laptop is offline` : ''}
      message={ask?.message ?? ''}
      confirmText="Close anyway"
      cancelText="Wait for the laptop"
      onConfirm={async () => {
        if (!ask) return;
        try {
          await send(ask.id, true);
          done(ask.name);
        } catch (error) {
          toast.error(workflowError(error));
        }
      }}
      onClose={() => setAsk(null)}
    />
  );

  return { close, closing, dialog };
}
