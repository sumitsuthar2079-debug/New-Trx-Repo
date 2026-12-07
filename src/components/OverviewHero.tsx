import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Layers,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { TIMEFRAME_KEYS, TIMEFRAME_SPECS } from '../../shared/wingo.ts';
import type {
  ConnectionState,
  DashboardStatePayload,
  HighWeightedAnalysisPayload,
  TimeframeKey,
} from '../../shared/types.ts';

interface OverviewHeroProps {
  timeframe: TimeframeKey;
  onSelectTimeframe: (tf: TimeframeKey) => void;
  dashboard: DashboardStatePayload | null;
  analysis: HighWeightedAnalysisPayload | null;
  connectionState: ConnectionState;
  countdownSeconds: number;
  progressPercent: number;
  isInitialLoading: boolean;
}

function formatCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatClock(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function OverviewHero({
  timeframe,
  onSelectTimeframe,
  dashboard,
  analysis,
  connectionState,
  countdownSeconds,
  progressPercent,
  isInitialLoading,
}: OverviewHeroProps) {
  const prefersReducedMotion = useReducedMotion();
  const prediction = dashboard?.prediction ?? null;
  const schedule = dashboard?.schedule ?? null;
  const latestResult = dashboard?.latestResult ?? null;
  const evalSummary = dashboard?.evaluationSummary ?? null;

  const currentPeriodId = schedule?.current.issueNumber ?? null;
  const isFeedLive = connectionState === 'LIVE';
  const isFeedOfflineOrStale =
    connectionState === 'DISCONNECTED' ||
    connectionState === 'STALE' ||
    connectionState === 'RECOVERING';

  // Strict guard: never carry over a previous period's prediction into a new period,
  // and never display an active prediction while feed is offline/stale/recovering.
  const predictionMatchesActivePeriod =
    isFeedLive &&
    prediction !== null &&
    currentPeriodId !== null &&
    prediction.periodId === currentPeriodId;

  const predicted = predictionMatchesActivePeriod ? prediction.predicted : null;
  const bigScore = predictionMatchesActivePeriod
    ? (prediction.bigWeightedScore ?? analysis?.bigWeightedScore ?? null)
    : null;
  const smallScore = predictionMatchesActivePeriod
    ? (prediction.smallWeightedScore ?? analysis?.smallWeightedScore ?? null)
    : null;
  const confidence = predictionMatchesActivePeriod
    ? (prediction.confidence ?? analysis?.confidence ?? null)
    : null;
  const uncertainty = predictionMatchesActivePeriod
    ? (prediction.uncertainty ?? analysis?.uncertainty ?? null)
    : null;

  const status = isFeedOfflineOrStale
    ? 'UNVERIFIED'
    : predictionMatchesActivePeriod && prediction
      ? prediction.status
      : isInitialLoading
        ? 'PENDING'
        : (prediction?.status ?? 'PENDING');

  // Track genuinely new verified periods to animate ONCE per new period (never repeating for same period)
  const lastAnimatedPeriodKeyRef = useRef<string | null>(null);
  const [animatedPeriodKey, setAnimatedPeriodKey] = useState<string>('initial');
  const [isNewPeriodPulse, setIsNewPeriodPulse] = useState<boolean>(false);

  useEffect(() => {
    if (!isFeedLive || !currentPeriodId) return;
    const periodKey = `${timeframe}:${currentPeriodId}`;
    if (lastAnimatedPeriodKeyRef.current === periodKey) return;

    const hadPreviousPeriod = lastAnimatedPeriodKeyRef.current !== null;
    lastAnimatedPeriodKeyRef.current = periodKey;
    setAnimatedPeriodKey(periodKey);

    if (hadPreviousPeriod) {
      setIsNewPeriodPulse(true);
      const timer = setTimeout(() => {
        setIsNewPeriodPulse(false);
      }, 1200);
      return () => clearTimeout(timer);
    }
  }, [isFeedLive, timeframe, currentPeriodId]);

  const sourceLabel =
    dashboard?.dataSourceMode === 'OFFICIAL_WINGO_AND_TRON'
      ? 'Official WinGo + TRON Mainnet Verified'
      : dashboard?.dataSourceMode === 'TRON_MAINNET_DIRECT'
        ? 'TRON Mainnet Direct Verified (Block Hash Correlated)'
        : 'Connecting to live verification feeds';

  const primaryColorClass =
    predicted === 'BIG'
      ? 'text-[#10B981]'
      : predicted === 'SMALL'
        ? 'text-[#F43F5E]'
        : isFeedOfflineOrStale
          ? 'text-[#F59E0B]'
          : 'text-slate-300';

  const statusMeta = (() => {
    if (connectionState === 'DISCONNECTED') {
      return { label: 'Disconnected · Paused', color: 'text-[#F43F5E]' };
    }
    if (connectionState === 'STALE') {
      return { label: 'Stale Feed · Unverified', color: 'text-[#F59E0B]' };
    }
    if (connectionState === 'RECOVERING') {
      return { label: 'Recovering Sync', color: 'text-[#38BDF8]' };
    }
    if (status === 'VERIFIED' && prediction?.predictionOutcome === 'WIN') {
      return { label: 'Verified · WIN', color: 'text-[#10B981]' };
    }
    if (status === 'VERIFIED' && prediction?.predictionOutcome === 'LOSS') {
      return { label: 'Verified · LOSS', color: 'text-[#F43F5E]' };
    }
    if (status === 'RESULT PENDING') {
      return { label: 'Result Pending', color: 'text-[#F59E0B]' };
    }
    if (status === 'PENDING') {
      return { label: 'Pending Settlement', color: 'text-[#F59E0B]' };
    }
    if (status === 'UNVERIFIED') {
      return { label: 'Unverified', color: 'text-[#F59E0B]' };
    }
    if (status === 'UNAVAILABLE') {
      return { label: 'Unavailable', color: 'text-[#F43F5E]' };
    }
    return { label: 'Insufficient Data', color: 'text-slate-400' };
  })();

  const cycleSteps = [
    {
      id: 'pending',
      label: '1. Locked Pending',
      active:
        isFeedLive &&
        (prediction?.cycleStage === 'ACTIVE_PENDING' ||
          prediction?.cycleStage === 'AWAITING_RESULT' ||
          prediction?.cycleStage === 'EVALUATED'),
    },
    {
      id: 'settling',
      label: '2. Result Verification',
      active:
        isFeedLive &&
        (prediction?.cycleStage === 'AWAITING_RESULT' ||
          prediction?.cycleStage === 'EVALUATED'),
    },
    {
      id: 'next',
      label: '3. Evaluated & Next',
      active: isFeedLive && prediction?.cycleStage === 'EVALUATED',
    },
  ];

  const cardTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { duration: 0.34, ease: [0.16, 1, 0.3, 1] as const };

  return (
    <section id="overview" aria-labelledby="overview-heading" className="space-y-4">
      {/* Workspace Toolbar: Timeframe Selector + Clean Metadata Line */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 id="overview-heading" className="text-xl font-bold tracking-tight text-[#EDF1F7] sm:text-2xl">
            Live Period &amp; High-Weighted Analysis
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
            <span>{TIMEFRAME_SPECS[timeframe].gameCode}</span>
            <span aria-hidden="true">·</span>
            <span data-testid="data-source-mode">{sourceLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono trx-tabular text-slate-300">
              {dashboard?.totalStoredRecords ?? 0} verified records
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-400 trx-tabular">
            <span data-testid="last-api-update">
              Last API Update:{' '}
              <strong className="text-slate-200">{formatClock(dashboard?.lastSuccessfulSyncMs)}</strong>
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span data-testid="last-processed-period">
              Last Processed Period:{' '}
              <strong className="text-slate-200">
                {dashboard?.lastProcessedPeriodId ?? latestResult?.issueNumber ?? '—'}
              </strong>
            </span>
          </div>
        </div>

        {/* Multi-Timeframe Segmented Control (1M / 3M / 5M / 10M) */}
        <div
          role="group"
          aria-label="Select TRX WinGo timeframe"
          data-testid="timeframe-switcher"
          className="grid grid-cols-4 gap-1 rounded-xl border border-slate-400/15 bg-[#111622] p-1 sm:inline-flex sm:w-auto"
        >
          {TIMEFRAME_KEYS.map((tf) => {
            const active = timeframe === tf;
            const tfInfo = dashboard?.timeframes.find((t) => t.timeframe === tf);
            return (
              <button
                key={tf}
                type="button"
                onClick={() => onSelectTimeframe(tf)}
                aria-pressed={active}
                data-testid={`tf-btn-${tf}`}
                className={`min-h-[40px] whitespace-nowrap rounded-lg px-3.5 py-1.5 font-mono text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] ${
                  active
                    ? 'bg-[#38BDF8] text-[#06101B] shadow-sm'
                    : 'text-slate-400 hover:bg-slate-800/70 hover:text-[#EDF1F7]'
                }`}
              >
                <span>{tf}</span>
                {tfInfo && tfInfo.storedRecords > 0 && (
                  <span
                    className={`ml-1.5 text-[10px] trx-tabular ${
                      active ? 'text-[#06101B]/75' : 'text-slate-500'
                    }`}
                  >
                    {tfInfo.storedRecords}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Focal Split: Prominent BIG/SMALL Display (Left) + Period/Countdown/Latest Result (Right) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-stretch">
        {/* Left Dominant Panel (7 cols): Main BIG/SMALL Analytical Output with New-Period Animation */}
        <div
          data-testid="prediction-card"
          data-period-key={animatedPeriodKey}
          data-new-period-pulse={isNewPeriodPulse ? 'true' : 'false'}
          className={`trx-surface flex flex-col justify-between rounded-2xl p-5 transition-colors duration-300 sm:p-6 lg:col-span-7 ${
            isNewPeriodPulse
              ? 'ring-2 ring-[#38BDF8]/65'
              : isFeedOfflineOrStale
                ? 'border-[#F59E0B]/30'
                : ''
          }`}
        >
          <div className="space-y-5">
            {/* Header row */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-400/10 pb-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
                <Layers className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
                <span>High-Weighted Analysis</span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="font-mono text-[#38BDF8]" data-testid="hwa-status-label">
                  {isFeedOfflineOrStale
                    ? 'Paused (Feed Unverified)'
                    : prediction?.highWeightedStatus === 'ACTIVE'
                      ? `${analysis?.methodVersion ?? 'HWA-v2.0'} Active`
                      : prediction?.highWeightedStatus === 'INSUFFICIENT_DATA'
                        ? 'Collecting Minimum Sample'
                        : 'Feed Unavailable'}
                </span>
              </div>
              <div className="flex items-center gap-2 font-mono text-xs trx-tabular">
                <span className="text-slate-500">Status:</span>
                <span className={`font-semibold ${statusMeta.color}`} data-testid="prediction-lifecycle-status">
                  {statusMeta.label}
                </span>
              </div>
            </div>

            {/* Smooth New-Period Pop/Expand Animated Prediction Area */}
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={isFeedOfflineOrStale ? `offline-${connectionState}` : animatedPeriodKey}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0.9 }
                    : { opacity: 0, scale: 0.96, y: 8 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0.9 }
                    : { opacity: 0, scale: 0.98, y: -6 }
                }
                transition={cardTransition}
                className="space-y-5 will-change-transform"
                data-testid="prediction-animated-body"
              >
                {/* Hero BIG / SMALL Display */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-12 sm:items-end">
                  <div className="sm:col-span-7">
                    <p className="flex items-center gap-2 text-xs font-medium text-slate-400">
                      {isFeedOfflineOrStale ? (
                        <>
                          <AlertTriangle className="h-3.5 w-3.5 text-[#F59E0B]" aria-hidden="true" />
                          <span>Live Prediction Halted · {connectionState}</span>
                        </>
                      ) : currentPeriodId ? (
                        <span>
                          Active Period{' '}
                          <strong className="font-mono text-slate-200 trx-tabular">
                            {currentPeriodId}
                          </strong>{' '}
                          Output
                        </span>
                      ) : (
                        <span>Analytical Output</span>
                      )}
                    </p>
                    <div className="mt-1.5 flex items-baseline gap-3">
                      <span
                        data-testid="main-big-small-output"
                        className={`font-[family-name:var(--font-display)] text-4xl font-extrabold tracking-tight sm:text-5xl ${primaryColorClass}`}
                      >
                        {predicted ?? (isFeedOfflineOrStale ? 'UNVERIFIED' : isInitialLoading ? 'PENDING' : status)}
                      </span>
                      {predicted && (
                        <span className="font-mono text-xs font-medium text-slate-400">
                          {predicted === 'BIG' ? 'Digits 5–9' : 'Digits 0–4'}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:col-span-5 sm:text-right">
                    <div>
                      <p className="text-xs text-slate-400">Confidence</p>
                      <p
                        data-testid="main-confidence"
                        className="mt-1 font-mono text-xl font-bold text-[#EDF1F7] trx-tabular"
                      >
                        {confidence !== null ? `${confidence}%` : '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">Uncertainty</p>
                      <p className="mt-1 font-mono text-xl font-bold text-slate-300 trx-tabular">
                        {uncertainty !== null ? `${uncertainty}%` : '—'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Weighted Score Visual Bar (BIG vs SMALL) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 font-mono text-xs trx-tabular">
                    <span className="whitespace-nowrap font-semibold text-[#10B981]" data-testid="big-weighted-score">
                      BIG {bigScore !== null ? `${bigScore}%` : '—'}
                    </span>
                    <span className="whitespace-nowrap text-[11px] text-slate-500">
                      {!isFeedOfflineOrStale &&
                      analysis?.standardErrorPct !== null &&
                      analysis?.standardErrorPct !== undefined
                        ? `±${analysis.standardErrorPct}% SE`
                        : isFeedOfflineOrStale
                          ? 'Feed Paused'
                          : 'Waiting'}
                    </span>
                    <span className="whitespace-nowrap font-semibold text-[#F43F5E]" data-testid="small-weighted-score">
                      SMALL {smallScore !== null ? `${smallScore}%` : '—'}
                    </span>
                  </div>
                  <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-800/90">
                    <div
                      className="bg-[#10B981] transition-all duration-300"
                      style={{ width: `${bigScore ?? 50}%` }}
                    />
                    <div
                      className="bg-[#F43F5E] transition-all duration-300"
                      style={{ width: `${smallScore ?? 50}%` }}
                    />
                  </div>
                </div>
              </motion.div>
            </AnimatePresence>

            {/* Key Evidence Metadata Row */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-400 font-mono trx-tabular">
              <span data-testid="prediction-sample-size">
                Sample: <strong className="text-slate-200">{prediction?.verifiedSampleSize ?? analysis?.sampleSize ?? 0}</strong> verified
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span data-testid="prediction-active-patterns">
                Active Patterns: <strong className="text-[#818CF8]">{prediction?.activePatternCount ?? analysis?.activePatternCount ?? 0}</strong>
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>
                Analyzed: <strong className="text-slate-200">{formatClock(analysis?.lastAnalyzedAtMs ?? prediction?.analysisTimestampMs)}</strong>
              </span>
            </div>

            <p className="text-xs leading-relaxed text-slate-400" data-testid="prediction-reason">
              {dashboard?.freshnessReason ??
                prediction?.statusReason ??
                'Synchronizing verified historical records to compute High-Weighted Analysis.'}
            </p>
          </div>

          {/* Cycle Stage Progress & Verified Evaluation Summary */}
          <div className="mt-5 space-y-3 border-t border-slate-400/12 pt-4">
            <div className="grid grid-cols-3 gap-2">
              {cycleSteps.map((step) => (
                <div
                  key={step.id}
                  className={`rounded-lg px-2.5 py-2 text-[11px] font-medium transition-colors ${
                    step.active
                      ? 'bg-[#161C2C] text-[#38BDF8] border border-[#38BDF8]/30'
                      : 'bg-[#0E131D] text-slate-500 border border-slate-400/8'
                  }`}
                >
                  {step.label}
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 font-mono trx-tabular">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                <span>
                  Evaluated: <strong className="text-slate-200">{evalSummary?.totalEvaluated ?? 0}</strong>
                  {' · '}
                  <span className="text-[#10B981]">{evalSummary?.wins ?? 0}W</span>
                  {' / '}
                  <span className="text-[#F43F5E]">{evalSummary?.losses ?? 0}L</span>
                  {evalSummary?.winRatePct !== null && evalSummary?.winRatePct !== undefined
                    ? ` (${evalSummary.winRatePct}%)`
                    : ''}
                </span>
              </span>
              <span>
                Pending Locks: <strong className="text-[#F59E0B]">{evalSummary?.pendingCount ?? 0}</strong>
              </span>
            </div>
          </div>
        </div>

        {/* Right Panel (5 cols): Live Period, Countdown & Latest Settled Result */}
        <div className="trx-surface flex flex-col justify-between rounded-2xl p-5 sm:p-6 lg:col-span-5">
          <div className="space-y-5">
            {/* Period ID & Countdown */}
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-400">Current Period ({timeframe})</p>
                <p
                  data-testid="current-period-id"
                  className="mt-1 truncate font-mono text-lg font-bold text-[#EDF1F7] trx-tabular sm:text-xl"
                >
                  {schedule?.current.issueNumber ?? 'Synchronizing…'}
                </p>
                <p className="mt-1 font-mono text-xs text-slate-400 trx-tabular">
                  Next: <span className="text-slate-300" data-testid="next-period-id">{schedule?.next.issueNumber ?? '—'}</span>
                </p>
              </div>

              <div className="shrink-0 text-right">
                <p className="flex items-center justify-end gap-1 text-xs font-medium text-slate-400">
                  <Clock className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                  <span>{isFeedOfflineOrStale ? 'Feed Paused' : 'Countdown'}</span>
                </p>
                <p
                  data-testid="live-countdown"
                  className={`mt-1 font-mono text-3xl font-bold tracking-tight trx-tabular sm:text-4xl ${
                    isFeedOfflineOrStale
                      ? 'text-[#F59E0B]'
                      : countdownSeconds <= 5
                        ? 'text-[#F43F5E]'
                        : 'text-[#38BDF8]'
                  }`}
                >
                  {isFeedOfflineOrStale ? '--:--' : formatCountdown(countdownSeconds)}
                </p>
              </div>
            </div>

            {/* Smooth Period Progress Bar */}
            <div className="space-y-1.5">
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800/90">
                <div
                  className={`h-full transition-all duration-300 ${
                    isFeedOfflineOrStale
                      ? 'bg-[#F59E0B]/60'
                      : countdownSeconds <= 5
                        ? 'bg-[#F43F5E]'
                        : 'bg-[#38BDF8]'
                  }`}
                  style={{ width: `${isFeedOfflineOrStale ? 0 : progressPercent}%` }}
                />
              </div>
              <div className="flex items-center justify-between font-mono text-[11px] text-slate-500 trx-tabular">
                <span>Window Start {formatClock(schedule?.current.startTime)}</span>
                <span>Close {formatClock(schedule?.current.endTime)}</span>
              </div>
            </div>

            {/* Latest Verified Completed Result */}
            <div className="border-t border-slate-400/12 pt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-400">Latest Completed Result</p>
                {latestResult && (
                  <span className="font-mono text-[11px] text-slate-400 trx-tabular">
                    Period {latestResult.issueNumber}
                  </span>
                )}
              </div>

              {latestResult ? (
                <div className="mt-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3.5">
                    <div
                      data-testid="latest-result-digit"
                      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl font-mono text-2xl font-bold trx-tabular ${
                        latestResult.classification === 'BIG'
                          ? 'bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/35'
                          : 'bg-[#F43F5E]/15 text-[#F43F5E] border border-[#F43F5E]/35'
                      }`}
                    >
                      {latestResult.number}
                    </div>
                    <div>
                      <p
                        className={`text-lg font-bold tracking-tight ${
                          latestResult.classification === 'BIG' ? 'text-[#10B981]' : 'text-[#F43F5E]'
                        }`}
                      >
                        {latestResult.classification}
                      </p>
                      <p className="font-mono text-xs text-slate-400 trx-tabular">
                        Block #{latestResult.blockNumber.toLocaleString()} · …{latestResult.blockId.slice(-8)}
                      </p>
                    </div>
                  </div>

                  <div className="text-right font-mono text-xs trx-tabular">
                    {latestResult.evaluationStatus === 'WIN' ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-[#10B981]">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        WIN
                      </span>
                    ) : latestResult.evaluationStatus === 'LOSS' ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-[#F43F5E]">
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        LOSS
                      </span>
                    ) : (
                      <span className="text-slate-400">{latestResult.tronVerificationState}</span>
                    )}
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {formatClock(latestResult.blockTimestamp)}
                    </p>
                  </div>
                </div>
              ) : (
                <p className="mt-3 text-xs text-slate-500">
                  Awaiting first verified settled period for {timeframe}.
                </p>
              )}
            </div>
          </div>

          {/* Live TRON Head Quick Link */}
          <div className="mt-5 flex items-center justify-between gap-2 border-t border-slate-400/12 pt-3.5 text-xs">
            <div className="font-mono text-slate-400 trx-tabular truncate">
              TRON Head:{' '}
              <strong className="text-[#EDF1F7]" data-testid="hero-tron-head">
                {dashboard?.tronHead.latestBlockNumber
                  ? `#${dashboard.tronHead.latestBlockNumber.toLocaleString()}`
                  : 'Syncing…'}
              </strong>
            </div>
            <a
              href="#blockchain"
              className="inline-flex shrink-0 items-center gap-1 font-medium text-[#38BDF8] hover:text-[#7DD3FC] transition-colors whitespace-nowrap"
            >
              <span>Inspect Chain</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
