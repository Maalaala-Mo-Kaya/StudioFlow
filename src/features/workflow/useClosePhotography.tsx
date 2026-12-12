import { useRef, useState } from 'react';
import { ClientResponseError } from 'pocketbase';
import { pb } from '../../db/pocketbase';
import { workflowApi, workflowError } from '../../hooks/useWorkflowData';
import { useToast } from '../../context/ToastContext';
import { ConfirmModal } from '../../components/common/ConfirmModal';
import { PickByHandModal } from './PickByHandModal';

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

/** The server refused because the folder holds no photo and no reason was given (studio_photography_done.js). */
function needsReason(error: unknown) {
  return error instanceof ClientResponseError && error.status === 400 && /no photos in their folder/.test(error.message);
}

/** What went wrong in plain words and what to do about it, from the server's refusal. */
function adviceFor(error: unknown): { problem: string; fix: string[] } {
  const message = workflowError(error);
  const status = error instanceof ClientResponseError ? error.status : 0;
  if (/is closed/.test(message)) {
    return { problem: 'This job order is already released or cancelled, so its photography cannot be changed.',
      fix: ['Nothing to do here. If it was cancelled by mistake, restore it from the Cashier or Admin first.'] };
  }
  if (/Only paid clients on the Photo Floor/.test(message)) {
    return { problem: 'The client is not on the Photo Floor as a paid client (not paid yet, or already done).',
      fix: ['Check the order in the Cashier and record the payment if it is still unpaid.',
        'If the client is already in the Done tab of the Photo Floor, nothing more is needed.'] };
  }
  if (/still on this client/.test(message)) {
    return { problem: message.replace(/ Ask the photographer.*$/, ''),
      fix: ['On the Photo Floor, the photographer selects the next client or presses Mark done, so the camera lets go of this one.',
        'Then press Done with photos again.'] };
  }
  if (/not been heard from|may still hold/.test(message)) {
    return { problem: message,
      fix: ["Put the photographer's laptop back on the studio Wi-Fi and keep the Photo Floor page open so its shots are sent.",
        'Then try again. If the laptop cannot come back, close anyway: late shots are kept on the server for the admin (Camera Import → Late shots).'] };
  }
  if (/still on .*laptop|still sending/.test(message)) {
    return { problem: message,
      fix: ["On that laptop's Photo Floor page, check the new shots (Keep, a type, or Delete) and wait until the strip says all are sent.",
        'Then press Done with photos again.'] };
  }
  if (status === 403) {
    return { problem: 'This account is not allowed to close photography.', fix: ['Sign in as the chooser or the admin.'] };
  }
  if (status === 0) {
    return { problem: 'The server could not be reached.', fix: ['Check the Wi-Fi / LAN connection and that StudioFlow is running on the server PC, then try again.'] };
  }
  return { problem: message, fix: ['Reload the page and try again. If it keeps happening, tell the admin what this message says.'] };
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
  const [problem, setProblem] = useState<{ id: string; name: string; problem: string; fix: string[] } | null>(null);
  // Why a client with no photos is closed (picked by hand): kept for the retry and "close anyway" sends.
  // Asked when the client has no photo in the folder (photographed without the system): Mark done anyway, with a reason.
  const [handAsk, setHandAsk] = useState<{ id: string; name: string; settle: boolean; laptop?: { station: string; held: number } } | null>(null);
  const reasonFor = useRef<{ id: string; reason: string }>({ id: '', reason: '' });

  /** `laptop`: this laptop's own report for its camera (Mark done), so the server needn't wait for its heartbeat. */
  const send = (id: string, force: boolean, laptop?: { station: string; held: number }) =>
    pb.send<{ noPhotos?: boolean }>(`${workflowApi}/photography-done/${id}`, {
      method: 'POST', requestKey: null,
      body: { done: true, ...(force ? { force } : {}), ...(laptop ? { laptop } : {}), ...(reasonFor.current.id === id && reasonFor.current.reason ? { reason: reasonFor.current.reason } : {}) },
    });

  const done = (name: string, byHand = false) => {
    toast.success(byHand
      ? `${name} is done with photos and counted as already picked: no photos were in the folder, so they chose by hand.`
      : `${name} is done with photos and leaves the Photo Floor.`);
    onClosed();
  };

  /**
   * Resolves true once the client is closed (false: refused, or waiting for the offline question).
   * `settle`: the camera has just moved off them (Mark done on the Photo Floor): while its laptop is
   * still reporting in, ask again every second instead of showing the refusal.
   */
  const close = async (id: string, name: string, settle = false, laptop?: { station: string; held: number }, reason?: string) => {
    if (reason !== undefined) reasonFor.current = { id, reason: reason.trim() };
    setClosing(true);
    const started = Date.now();
    let result: { noPhotos?: boolean } = {};
    try {
      for (;;) {
        try {
          result = await send(id, false, laptop);
          break;
        } catch (error) {
          if (!settle || !justMovedOff(error) || Date.now() - started > SETTLE_MS) throw error;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      done(name, result.noPhotos);
      return true;
    } catch (error) {
      if (needsReason(error) && reason === undefined) setHandAsk({ id, name, settle, laptop });
      else if (offlineLaptop(error)) setAsk({ id, name, message: workflowError(error) });
      else setProblem({ id, name, ...adviceFor(error) });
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
          const result = await send(ask.id, true);
          done(ask.name, result.noPhotos);
        } catch (error) {
          toast.error(workflowError(error));
        }
      }}
      onClose={() => setAsk(null)}
    />
  );

  const problemDialog = (
    <ConfirmModal
      isOpen={!!problem}
      title={problem ? `${problem.name} can't be marked done yet` : ''}
      message={problem && (
        <div className="space-y-3 text-left">
          <p><span className="font-bold">What's wrong: </span>{problem.problem}</p>
          <div>
            <p className="font-bold">How to fix it:</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5">{problem.fix.map((step) => <li key={step}>{step}</li>)}</ol>
          </div>
        </div>
      )}
      confirmText="Try again"
      cancelText="Close"
      onConfirm={async () => {
        if (!problem) return;
        const { id, name } = problem;
        // Not awaited: the dialog closes itself when this returns, which would also clear a new
        // problem popup opened by a second refusal.
        setProblem(null);
        void close(id, name);
      }}
      onClose={() => setProblem(null)}
    />
  );

  const handDialog = handAsk && (
    <PickByHandModal ask={{ name: handAsk.name, onFloor: true }} confirmText="Mark done anyway" onClose={() => setHandAsk(null)}
      onSubmit={async (why) => { await close(handAsk.id, handAsk.name, handAsk.settle, handAsk.laptop, why); }} />
  );

  return { close, closing, dialog: <>{dialog}{problemDialog}{handDialog}</> };
}
