import { useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, Search } from 'lucide-react';
import type {
  HistoryPageResponse,
  PrimaryClassification,
  TronVerificationState,
} from '../../shared/types.ts';
import type { EvaluationFilterOption } from '../hooks/useTrxDashboard.ts';

interface HistorySectionProps {
  history: HistoryPageResponse | null;
  isLoading: boolean;
  error: string | null;
  classificationFilter: 'ALL' | PrimaryClassification;
  evaluationFilter: EvaluationFilterOption;
  searchQuery: string;
  onChangeClassification: (f: 'ALL' | PrimaryClassification) => void;
  onChangeEvaluation: (f: EvaluationFilterOption) => void;
  onChangeSearch: (q: string) => void;
  onChangePage: (p: number) => void;
  onLoadMore: () => void;
}

function formatTs(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function tronStateColor(state: TronVerificationState): string {
  switch (state) {
    case 'VERIFIED':
      return 'text-[#10B981]';
    case 'PENDING':
      return 'text-[#F59E0B]';
    case 'MISMATCH':
    case 'FAILED':
      return 'text-[#F43F5E]';
    default:
      return 'text-slate-500';
  }
}

export function HistorySection({
  history,
  isLoading,
  error,
  classificationFilter,
  evaluationFilter,
  searchQuery,
  onChangeClassification,
  onChangeEvaluation,
  onChangeSearch,
  onChangePage,
  onLoadMore,
}: HistorySectionProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const records = history?.records ?? [];
  const totalCount = history?.totalCount ?? 0;
  const page = history?.page ?? 1;
  const totalPages = history?.totalPages ?? 1;
  const pageSize = history?.pageSize ?? 30;

  const copyHash = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  return (
    <section id="history" aria-labelledby="history-heading" className="space-y-4">
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="history-heading" className="text-lg font-bold tracking-tight text-[#EDF1F7]">
            Verified History Ledger (Latest {pageSize} Records)
          </h2>
          <p className="text-xs text-slate-400">
            Chronological stored results paired with locked High-Weighted evaluations and verified TRON block hashes.
          </p>
        </div>
        <span className="font-mono text-xs text-slate-400 trx-tabular" data-testid="history-total-count">
          Showing {records.length} of {totalCount} verified {history?.timeframe ?? '1M'} records
        </span>
      </div>

      <div className="trx-surface rounded-2xl p-4 sm:p-5 space-y-4">
        {/* Search & Filter Controls */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <label htmlFor="history-search-input" className="sr-only">
              Search period number, TRON block number, or block hash
            </label>
            <input
              id="history-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => onChangeSearch(e.target.value)}
              placeholder="Search period, block #, or hash…"
              className="min-h-[40px] w-full rounded-xl border border-slate-400/15 bg-[#0E131D] pl-9 pr-3 text-xs text-[#EDF1F7] placeholder:text-slate-500 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* BIG / SMALL filter */}
            <div
              role="group"
              aria-label="Filter by BIG or SMALL"
              className="inline-flex items-center gap-1 rounded-xl border border-slate-400/15 bg-[#0E131D] p-1"
            >
              {(['ALL', 'BIG', 'SMALL'] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => onChangeClassification(opt)}
                  aria-pressed={classificationFilter === opt}
                  className={`min-h-[34px] whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors ${
                    classificationFilter === opt
                      ? 'bg-[#38BDF8] text-[#06101B]'
                      : 'text-slate-400 hover:text-[#EDF1F7]'
                  }`}
                >
                  {opt}
                </button>
              ))}
            </div>

            {/* Evaluation filter */}
            <div
              role="group"
              aria-label="Filter by evaluation status"
              className="inline-flex items-center gap-1 rounded-xl border border-slate-400/15 bg-[#0E131D] p-1"
            >
              {(['ALL', 'WIN', 'LOSS', 'PENDING'] as const).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => onChangeEvaluation(opt)}
                  aria-pressed={evaluationFilter === opt}
                  className={`min-h-[34px] whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                    evaluationFilter === opt
                      ? 'bg-[#818CF8] text-[#060913]'
                      : 'text-slate-400 hover:text-[#EDF1F7]'
                  }`}
                >
                  {opt}
                </button>
              ))}
            </div>
          </div>
        </div>

        {error && (
          <p className="rounded-xl border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3.5 py-2 text-xs text-[#F43F5E]">
            {error}
          </p>
        )}

        {isLoading && records.length === 0 ? (
          <div className="space-y-2 py-4" aria-busy="true">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="h-11 animate-pulse rounded-lg bg-slate-800/60" />
            ))}
          </div>
        ) : records.length === 0 ? (
          <div className="py-10 text-center">
            <p className="text-sm font-medium text-[#EDF1F7]">No matching historical records</p>
            <p className="mt-1 text-xs text-slate-400">
              Try clearing your search filter or wait for the next verified settlement.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs" data-testid="history-table">
                <thead>
                  <tr className="border-b border-slate-400/15 text-[11px] font-semibold text-slate-400">
                    <th className="py-2.5 pr-3">Period</th>
                    <th className="py-2.5 px-3">Actual Result</th>
                    <th className="py-2.5 px-3">Previous Output</th>
                    <th className="py-2.5 px-3">Evaluation</th>
                    <th className="py-2.5 px-3">TRON Block &amp; Hash</th>
                    <th className="py-2.5 px-3">Verification</th>
                    <th className="py-2.5 pl-3 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-400/10 font-mono trx-tabular">
                  {records.map((rec) => {
                    const hashToCopy = rec.tronFullBlockId ?? rec.blockId;
                    return (
                      <tr
                        key={`${rec.timeframe}-${rec.issueNumber}`}
                        className="hover:bg-slate-800/35 transition-colors"
                      >
                        <td className="py-2.5 pr-3 font-medium text-[#EDF1F7]">
                          {rec.issueNumber}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="inline-flex items-center gap-2">
                            <span
                              className={`inline-flex h-6 w-6 items-center justify-center rounded-md font-bold ${
                                rec.classification === 'BIG'
                                  ? 'bg-[#10B981]/18 text-[#10B981]'
                                  : 'bg-[#F43F5E]/18 text-[#F43F5E]'
                              }`}
                            >
                              {rec.number}
                            </span>
                            <span
                              className={`font-semibold ${
                                rec.classification === 'BIG' ? 'text-[#10B981]' : 'text-[#F43F5E]'
                              }`}
                            >
                              {rec.classification}
                            </span>
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-300">
                          {rec.predictedOutput ? (
                            <span>
                              <strong
                                className={
                                  rec.predictedOutput === 'BIG'
                                    ? 'text-[#10B981]'
                                    : 'text-[#F43F5E]'
                                }
                              >
                                {rec.predictedOutput}
                              </strong>
                              {rec.predictedConfidence !== null && (
                                <span className="ml-1.5 text-[11px] text-slate-500">
                                  {rec.predictedConfidence}%
                                </span>
                              )}
                            </span>
                          ) : (
                            <span className="text-slate-500">Historical</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          {rec.evaluationStatus === 'WIN' ? (
                            <span className="font-bold text-[#10B981]">WIN</span>
                          ) : rec.evaluationStatus === 'LOSS' ? (
                            <span className="font-bold text-[#F43F5E]">LOSS</span>
                          ) : rec.evaluationStatus === 'PENDING' ? (
                            <span className="font-semibold text-[#F59E0B]">PENDING</span>
                          ) : (
                            <span className="text-slate-500">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2">
                            <span className="text-slate-200">#{rec.blockNumber.toLocaleString()}</span>
                            <span className="text-slate-500">…{hashToCopy.slice(-8)}</span>
                            <button
                              type="button"
                              onClick={() => void copyHash(hashToCopy, `blk-${rec.issueNumber}`)}
                              aria-label={`Copy TRON block hash for period ${rec.issueNumber}`}
                              className="text-slate-500 hover:text-[#38BDF8] transition-colors"
                            >
                              {copiedId === `blk-${rec.issueNumber}` ? (
                                <Check className="h-3.5 w-3.5 text-[#10B981]" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                          {rec.tronPrimaryTxId && (
                            <p className="mt-0.5 text-[10px] text-slate-500">
                              tx {rec.tronPrimaryTxId.slice(0, 10)}…{rec.tronPrimaryTxId.slice(-6)} ({rec.tronTxCount} txs)
                            </p>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={`font-semibold ${tronStateColor(rec.tronVerificationState)}`}>
                            {rec.tronVerificationState}
                          </span>
                          <p className="text-[10px] text-slate-500">
                            {rec.verificationStatus === 'OFFICIAL_SETTLED' ? 'Official' : 'TRON Direct'}
                          </p>
                        </td>
                        <td className="py-2.5 pl-3 text-right text-slate-400">
                          {formatTs(rec.blockTimestamp)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards (360px / 390px friendly, zero horizontal scroll) */}
            <div className="space-y-2.5 md:hidden" data-testid="history-mobile-list">
              {records.map((rec) => {
                const hashToCopy = rec.tronFullBlockId ?? rec.blockId;
                return (
                  <div
                    key={`${rec.timeframe}-${rec.issueNumber}`}
                    className="trx-surface-subtle rounded-xl p-3.5 space-y-2 font-mono text-xs trx-tabular"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#EDF1F7] truncate">
                        {rec.issueNumber}
                      </span>
                      <span className="shrink-0 text-[11px] text-slate-400">
                        {formatTs(rec.blockTimestamp)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-lg font-bold ${
                            rec.classification === 'BIG'
                              ? 'bg-[#10B981]/18 text-[#10B981]'
                              : 'bg-[#F43F5E]/18 text-[#F43F5E]'
                          }`}
                        >
                          {rec.number}
                        </span>
                        <span
                          className={`font-bold ${
                            rec.classification === 'BIG' ? 'text-[#10B981]' : 'text-[#F43F5E]'
                          }`}
                        >
                          {rec.classification}
                        </span>
                      </div>

                      <div className="text-right">
                        {rec.predictedOutput ? (
                          <span className="text-slate-400">
                            Pred {rec.predictedOutput}{' '}
                            <strong
                              className={
                                rec.evaluationStatus === 'WIN'
                                  ? 'text-[#10B981]'
                                  : rec.evaluationStatus === 'LOSS'
                                    ? 'text-[#F43F5E]'
                                    : 'text-[#F59E0B]'
                              }
                            >
                              {rec.evaluationStatus}
                            </strong>
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-500">Historical</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-slate-400/10 pt-2 text-[11px]">
                      <span className="truncate text-slate-400">
                        Blk #{rec.blockNumber.toLocaleString()} · …{hashToCopy.slice(-8)}
                      </span>
                      <span className={`shrink-0 font-semibold ${tronStateColor(rec.tronVerificationState)}`}>
                        {rec.tronVerificationState}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination & Load More */}
            <div className="flex flex-col gap-3 border-t border-slate-400/12 pt-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2 text-xs text-slate-400 font-mono trx-tabular">
                <span>
                  Page {page} of {totalPages}
                </span>
                {records.length < totalCount && pageSize < 100 && (
                  <button
                    type="button"
                    onClick={onLoadMore}
                    className="ml-2 min-h-[34px] rounded-lg border border-slate-400/20 bg-[#161C2C] px-3 text-xs font-medium text-[#38BDF8] hover:border-[#38BDF8]/50 transition-colors"
                  >
                    Load +30
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onChangePage(page - 1)}
                  disabled={page <= 1}
                  aria-label="Previous history page"
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-400/15 bg-[#0E131D] px-3 text-xs font-medium text-slate-300 hover:border-slate-400/35 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangePage(page + 1)}
                  disabled={page >= totalPages}
                  aria-label="Next history page"
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-400/15 bg-[#0E131D] px-3 text-xs font-medium text-slate-300 hover:border-slate-400/35 disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
