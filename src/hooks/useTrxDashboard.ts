import { useCallback, useEffect, useRef, useState } from 'react';
import { computeCountdownSeconds } from '../../shared/wingo.ts';
import {
  fetchAndValidateBrowser1MPayload,
  forwardValidated1MToBackend,
} from '../lib/officialBrowserSync.ts';
import type {
  ChartAnalytics,
  ConnectionState,
  DashboardStatePayload,
  HighWeightedAnalysisPayload,
  HistoryPageResponse,
  LiveTronHeadStatus,
  NotificationRecord,
  PrimaryClassification,
  RecoveryAndHealthPayload,
  TimeframeKey,
  TronBlockRecord,
} from '../../shared/types.ts';

export type ChartWindowOption = '10' | '30' | '100' | 'all';
export type EvaluationFilterOption = 'ALL' | 'WIN' | 'LOSS' | 'PENDING';

export interface BlockchainPayload {
  head: LiveTronHeadStatus;
  blocks: TronBlockRecord[];
}

export function useTrxDashboard() {
  const [timeframe, setTimeframeState] = useState<TimeframeKey>('1M');
  const [dashboard, setDashboard] = useState<DashboardStatePayload | null>(null);
  const [analysis, setAnalysis] = useState<HighWeightedAnalysisPayload | null>(null);
  const [charts, setCharts] = useState<ChartAnalytics | null>(null);
  const [history, setHistory] = useState<HistoryPageResponse | null>(null);
  const [blockchain, setBlockchain] = useState<BlockchainPayload | null>(null);
  const [recovery, setRecovery] = useState<RecoveryAndHealthPayload | null>(null);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);

  const [countdownSeconds, setCountdownSeconds] = useState<number>(0);
  const [progressPercent, setProgressPercent] = useState<number>(0);

  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [isRecovering, setIsRecovering] = useState<boolean>(false);
  const [isHistoryLoading, setIsHistoryLoading] = useState<boolean>(false);
  const [isChartsLoading, setIsChartsLoading] = useState<boolean>(false);
  const [clientNetworkError, setClientNetworkError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [chartsError, setChartsError] = useState<string | null>(null);

  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(30);
  const [classificationFilter, setClassificationFilter] = useState<'ALL' | PrimaryClassification>('ALL');
  const [evaluationFilter, setEvaluationFilter] = useState<EvaluationFilterOption>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [chartWindow, setChartWindow] = useState<ChartWindowOption>('30');

  const serverOffsetMsRef = useRef<number>(0);
  const lastIssueRef = useRef<string | null>(null);
  const lastResultIssueRef = useRef<string | null>(null);
  const lastStoredCountRef = useRef<number>(0);
  const chartsRef = useRef<ChartAnalytics | null>(null);
  const boundarySyncTriggeredForRef = useRef<string | null>(null);
  const activeTimeframeRef = useRef<TimeframeKey>('1M');
  // 1M-only read-only browser fetch circuit breaker: never spams blocked/CORS hosts
  const browser1MStatusRef = useRef<'UNKNOWN' | 'ALLOWED' | 'BLOCKED'>('UNKNOWN');
  const browser1MInFlightRef = useRef<boolean>(false);
  const lastBrowser1MAttemptMsRef = useRef<number>(0);

  const tryBrowserOfficial1MSync = useCallback(
    async (forceRetry: boolean): Promise<DashboardStatePayload | null> => {
      if (activeTimeframeRef.current !== '1M') return null;
      if (!forceRetry && browser1MStatusRef.current === 'BLOCKED') return null;
      if (browser1MInFlightRef.current) return null;

      const now = Date.now();
      if (!forceRetry && now - lastBrowser1MAttemptMsRef.current < 8_000) {
        return null;
      }

      browser1MInFlightRef.current = true;
      lastBrowser1MAttemptMsRef.current = now;
      try {
        const probe = await fetchAndValidateBrowser1MPayload();
        if (!probe.ok) {
          if (
            probe.reason === 'CORS_OR_NETWORK' ||
            probe.reason === 'HTTP_ERROR' ||
            probe.reason === 'NON_JSON'
          ) {
            browser1MStatusRef.current = 'BLOCKED';
          }
          return null;
        }
        const forwarded = await forwardValidated1MToBackend(probe.scheduleRaw, probe.historyRaw);
        if (!forwarded.ok) {
          if (forwarded.status === 401 || forwarded.status === 403) {
            browser1MStatusRef.current = 'BLOCKED';
          }
          return null;
        }
        browser1MStatusRef.current = 'ALLOWED';
        return forwarded.state;
      } catch {
        browser1MStatusRef.current = 'BLOCKED';
        return null;
      } finally {
        browser1MInFlightRef.current = false;
      }
    },
    [],
  );

  const syncClockOffset = useCallback((statePayload: DashboardStatePayload) => {
    if (Number.isFinite(statePayload.serverTimeMs)) {
      serverOffsetMsRef.current = statePayload.serverTimeMs - Date.now();
    }
    const slot = statePayload.schedule?.current;
    if (slot) {
      const serverNow = Date.now() + serverOffsetMsRef.current;
      const remainingSec = computeCountdownSeconds(slot.endTime, serverNow);
      const durationMs = Math.max(1000, slot.endTime - slot.startTime);
      const elapsedMs = Math.min(durationMs, Math.max(0, serverNow - slot.startTime));
      setCountdownSeconds(remainingSec);
      setProgressPercent(Math.min(100, Math.max(0, (elapsedMs / durationMs) * 100)));
    }
  }, []);

  const fetchHistory = useCallback(
    async (
      tf: TimeframeKey,
      targetPage: number,
      targetPageSize: number,
      targetClass: 'ALL' | PrimaryClassification,
      targetEval: EvaluationFilterOption,
      targetSearch: string,
    ) => {
      setIsHistoryLoading(true);
      try {
        const params = new URLSearchParams({
          timeframe: tf,
          page: String(targetPage),
          pageSize: String(targetPageSize),
          classification: targetClass,
          evaluation: targetEval,
          search: targetSearch,
        });
        const res = await fetch(`/api/history?${params.toString()}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`History HTTP ${res.status}`);
        const data = (await res.json()) as HistoryPageResponse;
        if (activeTimeframeRef.current === tf) {
          setHistory(data);
          setHistoryError(null);
        }
      } catch (err) {
        setHistoryError(err instanceof Error ? err.message : 'Unable to load history');
      } finally {
        setIsHistoryLoading(false);
      }
    },
    [],
  );

  const fetchCharts = useCallback(async (tf: TimeframeKey, win: ChartWindowOption) => {
    setIsChartsLoading(true);
    try {
      const res = await fetch(`/api/charts?timeframe=${tf}&window=${encodeURIComponent(win)}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`Charts HTTP ${res.status}`);
      const data = (await res.json()) as ChartAnalytics;
      if (activeTimeframeRef.current === tf) {
        chartsRef.current = data;
        setCharts(data);
        setChartsError(null);
      }
    } catch (err) {
      // Preserve last valid chart snapshot while reporting load error honestly
      setChartsError(err instanceof Error ? err.message : 'Unable to load chart data');
    } finally {
      setIsChartsLoading(false);
    }
  }, []);

  const fetchSupportingModules = useCallback(async (tf: TimeframeKey) => {
    const [analysisRes, blockchainRes, notifRes, recoveryRes] = await Promise.allSettled([
      fetch(`/api/analysis?timeframe=${tf}`, { cache: 'no-store' }),
      fetch(`/api/blockchain?timeframe=${tf}&limit=12`, { cache: 'no-store' }),
      fetch(`/api/notifications?timeframe=${tf}`, { cache: 'no-store' }),
      fetch('/api/recovery', { cache: 'no-store' }),
    ]);

    if (activeTimeframeRef.current !== tf) return;

    if (analysisRes.status === 'fulfilled' && analysisRes.value.ok) {
      setAnalysis((await analysisRes.value.json()) as HighWeightedAnalysisPayload);
    }
    if (blockchainRes.status === 'fulfilled' && blockchainRes.value.ok) {
      setBlockchain((await blockchainRes.value.json()) as BlockchainPayload);
    }
    if (notifRes.status === 'fulfilled' && notifRes.value.ok) {
      const payload = (await notifRes.value.json()) as { notifications: NotificationRecord[] };
      setNotifications(payload.notifications ?? []);
    }
    if (recoveryRes.status === 'fulfilled' && recoveryRes.value.ok) {
      setRecovery((await recoveryRes.value.json()) as RecoveryAndHealthPayload);
    }
  }, []);

  const fetchState = useCallback(
    async (tf: TimeframeKey, refreshDependentsIfChanged: boolean) => {
      try {
        const res = await fetch(`/api/state?timeframe=${tf}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`State HTTP ${res.status}`);
        let nextState = (await res.json()) as DashboardStatePayload;
        if (activeTimeframeRef.current !== tf) return;

        // 1M ONLY: if backend server IP is blocked with HTTP 403 (or browser access was already
        // confirmed allowed), attempt standards-compliant read-only browser fetch + strict validation.
        if (tf === '1M') {
          const tf1M = nextState.timeframes.find((t) => t.timeframe === '1M');
          const serverBlocked403 =
            nextState.connectionState === 'DISCONNECTED' && tf1M?.officialApiHttpStatus === 403;
          if (
            browser1MStatusRef.current === 'ALLOWED' ||
            (serverBlocked403 && browser1MStatusRef.current === 'UNKNOWN')
          ) {
            const relayedState = await tryBrowserOfficial1MSync(false);
            if (relayedState && activeTimeframeRef.current === '1M') {
              nextState = relayedState;
            }
          }
        }

        syncClockOffset(nextState);
        setDashboard(nextState);
        setClientNetworkError(null);

        const nextIssue = nextState.schedule?.current.issueNumber ?? null;
        const nextLatestResultIssue = nextState.latestResult?.issueNumber ?? null;
        const nextStoredCount = nextState.totalStoredRecords;
        const periodChanged = nextIssue !== null && nextIssue !== lastIssueRef.current;
        const resultChanged =
          nextLatestResultIssue !== null && nextLatestResultIssue !== lastResultIssueRef.current;
        const countChanged = nextStoredCount !== lastStoredCountRef.current;
        const chartBehindDb =
          nextStoredCount > 0 &&
          (!chartsRef.current ||
            chartsRef.current.timeframe !== tf ||
            chartsRef.current.sampleSize === 0 ||
            (nextLatestResultIssue !== null &&
              chartsRef.current.latestPeriodId !== nextLatestResultIssue));

        if (periodChanged) lastIssueRef.current = nextIssue;
        if (resultChanged) lastResultIssueRef.current = nextLatestResultIssue;
        lastStoredCountRef.current = nextStoredCount;

        // Live Chart and History ONLY refresh when verified database records genuinely change
        // (or when the chart snapshot fell behind verified DB state during startup hydration).
        if ((refreshDependentsIfChanged && (resultChanged || countChanged)) || chartBehindDb) {
          await Promise.all([
            fetchHistory(tf, page, pageSize, classificationFilter, evaluationFilter, searchQuery),
            fetchCharts(tf, chartWindow),
            fetchSupportingModules(tf),
          ]);
        } else if (refreshDependentsIfChanged) {
          void fetchSupportingModules(tf);
        }
      } catch (err) {
        setClientNetworkError(
          err instanceof Error ? err.message : 'Unable to reach backend synchronization service',
        );
      } finally {
        setIsInitialLoading(false);
      }
    },
    [
      chartWindow,
      classificationFilter,
      evaluationFilter,
      fetchCharts,
      fetchHistory,
      fetchSupportingModules,
      page,
      pageSize,
      searchQuery,
      syncClockOffset,
      tryBrowserOfficial1MSync,
    ],
  );

  const triggerManualSync = useCallback(
    async (overrideTf?: TimeframeKey) => {
      const tf = overrideTf ?? activeTimeframeRef.current;
      setIsSyncing(true);
      try {
        const res = await fetch('/api/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ timeframe: tf }),
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`Sync failed (${res.status})`);
        let nextState = (await res.json()) as DashboardStatePayload;
        if (activeTimeframeRef.current !== tf) return;

        if (tf === '1M') {
          const tf1M = nextState.timeframes.find((t) => t.timeframe === '1M');
          const serverBlocked403 =
            nextState.connectionState === 'DISCONNECTED' && tf1M?.officialApiHttpStatus === 403;
          if (serverBlocked403 || browser1MStatusRef.current === 'ALLOWED') {
            browser1MStatusRef.current = 'UNKNOWN';
            const relayedState = await tryBrowserOfficial1MSync(true);
            if (relayedState && activeTimeframeRef.current === '1M') {
              nextState = relayedState;
            }
          }
        }

        syncClockOffset(nextState);
        setDashboard(nextState);
        setClientNetworkError(null);
        await Promise.all([
          fetchHistory(tf, page, pageSize, classificationFilter, evaluationFilter, searchQuery),
          fetchCharts(tf, chartWindow),
          fetchSupportingModules(tf),
        ]);
      } catch (err) {
        setClientNetworkError(err instanceof Error ? err.message : 'Manual sync failed');
      } finally {
        setIsSyncing(false);
      }
    },
    [
      chartWindow,
      classificationFilter,
      evaluationFilter,
      fetchCharts,
      fetchHistory,
      fetchSupportingModules,
      page,
      pageSize,
      searchQuery,
      syncClockOffset,
      tryBrowserOfficial1MSync,
    ],
  );

  const triggerRecovery = useCallback(async () => {
    const tf = activeTimeframeRef.current;
    setIsRecovering(true);
    try {
      const res = await fetch('/api/recovery/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeframe: tf }),
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as { recovery?: RecoveryAndHealthPayload };
        if (data.recovery) setRecovery(data.recovery);
        await Promise.all([
          fetchState(tf, false),
          fetchHistory(tf, page, pageSize, classificationFilter, evaluationFilter, searchQuery),
          fetchCharts(tf, chartWindow),
          fetchSupportingModules(tf),
        ]);
      }
    } finally {
      setIsRecovering(false);
    }
  }, [
    chartWindow,
    classificationFilter,
    evaluationFilter,
    fetchCharts,
    fetchHistory,
    fetchState,
    fetchSupportingModules,
    page,
    pageSize,
    searchQuery,
  ]);

  const dismissNotification = useCallback(async (id: number) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    try {
      await fetch(`/api/notifications/${id}/ack`, { method: 'POST' });
    } catch {
      // Ignore transient ack failure
    }
  }, []);

  const setTimeframe = useCallback(
    (nextTf: TimeframeKey) => {
      if (nextTf === activeTimeframeRef.current) return;
      activeTimeframeRef.current = nextTf;
      lastIssueRef.current = null;
      lastResultIssueRef.current = null;
      boundarySyncTriggeredForRef.current = null;
      setTimeframeState(nextTf);
      setPage(1);
      setPageSize(30);
      void (async () => {
        await Promise.all([
          fetchState(nextTf, false),
          fetchHistory(nextTf, 1, 30, classificationFilter, evaluationFilter, searchQuery),
          fetchCharts(nextTf, chartWindow),
          fetchSupportingModules(nextTf),
        ]);
        // Trigger background sync on newly selected timeframe to ensure freshest data
        void triggerManualSync(nextTf);
      })();
    },
    [
      chartWindow,
      classificationFilter,
      evaluationFilter,
      fetchCharts,
      fetchHistory,
      fetchState,
      fetchSupportingModules,
      searchQuery,
      triggerManualSync,
    ],
  );

  // Initial hydration
  useEffect(() => {
    void fetchState('1M', false);
    void fetchHistory('1M', 1, 30, 'ALL', 'ALL', '');
    void fetchCharts('1M', '30');
    void fetchSupportingModules('1M');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // History query changes
  useEffect(() => {
    void fetchHistory(
      timeframe,
      page,
      pageSize,
      classificationFilter,
      evaluationFilter,
      searchQuery,
    );
  }, [timeframe, page, pageSize, classificationFilter, evaluationFilter, searchQuery, fetchHistory]);

  // Chart window changes
  useEffect(() => {
    void fetchCharts(timeframe, chartWindow);
  }, [timeframe, chartWindow, fetchCharts]);

  // Live 3-second polling loop
  useEffect(() => {
    const interval = setInterval(() => {
      void fetchState(activeTimeframeRef.current, true);
    }, 3000);
    return () => clearInterval(interval);
  }, [fetchState]);

  // Recover cleanly on network reconnect or tab focus
  useEffect(() => {
    const handleOnline = () => {
      browser1MStatusRef.current = 'UNKNOWN';
      if (document.visibilityState === 'visible') {
        void triggerManualSync(activeTimeframeRef.current);
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void triggerManualSync(activeTimeframeRef.current);
      }
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [triggerManualSync]);

  // Synchronized countdown timer (250ms resolution)
  useEffect(() => {
    const updateTimer = () => {
      const slot = dashboard?.schedule?.current;
      if (!slot) {
        setCountdownSeconds(0);
        setProgressPercent(0);
        return;
      }
      const serverNow = Date.now() + serverOffsetMsRef.current;
      const remainingSec = computeCountdownSeconds(slot.endTime, serverNow);
      const durationMs = Math.max(1000, slot.endTime - slot.startTime);
      const elapsedMs = Math.min(durationMs, Math.max(0, serverNow - slot.startTime));
      const pct = Math.min(100, Math.max(0, (elapsedMs / durationMs) * 100));

      setCountdownSeconds(remainingSec);
      setProgressPercent(pct);

      const triggerKey = `${dashboard.timeframe}-${slot.issueNumber}`;
      if (
        remainingSec === 0 &&
        dashboard.connectionState === 'LIVE' &&
        boundarySyncTriggeredForRef.current !== triggerKey
      ) {
        boundarySyncTriggeredForRef.current = triggerKey;
        setTimeout(() => {
          void triggerManualSync(activeTimeframeRef.current);
        }, 1200);
      }
    };

    updateTimer();
    const timer = setInterval(updateTimer, 250);
    return () => clearInterval(timer);
  }, [dashboard?.schedule?.current, dashboard?.timeframe, dashboard?.connectionState, triggerManualSync]);

  const effectiveConnectionState: ConnectionState = (() => {
    if (clientNetworkError) {
      return isSyncing ? 'RECOVERING' : 'DISCONNECTED';
    }
    if (!dashboard) {
      return 'CONNECTING';
    }
    if (
      dashboard.connectionState === 'DISCONNECTED' ||
      dashboard.connectionState === 'STALE' ||
      dashboard.connectionState === 'RECOVERING' ||
      dashboard.connectionState === 'CONNECTING'
    ) {
      return isSyncing && dashboard.connectionState !== 'CONNECTING'
        ? 'RECOVERING'
        : dashboard.connectionState;
    }
    // Never show LIVE if lastFreshDataMs has aged past 28s
    if (
      dashboard.lastFreshDataMs !== null &&
      Date.now() + serverOffsetMsRef.current - dashboard.lastFreshDataMs > 28_000
    ) {
      return 'STALE';
    }
    return 'LIVE';
  })();

  return {
    timeframe,
    setTimeframe,
    dashboard,
    analysis,
    charts,
    history,
    blockchain,
    recovery,
    activeNotification: notifications[0] ?? null,
    countdownSeconds,
    progressPercent,
    isInitialLoading,
    isSyncing,
    isRecovering,
    isHistoryLoading,
    isChartsLoading,
    historyError,
    chartsError,
    clientNetworkError,
    effectiveConnectionState,
    page,
    pageSize,
    classificationFilter,
    evaluationFilter,
    searchQuery,
    chartWindow,
    setPage: (p: number) => setPage(Math.max(1, p)),
    loadMoreHistory: () => setPageSize((prev) => Math.min(100, prev + 30)),
    setClassificationFilter: (f: 'ALL' | PrimaryClassification) => {
      setPage(1);
      setClassificationFilter(f);
    },
    setEvaluationFilter: (f: EvaluationFilterOption) => {
      setPage(1);
      setEvaluationFilter(f);
    },
    setSearchQuery: (q: string) => {
      setPage(1);
      setSearchQuery(q);
    },
    setChartWindow,
    triggerManualSync: () => triggerManualSync(activeTimeframeRef.current),
    triggerRecovery,
    dismissNotification,
  };
}
