import { useEffect, useState } from 'react';
import { pb } from '../db/pocketbase';
import { useWorkflowData } from './useWorkflowData';

/** The Photo Floor queue count for the navbar: asked only while a staff account is signed in (the server wants a login). */
export function useRealtimeQueueCount(): number {
  const [signedIn, setSignedIn] = useState(pb.authStore.isValid);
  useEffect(() => pb.authStore.onChange(() => setSignedIn(pb.authStore.isValid)), []);
  return useWorkflowData<{ count: number }>(signedIn ? '/queue-count' : null).data?.count ?? 0;
}
