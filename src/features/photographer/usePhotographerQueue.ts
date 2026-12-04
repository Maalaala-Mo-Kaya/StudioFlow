import { useState, useEffect, useCallback, useRef } from 'react';
import { pb } from '../../db/pocketbase';
import type { RecordSubscription } from 'pocketbase';
import { coalesce, mountSubscription, useRealtimeClient } from '../../hooks/useRealtimeClient';
import type { Registration } from '../../types';
import { playStudioChime } from '../../utils/audio';
import { useToast } from '../../context/ToastContext';
import { CAMERA_STAYED, isNoConnection, workflowError } from '../../hooks/useWorkflowData';

export function usePhotographerQueue() {
  const { toast } = useToast();
  const [queue, setQueue] = useState<Registration[]>([]);
  const [recentlyDone, setRecentlyDone] = useState<Registration[]>([]);
  const [photographyRecords, setPhotographyRecords] = useState<Registration[]>([]);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState('');
  // Waiting Queue, Shot here (this camera shot them; still on the floor), Completed Today (the Chooser closed them).
  const [activeTab, setActiveTab] = useState<'queue' | 'shot' | 'history'>('queue');
  const queueRequest = useRef(0);

  const fetchLiveQueue = useCallback(async () => {
    const request = ++queueRequest.current;
    setLoading(true);
    setLoadError('');
    try {
      const [queueRes, doneRes] = await Promise.all([
        pb.collection('registrations').getFullList<Registration>({
          filter: "(status = 'shooting' || status = 'paid') && queue_number > 0 && (paid_amount > 0 || (payment_status = 'fully_paid' && total_amount = 0)) && (makeup_state = 'completed' || (makeup_service = '' && makeup_state = ''))",
          // Priority-number order (an earlier studio day first): the stub the client holds is their place in line.
          sort: 'queue_day,queue_number,queue_issued_at,id',
          expand: 'organization,level,course,package,session_type',
          requestKey: null,
        }),
        pb.collection('registrations').getList<Registration>(1, 20, {
          filter: "status = 'done_shooting' || status = 'completed'",
          sort: '-updated',
          expand: 'organization,level,course,package,session_type',
          requestKey: null,
        }),
      ]);

      if (request !== queueRequest.current) return;
      setPhotographyRecords([...queueRes, ...doneRes.items]);
      // Every client on the floor (assigned sessions are not used on the floor any more: one camera
      // per client at a time instead). They stay until the Chooser marks them done.
      setQueue(queueRes);
      setRecentlyDone(doneRes.items);
      setLoadError('');
      setReady(true);
    } catch (err) {
      if (request !== queueRequest.current) return;
      if (err && typeof err === 'object' && 'isAbort' in err && err.isAbort) {
        return;
      }
      console.error('Failed to load photography records:', err);
      setLoadError('Could not load the latest photography records.');
    } finally {
      if (request === queueRequest.current) setLoading(false);
    }
  }, []);

  const live = useRealtimeClient();
  useEffect(() => {
    void fetchLiveQueue();
    // One reload (and one chime) per burst of live events, not one per event.
    let chime = false;
    const reload = coalesce(() => {
      if (chime) playStudioChime();
      chime = false;
      return fetchLiveQueue();
    });
    const stop = mountSubscription<RecordSubscription<Registration>>(
      (listener) => live.collection('registrations').subscribe('*', listener),
      (event) => {
        if (event.action === 'create' || event.action === 'update') chime = true;
        reload();
      },
    );
    return () => { queueRequest.current += 1; reload.cancel(); stop(); };
  }, [live, fetchLiveQueue]);

  const startPhotography = useCallback(
    async (reg: Registration) => {
      try {
        await pb.collection('registrations').update(reg.id, {
          status: 'shooting',
        });
        playStudioChime();
        return true;
      } catch (err) {
        toast.error(isNoConnection(err) ? CAMERA_STAYED : workflowError(err));
        return false;
      } finally {
        void fetchLiveQueue();
      }
    },
    [fetchLiveQueue, toast]
  );

  return {
    queue,
    photographyRecords,
    recentlyDone,
    loading: loading && !ready,
    refreshing: loading && ready,
    loadError,
    activeTab,
    setActiveTab,
    fetchLiveQueue,
    startPhotography,
  };
}
