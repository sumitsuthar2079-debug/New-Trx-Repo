import { RefreshCw } from 'lucide-react';
import type { ConnectionState } from '../../shared/types.ts';

interface HeaderProps {
  connectionState: ConnectionState;
  lastSuccessfulSyncMs: number | null;
  lastProcessedPeriodId: string | null;
  isSyncing: boolean;
  onSyncNow: () => void;
}

const CONNECTION_META: Record<
  ConnectionState,
  { label: string; textClass: string; dotClass: string }
> = {
  LIVE: {
    label: 'LIVE',
    textClass: 'text-[#10B981]',
    dotClass: 'bg-[#10B981]',
  },
  STALE: {
    label: 'STALE',
    textClass: 'text-[#F59E0B]',
    dotClass: 'bg-[#F59E0B]',
  },
  DISCONNECTED: {
    label: 'DISCONNECTED',
    textClass: 'text-[#F43F5E]',
    dotClass: 'bg-[#F43F5E]',
  },
  RECOVERING: {
    label: 'RECOVERING',
    textClass: 'text-[#38BDF8]',
    dotClass: 'bg-[#38BDF8]',
  },
  CONNECTING: {
    label: 'CONNECTING',
    textClass: 'text-[#38BDF8]',
    dotClass: 'bg-[#38BDF8]',
  },
};

function formatSyncTime(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function Header({
  connectionState,
  lastSuccessfulSyncMs,
  lastProcessedPeriodId,
  isSyncing,
  onSyncNow,
}: HeaderProps) {
  const status = CONNECTION_META[connectionState];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-400/12 bg-[#0B0E14]/92 backdrop-blur-md">
      <div className="mx-auto flex h-13 max-w-[1320px] items-center justify-between gap-4 px-4 sm:h-15 sm:gap-8 sm:px-6">
        {/* Zone 1: Single-Line Brand Wordmark */}
        <a
          href="#overview"
          className="shrink-0 whitespace-nowrap font-[family-name:var(--font-display)] text-base font-bold tracking-tight text-[#EDF1F7] sm:text-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded"
        >
          TRX Analytics
        </a>

        {/* Zone 2: Clean 5-Link Single-Line Desktop Nav */}
        <nav
          aria-label="Primary"
          className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400"
        >
          <a
            href="#overview"
            className="shrink-0 whitespace-nowrap hover:text-[#EDF1F7] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded"
          >
            Overview
          </a>
          <a
            href="#analysis"
            className="shrink-0 whitespace-nowrap hover:text-[#EDF1F7] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded"
          >
            Analysis
          </a>
          <a
            href="#charts"
            className="shrink-0 whitespace-nowrap hover:text-[#EDF1F7] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded"
          >
            Charts
          </a>
          <a
            href="#history"
            className="shrink-0 whitespace-nowrap hover:text-[#EDF1F7] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded"
          >
            History
          </a>
          <a
            href="#blockchain"
            className="shrink-0 whitespace-nowrap hover:text-[#EDF1F7] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] rounded"
          >
            TRON Chain
          </a>
        </nav>

        {/* Zone 3: Real Connection Status + Last Update/Period + Sync Action */}
        <div className="flex shrink-0 items-center gap-3 sm:gap-4">
          <div
            className="flex items-center gap-1.5 font-mono text-xs trx-tabular"
            aria-live="polite"
            data-testid="connection-status"
            data-connection-state={connectionState}
          >
            <span className={`h-2 w-2 shrink-0 rounded-full ${status.dotClass}`} aria-hidden="true" />
            <span className={`font-semibold whitespace-nowrap ${status.textClass}`}>
              {status.label}
            </span>
            <span className="hidden lg:inline text-slate-500">
              · {formatSyncTime(lastSuccessfulSyncMs)}
            </span>
            {lastProcessedPeriodId && (
              <span className="hidden xl:inline text-slate-500">
                · #{lastProcessedPeriodId.slice(-3)}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onSyncNow}
            disabled={isSyncing}
            aria-label="Synchronize live TRX data"
            className="inline-flex min-h-[38px] shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#38BDF8] px-3.5 py-1.5 text-xs font-semibold text-[#06101B] transition-colors duration-150 hover:bg-[#7DD3FC] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B0E14]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{isSyncing ? 'Syncing' : 'Sync Now'}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
