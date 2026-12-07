import { Header } from './components/Header.tsx';
import { DynamicIsland } from './components/DynamicIsland.tsx';
import { OverviewHero } from './components/OverviewHero.tsx';
import { HighWeightedAnalysisPanel } from './components/HighWeightedAnalysisPanel.tsx';
import { AnalyticsCharts } from './components/AnalyticsCharts.tsx';
import { HistorySection } from './components/HistorySection.tsx';
import { TronBlockchainSection } from './components/TronBlockchainSection.tsx';
import { RecoveryHealthSection } from './components/RecoveryHealthSection.tsx';
import { useTrxDashboard } from './hooks/useTrxDashboard.ts';

export default function App() {
  const {
    timeframe,
    setTimeframe,
    dashboard,
    analysis,
    charts,
    history,
    blockchain,
    recovery,
    activeNotification,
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
    classificationFilter,
    evaluationFilter,
    searchQuery,
    chartWindow,
    setPage,
    loadMoreHistory,
    setClassificationFilter,
    setEvaluationFilter,
    setSearchQuery,
    setChartWindow,
    triggerManualSync,
    triggerRecovery,
    dismissNotification,
  } = useTrxDashboard();

  return (
    <div className="min-h-screen bg-[#0B0E14] text-[#EDF1F7]">
      {/* 1. Header & Connection Status */}
      <Header
        connectionState={effectiveConnectionState}
        lastSuccessfulSyncMs={dashboard?.lastSuccessfulSyncMs ?? null}
        lastProcessedPeriodId={dashboard?.lastProcessedPeriodId ?? null}
        isSyncing={isSyncing}
        onSyncNow={() => void triggerManualSync()}
      />

      {/* Apple Dynamic Island-Inspired Verified Event Pill (Permanently Fixed on Scroll) */}
      <DynamicIsland
        notification={activeNotification}
        currentIssue={dashboard?.schedule?.current.issueNumber ?? null}
        countdownSeconds={countdownSeconds}
        timeframe={timeframe}
        connectionState={effectiveConnectionState}
        onDismiss={(id) => void dismissNotification(id)}
      />

      {/* Main Responsive Content Container (top padding reserves clean space for fixed Dynamic Island at scroll=0) */}
      <main className="mx-auto max-w-[1320px] space-y-8 px-4 pt-[68px] pb-16 sm:space-y-10 sm:px-6 sm:pt-[64px]">
        {(clientNetworkError ||
          effectiveConnectionState === 'DISCONNECTED' ||
          effectiveConnectionState === 'STALE' ||
          effectiveConnectionState === 'RECOVERING') && (
          <div
            role="alert"
            data-testid="feed-health-alert"
            className={`rounded-xl border px-4 py-3 text-xs ${
              effectiveConnectionState === 'DISCONNECTED'
                ? 'border-[#F43F5E]/35 bg-[#F43F5E]/10 text-[#F43F5E]'
                : effectiveConnectionState === 'RECOVERING'
                  ? 'border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#38BDF8]'
                  : 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#F59E0B]'
            }`}
          >
            <strong className="font-mono">{effectiveConnectionState}:</strong>{' '}
            {clientNetworkError ??
              dashboard?.freshnessReason ??
              dashboard?.lastError ??
              'Live data feed is unavailable. Preserving last verified records without generating new results or evaluations.'}
          </div>
        )}

        {/* 2, 3, 5. Live Period, Countdown, Main BIG/SMALL Analysis Display & Pending/Result Cycle */}
        <OverviewHero
          timeframe={timeframe}
          onSelectTimeframe={setTimeframe}
          dashboard={dashboard}
          analysis={analysis}
          connectionState={effectiveConnectionState}
          countdownSeconds={countdownSeconds}
          progressPercent={progressPercent}
          isInitialLoading={isInitialLoading}
        />

        {/* 4 & 6. High-Weighted Analysis & Advanced Trend/Pattern Analysis */}
        <HighWeightedAnalysisPanel analysis={analysis} />

        {/* 7. Statistical Charts */}
        <AnalyticsCharts
          charts={charts}
          analysis={analysis}
          chartWindow={chartWindow}
          onChangeWindow={setChartWindow}
          isLoading={isChartsLoading}
          error={chartsError}
          connectionState={effectiveConnectionState}
          lastSuccessfulSyncMs={dashboard?.lastSuccessfulSyncMs ?? null}
        />

        {/* 8 & 11. Latest 30 History Records with TRON Block & Verification Integration */}
        <HistorySection
          history={history}
          isLoading={isHistoryLoading}
          error={historyError}
          classificationFilter={classificationFilter}
          evaluationFilter={evaluationFilter}
          searchQuery={searchQuery}
          onChangeClassification={setClassificationFilter}
          onChangeEvaluation={setEvaluationFilter}
          onChangeSearch={setSearchQuery}
          onChangePage={setPage}
          onLoadMore={loadMoreHistory}
        />

        {/* 9. TRON Mainnet Live Block & Transaction Hash Tracking */}
        <TronBlockchainSection blockchain={blockchain} />

        {/* 10 & 11. Data Recovery, Sync Cursors & API/System Health */}
        <RecoveryHealthSection
          timeframe={timeframe}
          recovery={recovery}
          diagnostics={dashboard?.diagnostics ?? null}
          isRecovering={isRecovering}
          onRunRecovery={() => void triggerRecovery()}
        />
      </main>

      <footer className="border-t border-slate-400/10 py-6 text-center text-xs text-slate-500">
        <div className="mx-auto flex max-w-[1320px] flex-col items-center justify-between gap-2 px-4 sm:flex-row sm:px-6">
          <span>TRX Analytics — Verified Statistical &amp; TRON Blockchain Analytics</span>
          <span>Analytical statistics evaluate historical distributions and do not guarantee future outcomes.</span>
        </div>
      </footer>
    </div>
  );
}
