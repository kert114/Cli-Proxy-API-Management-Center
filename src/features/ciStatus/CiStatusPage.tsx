import { useCallback, useEffect, useRef, useState } from 'react';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { ciStatusApi, type CiSnapshot } from '@/services/api/ciStatus';
import { apiClient } from '@/services/api/client';
import { useAuthStore } from '@/stores';
import { getErrorMessage } from '@/utils/helpers';
import { startCiPolling, type CiRange } from './ciStatusLogic';
import { CiStatusView } from './CiStatusView';

function CiStatusContainer({ revision }: { revision: number }) {
  const layer = usePageTransitionLayer();
  const active = layer?.isCurrentLayer ?? true;
  const [snapshot, setSnapshot] = useState<CiSnapshot>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [range, setRange] = useState<CiRange>('24h');
  const [now, setNow] = useState(() => Date.now());
  const refreshRef = useRef<(() => Promise<void>) | undefined>(undefined);
  const refresh = useCallback(() => refreshRef.current?.(), []);

  useEffect(() => {
    if (!active) return;
    const isCurrent = () => apiClient.getConnectionRevision() === revision;
    const poller = startCiPolling({
      fetch: (signal) => ciStatusApi.snapshot(signal),
      onData: (value) => {
        if (!isCurrent()) return;
        setSnapshot(value);
        setError(undefined);
        setNow(Date.now());
      },
      onError: (reason) => {
        if (!isCurrent()) return;
        setError(getErrorMessage(reason));
        setNow(Date.now());
      },
      onLoading: (value) => {
        if (isCurrent()) setLoading(value);
      },
    });
    refreshRef.current = poller.refresh;
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      poller.stop();
      clearInterval(clock);
      refreshRef.current = undefined;
      setLoading(false);
    };
  }, [active, revision]);

  useHeaderRefresh(refresh, active);
  const compact = useMediaQuery('(max-width: 600px)');

  return (
    <CiStatusView
      snapshot={snapshot}
      now={now}
      range={range}
      onRangeChange={setRange}
      error={error}
      loading={loading}
      compact={compact}
      // The page shows failures through onError; only the header needs the rejection.
      onRefresh={() => void refresh()?.catch(() => {})}
    />
  );
}

export function CiStatusPage() {
  const connected = useAuthStore(
    (state) => state.isAuthenticated && state.connectionStatus === 'connected'
  );
  const revision = useAuthStore(() => apiClient.getConnectionRevision());
  return connected ? <CiStatusContainer key={revision} revision={revision} /> : null;
}
