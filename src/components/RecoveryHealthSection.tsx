import { Database, RefreshCw, Server } from 'lucide-react';
import type {
  RecoveryAndHealthPayload,
  SyncDiagnostics,
  TimeframeKey,
} from '../../shared/types.ts';

interface RecoveryHealthSectionProps {
  timeframe: TimeframeKey;
  recovery: RecoveryAndHealthPayload | null;
  diagnostics?: SyncDiagnostics | null;
  isRecovering: boolean;
  onRunRecovery: () => void;
}

function formatTs(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function RecoveryHealthSection({
  timeframe,
  recovery,
  diagnostics,
  isRecovering,
  onRunRecovery,
}: RecoveryHealthSectionProps) {
  const cursors = recovery?.cursors ?? [];
  const endpoints = recovery?.upstreamEndpoints ?? [];
  const recoveryLogs = recovery?.recoveryLogs ?? [];
  const dbSummary = recovery?.databaseSummary ?? null;
  const activeDiag = diagnostics ?? recovery?.diagnostics?.[timeframe] ?? null;

  return (
    <section id="health" aria-labelledby="health-heading" className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 id="health-heading" className="text-lg font-bold tracking-tight text-[#EDF1F7]">
            Data Recovery, Sync Cursors &amp; API Health
          </h2>
          <p className="text-xs text-slate-400">
            Persistent SQLite WAL storage, multi-timeframe gap detection, conflict protection, and real upstream endpoint telemetry.
          </p>
        </div>

        <button
          type="button"
          onClick={onRunRecovery}
          disabled={isRecovering}
          data-testid="run-recovery-btn"
          className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-2 self-start whitespace-nowrap rounded-lg border border-slate-400/20 bg-[#161C2C] px-3.5 text-xs font-semibold text-[#EDF1F7] hover:border-[#38BDF8]/50 hover:text-[#38BDF8] disabled:opacity-50 sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRecovering ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{isRecovering ? `Recovering ${timeframe}…` : `Check & Recover ${timeframe}`}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left 7 cols: Sync Cursors + Recovery Log */}
        <div className="trx-surface rounded-2xl p-5 space-y-5 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#EDF1F7]">
              <Database className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
              <span>Multi-Timeframe Sync Cursors</span>
            </div>
            {dbSummary && (
              <span className="font-mono text-[11px] text-slate-400 trx-tabular">
                SQLite {dbSummary.walModeEnabled ? 'WAL' : 'STD'} · {dbSummary.totalResultsAllTimeframes} rows · {dbSummary.totalBlocksStored} blocks
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {cursors.map((c) => (
              <div
                key={c.timeframe}
                className="trx-surface-subtle rounded-xl p-3.5 font-mono text-xs trx-tabular space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#EDF1F7]">{c.timeframe} ({c.gameCode})</span>
                  <span className="text-[11px] text-[#38BDF8]">{c.totalSynced} stored</span>
                </div>
                <p className="truncate text-[11px] text-slate-400">
                  Latest Issue: {c.lastIssueNumber ?? '—'}
                </p>
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>Gaps: {c.missingPeriodsDetected} / Rec: {c.missingPeriodsRecovered}</span>
                  <span>Conflicts: {c.conflictsDetected}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="border-t border-slate-400/12 pt-4 space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-300">Recent Recovery &amp; Audit Events</h3>
            {recoveryLogs.length === 0 ? (
              <p className="text-xs text-slate-500">No gap or conflict events recorded yet.</p>
            ) : (
              <div className="space-y-2 max-h-[210px] overflow-y-auto pr-1">
                {recoveryLogs.slice(0, 8).map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-col gap-0.5 rounded-lg bg-[#0E131D] px-3 py-2 text-xs border border-slate-400/8"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px] trx-tabular">
                      <span
                        className={
                          log.eventType === 'CONFLICT_DETECTED' || log.eventType === 'RECOVERY_FAILED'
                            ? 'font-semibold text-[#F43F5E]'
                            : log.eventType === 'GAP_DETECTED'
                              ? 'font-semibold text-[#F59E0B]'
                              : 'font-semibold text-[#10B981]'
                        }
                      >
                        {log.timeframe} · {log.eventType}
                      </span>
                      <span className="text-slate-500">{formatTs(log.createdAtMs)}</span>
                    </div>
                    <p className="text-[11px] text-slate-400">{log.details}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right 5 cols: Upstream API & System Health */}
        <div className="trx-surface rounded-2xl p-5 space-y-4 lg:col-span-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#EDF1F7]">
            <Server className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
            <span>Upstream API &amp; System Health</span>
          </div>

          <div className="divide-y divide-slate-400/10">
            {[...endpoints]
              .sort((a, b) => (a.status === 'HEALTHY' ? -1 : b.status === 'HEALTHY' ? 1 : 0))
              .map((ep) => (
              <div key={ep.name} className="py-2.5 first:pt-0 last:pb-0 space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium text-slate-200">{ep.name}</span>
                  <span
                    className={`shrink-0 font-mono text-[11px] font-semibold ${
                      ep.status === 'HEALTHY'
                        ? 'text-[#10B981]'
                        : ep.status === 'DEGRADED'
                          ? 'text-[#F59E0B]'
                          : 'text-[#F43F5E]'
                    }`}
                  >
                    {ep.status}
                    {ep.lastHttpStatus ? ` (${ep.lastHttpStatus})` : ''}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-slate-500 trx-tabular">
                  <span className="truncate">
                    {ep.lastError ? ep.lastError : ep.lastLatencyMs !== null ? `${ep.lastLatencyMs} ms` : '—'}
                  </span>
                  <span className="shrink-0">{formatTs(ep.lastCheckedMs)}</span>
                </div>
              </div>
            ))}
          </div>

          {activeDiag && (
            <div
              className="border-t border-slate-400/12 pt-3.5 space-y-2"
              data-testid="pipeline-diagnostics"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-300">
                  Live Pipeline Diagnostics ({activeDiag.timeframe})
                </h3>
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    activeDiag.connectionState === 'LIVE'
                      ? 'text-[#10B981]'
                      : activeDiag.connectionState === 'STALE' ||
                          activeDiag.connectionState === 'RECOVERING'
                        ? 'text-[#F59E0B]'
                        : 'text-[#F43F5E]'
                  }`}
                >
                  {activeDiag.connectionState}
                </span>
              </div>
              <div className="trx-surface-subtle rounded-xl p-3 font-mono text-[11px] trx-tabular space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">API Request Status</span>
                  <span className="truncate text-right text-slate-200">{activeDiag.apiRequestStatus}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Last API Response</span>
                  <span className="text-slate-200">{formatTs(activeDiag.lastSuccessfulApiResponseMs)}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Latest Received Period</span>
                  <span className="truncate text-slate-200">{activeDiag.latestReceivedPeriodId ?? '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Latest Validated Period</span>
                  <span className="truncate text-slate-200">{activeDiag.latestValidatedPeriodId ?? '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Latest Database Period</span>
                  <span className="truncate text-[#38BDF8]">{activeDiag.latestDatabasePeriodId ?? '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Accepted / Rejected / Dup</span>
                  <span className="text-slate-200">
                    <span className="text-[#10B981]">{activeDiag.acceptedRecordsCount}</span>
                    {' / '}
                    <span className="text-[#F43F5E]">{activeDiag.rejectedRecordsCount}</span>
                    {' / '}
                    <span className="text-[#F59E0B]">{activeDiag.duplicateRecordsCount}</span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Live Chart Source</span>
                  <span className="truncate text-right text-slate-200">{activeDiag.liveChartDataSource}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Chart Points (Window 30)</span>
                  <span className="text-[#38BDF8] font-semibold">{activeDiag.chartPointCount}</span>
                </div>
              </div>
            </div>
          )}

          {dbSummary && (
            <div className="grid grid-cols-2 gap-2.5 border-t border-slate-400/12 pt-3.5 font-mono text-xs trx-tabular">
              <div className="trx-surface-subtle rounded-lg p-2.5">
                <p className="text-[11px] text-slate-500">Stored Predictions</p>
                <p className="mt-0.5 font-bold text-[#EDF1F7]">{dbSummary.totalPredictionsStored}</p>
              </div>
              <div className="trx-surface-subtle rounded-lg p-2.5">
                <p className="text-[11px] text-slate-500">Stored Tx Hashes</p>
                <p className="mt-0.5 font-bold text-[#38BDF8]">{dbSummary.totalTransactionsStored}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
