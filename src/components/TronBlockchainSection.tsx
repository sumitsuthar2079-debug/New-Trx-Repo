import { useState } from 'react';
import { Blocks, Check, ChevronDown, ChevronUp, Copy } from 'lucide-react';
import type { BlockchainPayload } from '../hooks/useTrxDashboard.ts';
import type { TronVerificationState } from '../../shared/types.ts';

interface TronBlockchainSectionProps {
  blockchain: BlockchainPayload | null;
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

function stateTextClass(state: TronVerificationState): string {
  switch (state) {
    case 'VERIFIED':
      return 'text-[#10B981]';
    case 'PENDING':
      return 'text-[#F59E0B]';
    case 'MISMATCH':
    case 'FAILED':
    case 'UNAVAILABLE':
      return 'text-[#F43F5E]';
  }
}

export function TronBlockchainSection({ blockchain }: TronBlockchainSectionProps) {
  const [expandedBlock, setExpandedBlock] = useState<number | null>(null);
  const [showHeadTxs, setShowHeadTxs] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const head = blockchain?.head ?? null;
  const blocks = blockchain?.blocks ?? [];

  const handleCopy = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <section id="blockchain" aria-labelledby="blockchain-heading" className="space-y-4">
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="blockchain-heading" className="text-lg font-bold tracking-tight text-[#EDF1F7]">
            TRON Mainnet Live Block &amp; Transaction Hash Tracker
          </h2>
          <p className="text-xs text-slate-400">
            Real-time TRON Mainnet block headers, timestamp-correlated period associations, and verified transaction hashes.
          </p>
        </div>
        <span className="font-mono text-xs text-slate-400 trx-tabular">
          Last verified: {formatTs(head?.lastSuccessfulVerificationMs ?? null)}
        </span>
      </div>

      {/* Live Head Block Summary */}
      <div className="trx-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#38BDF8]">
              <Blocks className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className="font-semibold text-[#EDF1F7]">TRON Mainnet Head Block</span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span
                  data-testid="tron-head-state"
                  className={`font-mono font-semibold ${stateTextClass(head?.verificationState ?? 'PENDING')}`}
                >
                  {head?.verificationState ?? 'PENDING'}
                </span>
              </div>
              <p
                data-testid="tron-latest-block-number"
                className="mt-1 font-mono text-2xl font-bold text-[#EDF1F7] trx-tabular"
              >
                {head?.latestBlockNumber ? `#${head.latestBlockNumber.toLocaleString()}` : 'Connecting…'}
              </p>
              {head?.latestBlockHash && (
                <div className="mt-1 flex items-center gap-2 font-mono text-xs text-slate-400">
                  <span className="truncate max-w-[240px] sm:max-w-[440px]" title={head.latestBlockHash}>
                    {head.latestBlockHash}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(head.latestBlockHash!, 'head-hash')}
                    aria-label="Copy latest TRON block hash"
                    className="shrink-0 text-slate-400 hover:text-[#38BDF8]"
                  >
                    {copiedKey === 'head-hash' ? (
                      <Check className="h-3.5 w-3.5 text-[#10B981]" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-slate-400/12 pt-3 font-mono text-xs trx-tabular lg:border-t-0 lg:pt-0">
            <div>
              <p className="text-[11px] text-slate-500">Block Time</p>
              <p className="mt-0.5 font-semibold text-[#EDF1F7]">
                {formatTs(head?.latestBlockTimestamp ?? null)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Block Txs</p>
              <p className="mt-0.5 font-semibold text-[#38BDF8]">
                {head?.latestTxCount ?? 0}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Missing Blks</p>
              <p className="mt-0.5 font-semibold text-slate-300">
                {head?.missingBlocksDetected ?? 0}
              </p>
            </div>
          </div>
        </div>

        {/* Latest Head Sample Transaction Hashes */}
        {head && head.latestSampleTxIds.length > 0 && (
          <div className="border-t border-slate-400/12 pt-3">
            <button
              type="button"
              onClick={() => setShowHeadTxs((v) => !v)}
              aria-expanded={showHeadTxs}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#38BDF8] hover:text-[#7DD3FC]"
            >
              <span>
                {showHeadTxs
                  ? 'Hide live head transaction hashes'
                  : `Inspect live head txIDs (${head.latestSampleTxIds.length} verified sample)`}
              </span>
              {showHeadTxs ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>

            {showHeadTxs && (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {head.latestSampleTxIds.map((txId) => (
                  <div
                    key={txId}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[#0E131D] px-3 py-2 font-mono text-[11px] text-slate-300 border border-slate-400/10"
                  >
                    <span className="truncate" title={txId}>
                      {txId}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(txId, `head-tx-${txId}`)}
                      aria-label={`Copy transaction hash ${txId}`}
                      className="shrink-0 text-slate-500 hover:text-[#38BDF8]"
                    >
                      {copiedKey === `head-tx-${txId}` ? (
                        <Check className="h-3.5 w-3.5 text-[#10B981]" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Period-Correlated TRON Blocks Stream */}
        <div className="border-t border-slate-400/12 pt-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#EDF1F7]">
              Period-Associated TRON Blocks
            </h3>
            <span className="font-mono text-[11px] text-slate-400 trx-tabular">
              Timestamp-correlated · No fixed 20-block assumption
            </span>
          </div>

          {blocks.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              Synchronizing TRON Mainnet blocks for period verification…
            </p>
          ) : (
            <div className="divide-y divide-slate-400/10">
              {blocks.slice(0, 8).map((blk) => {
                const isExpanded = expandedBlock === blk.blockNumber;
                return (
                  <div key={blk.blockNumber} className="py-3 first:pt-1 last:pb-0">
                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-0.5 font-mono trx-tabular">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                          <span className="font-bold text-[#EDF1F7]">
                            Block #{blk.blockNumber.toLocaleString()}
                          </span>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className={`font-semibold ${stateTextClass(blk.verificationState)}`}>
                            {blk.verificationState}
                          </span>
                          {blk.associatedPeriodId && (
                            <>
                              <span className="text-slate-600" aria-hidden="true">·</span>
                              <span className="text-[#38BDF8]">
                                {blk.timeframe ?? ''} Period {blk.associatedPeriodId}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-400">
                          <span>Hash …{blk.hashTail}</span>
                          <span aria-hidden="true">·</span>
                          <span>{blk.txCount} txs</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatTs(blk.blockTimestamp)}</span>
                          {blk.correlationDeltaMs !== null && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Δ{(blk.correlationDeltaMs / 1000).toFixed(1)}s</span>
                            </>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedBlock(isExpanded ? null : blk.blockNumber)
                        }
                        aria-expanded={isExpanded}
                        data-testid={`inspect-tx-btn-${blk.blockNumber}`}
                        className="inline-flex min-h-[36px] shrink-0 items-center justify-center gap-1.5 self-start rounded-lg border border-slate-400/18 bg-[#161C2C] px-3 text-xs font-medium text-slate-200 hover:border-[#38BDF8]/50 hover:text-[#38BDF8] sm:self-auto"
                      >
                        <span>{isExpanded ? 'Hide txIDs' : 'Inspect txIDs'}</span>
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="mt-3 rounded-xl border border-slate-400/12 bg-[#0E131D] p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400 trx-tabular">
                          <span className="break-all">Full Block Hash: {blk.fullBlockId}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(blk.fullBlockId, `blk-full-${blk.blockNumber}`)}
                            className="inline-flex items-center gap-1 text-[#38BDF8] hover:underline"
                          >
                            {copiedKey === `blk-full-${blk.blockNumber}` ? 'Copied' : 'Copy Hash'}
                          </button>
                        </div>

                        {blk.sampleTxIds.length === 0 ? (
                          <p className="text-xs text-slate-500">
                            No transaction hashes recorded in cache for this block yet.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {blk.sampleTxIds.map((txId) => (
                              <div
                                key={txId}
                                className="flex items-center justify-between gap-2 rounded-lg bg-[#161C2C]/80 px-2.5 py-1.5 font-mono text-[11px] text-slate-200"
                              >
                                <span className="truncate" title={txId}>
                                  {txId}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void handleCopy(txId, `tx-${txId}`)}
                                  aria-label={`Copy transaction ID ${txId}`}
                                  className="shrink-0 text-slate-500 hover:text-[#38BDF8]"
                                >
                                  {copiedKey === `tx-${txId}` ? (
                                    <Check className="h-3 w-3 text-[#10B981]" aria-hidden="true" />
                                  ) : (
                                    <Copy className="h-3 w-3" aria-hidden="true" />
                                  )}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
