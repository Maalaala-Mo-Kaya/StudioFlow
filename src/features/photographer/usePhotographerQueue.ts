import { useState, useEffect, useCallback, useRef } from 'react';
import { pb } from '../../db/pocketbase';
import type { RecordSubscription } from 'pocketbase';
import { coalesce, mountSubscription, useRealtimeClient } from '../../hooks/useRealtimeClient';
import type { Registration } from '../../types';
import { queueOrder } from './queueFilters';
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
  // Queue (everyone still on the floor; ones this camera shot are marked) and Completed Today (marked done).
  const [activeTab, setActiveTab] = useState<'queue' | 'history'>('queue');
  const queueRequest = useRef(0);
  // The long Done list is loaded only while its tab is open (otherwise the newest few, so a busy shoot
  // isn't reloading hundreds of orders), and every finished order only while it is being searched, so
  // any of them can be found and re-shot (0 = all).
  const doneSize = useRef(20);
  const [searchingDone, setSearchingDone] = useState(false);

  // Every finished order, read once when a search of Done starts (0 = all). A live event then reads only
  // the newest few and merges them over it, instead of reloading thousands of orders per burst.
  const fullDone = useRef<Registration[] | null>(null);

  const fetchLiveQueue = useCallback(async () => {
    const request = ++queueRequest.current;
    setLoading(true);
    setLoadError('');
    try {
      const done = {
        filter: "status = 'done_shooting' || status = 'completed' || status = 'ready_for_pickup'",
        sort: '-updated',
        expand: 'organization,level,course,package,session_type',
        requestKey: null,
      };
      const [queueRes, doneRes] = await Promise.all([
        pb.collection('registrations').getFullList<Registration>({
          filter: "(status = 'shooting' || status = 'paid') && queue_number > 0 && (paid_amount > 0 || (payment_status = 'fully_paid' && total_amount = 0)) && (makeup_state = 'completed' || (makeup_service = '' && makeup_state = ''))",
          // Priority-number order (an earlier studio day first): the stub the client holds is their place in line.
          sort: 'queue_day,queue_number,queue_issued_at,id',
          expand: 'organization,level,course,package,session_type',
          requestKey: null,
        }),
        // Finished orders not yet released, newest first: any of them can be re-shot.
        doneSize.current
          ? pb.collection('registrations').getList<Registration>(1, doneSize.current, done).then((page) => page.items)
          : fullDone.current
            ? pb.collection('registrations').getList<Registration>(1, 20, done).then((page) => page.items)
            : pb.collection('registrations').getFullList<Registration>(done),
      ]);

      if (request !== queueRequest.current) return;
      const ordered = queueOrder(queueRes);
      let doneList = doneRes;
      if (!doneSize.current) {
        if (fullDone.current) {
          // The newest few replace their old copies; anyone back on the floor leaves the list.
          const fresh = new Set(doneRes.map((reg) => reg.id));
          const onFloor = new Set(queueRes.map((reg) => reg.id));
          doneList = [...doneRes, ...fullDone.current.filter((reg) => !fresh.has(reg.id) && !onFloor.has(reg.id))];
        }
        fullDone.current = doneList;
      }
      setPhotographyRecords([...ordered, ...doneList]);
      // Every client on the floor (assigned sessions are not used on the floor any more: one camera
      // per client at a time instead). They stay until the Chooser marks them done.
      setQueue(ordered);
      setRecentlyDone(doneList);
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

  useEffect(() => {
    const size = activeTab !== 'history' ? 20 : searchingDone ? 0 : 500;
    const before = doneSize.current;
    if (size === before) return;
    doneSize.current = size;
    fullDone.current = null;
    if (size === 0 || (size === 500 && before === 20)) void fetchLiveQueue();
  }, [activeTab, searchingDone, fetchLiveQueue]);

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
    setSearchingDone,
    fetchLiveQueue,
    startPhotography,
  };
}
