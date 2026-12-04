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
 * "Done with photos" for a client (the Chooser and For Edits): closes their photography. When a
 * Photo Floor laptop that had them is offline (Wi-Fi down), it says so and offers to close anyway:
 * shots that arrive later are then kept on the server for the admin, never lost.
 */
export function useClosePhotography(onClosed: () => void) {
  const { toast } = useToast();
  const [closing, setClosing] = useState(false);
  const [ask, setAsk] = useState<{ id: string; name: string; message: string } | null>(null);

  const send = (id: string, force: boolean) =>
    pb.send(`${workflowApi}/photography-done/${id}`, { method: 'POST', body: force ? { done: true, force } : { done: true }, requestKey: null });

  const done = (name: string) => {
    toast.success(`${name} is done with photos and leaves the Photo Floor.`);
    onClosed();
  };

  /** Resolves true once the client is closed (false: refused, or waiting for the offline question). */
  const close = async (id: string, name: string) => {
    setClosing(true);
    try {
      await send(id, false);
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
