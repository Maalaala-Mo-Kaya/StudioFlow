import { useCallback, useEffect, useState } from 'react';
import { qrError, serverNetwork, type ServerNetwork } from './qrCodes';

/** This server PC's network, asked once per page. */
export function useServerNetwork() {
  const [network, setNetwork] = useState<ServerNetwork | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const load = useCallback((refresh: boolean) => serverNetwork(refresh).then((next) => {
    setNetwork(next);
    setError('');
  }, (problem: unknown) => setError(qrError(problem, "This server's network could not be read."))).finally(() => setLoading(false)), []);
  useEffect(() => {
    void load(false);
  }, [load]);
  const reload = () => {
    setLoading(true);
    void load(true);
  };
  return { network, error, loading, reload };
}
