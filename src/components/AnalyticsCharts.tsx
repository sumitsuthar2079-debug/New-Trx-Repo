import { useState } from 'react';
import type {
  ChartAnalytics,
  ConnectionState,
  HighWeightedAnalysisPayload,
  SequencePoint,
} from '../../shared/types.ts';
import type { ChartWindowOption } from '../hooks/useTrxDashboard.ts';

interface AnalyticsChartsProps {
  charts: ChartAnalytics | null;
  analysis: HighWeightedAnalysisPayload | null;
  chartWindow: ChartWindowOption;
  onChangeWindow: (win: ChartWindowOption) => void;
  isLoading: boolean;
  error?: string | null;
  connectionState?: ConnectionState;
  lastSuccessfulSyncMs?: number | null;
}

const WINDOW_OPTIONS: Array<{ value: ChartWindowOption; label: string }> = [
  { value: '10', label: 'Last 10' },
  { value: '30', label: 'Last 30' },
  { value: '100', label: 'Last 100' },
  { value: 'all', label: 'All Stored' },
];

const SVG_WIDTH = 420;
const SVG_HEIGHT = 175;
const SVG_PAD_LEFT = 36;
const SVG_PAD_RIGHT = 10;
const SVG_PAD_TOP = 14;
const SVG_INNER_HEIGHT = 142;

function formatClockTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function buildSvgCoords(values: number[]): Array<{ x: number; y: number }> {
  if (values.length === 0) return [];
  const innerW = SVG_WIDTH - SVG_PAD_LEFT - SVG_PAD_RIGHT;
  return values.map((val, idx) => {
    const x =
      values.length === 1
        ? SVG_PAD_LEFT + innerW / 2
        : SVG_PAD_LEFT + (idx / (values.length - 1)) * innerW;
    const clamped = Math.max(0, Math.min(100, val));
    const y = SVG_PAD_TOP + ((100 - clamped) / 100) * SVG_INNER_HEIGHT;
    return { x, y };
  });
}

function coordsToPolyline(coords: Array<{ x: number; y: number }>): string {
  return coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
}

export function AnalyticsCharts({
  charts,
  analysis,
  chartWindow,
  onChangeWindow,
  isLoading,
  error = null,
  connectionState = 'LIVE',
  lastSuccessfulSyncMs = null,
}: AnalyticsChartsProps) {
  const [selectedPoint, setSelectedPoint] = useState<SequencePoint | null>(null);
  const sequence = charts?.sequence ?? [];
  const activePoint =
    selectedPoint && sequence.some((p) => p.issueNumber === selectedPoint.issueNumber)
      ? selectedPoint
      : sequence.length > 0
        ? sequence[sequence.length - 1]
        : null;

  const isFeedFrozen = connectionState === 'DISCONNECTED' || connectionState === 'STALE';
  const rolling = charts?.rollingTrend ?? [];
  const maxDigitCount = Math.max(
    1,
    ...(charts?.digitDistribution.map((d) => d.count) ?? [1]),
  );

  return (
    <section id="charts" aria-labelledby="charts-heading" className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 id="charts-heading" className="text-lg font-bold tracking-tight text-[#EDF1F7]">
            Statistical Charts &amp; Trend Visualizations
          </h2>
          <p className="font-mono text-xs text-slate-400 trx-tabular" data-testid="chart-sample-size">
            {charts?.timeframe ?? '1M'} · {charts?.sampleSize ?? 0} verified periods in chart window · Canonical DB
            {isFeedFrozen && (
              <span className="ml-2 text-[#F59E0B]" data-testid="chart-frozen-status">
                · Frozen ({connectionState}
                {lastSuccessfulSyncMs ? ` · Last sync ${formatClockTime(lastSuccessfulSyncMs)}` : ''})
              </span>
            )}
          </p>
        </div>

        <div
          role="group"
          aria-label="Chart sample window"
          className="grid grid-cols-4 gap-1 rounded-xl border border-slate-400/15 bg-[#111622] p-1 sm:inline-flex sm:w-auto"
        >
          {WINDOW_OPTIONS.map((opt) => {
            const active = chartWindow === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChangeWindow(opt.value)}
                aria-pressed={active}
                className={`min-h-[36px] whitespace-nowrap rounded-lg px-3 py-1 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] ${
                  active
                    ? 'bg-[#38BDF8] text-[#06101B]'
                    : 'text-slate-400 hover:bg-slate-800/70 hover:text-[#EDF1F7]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {isLoading && !charts ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-busy="true">
          <div className="trx-surface h-64 animate-pulse rounded-2xl" />
          <div className="trx-surface h-64 animate-pulse rounded-2xl" />
          <div className="trx-surface h-64 animate-pulse rounded-2xl" />
          <div className="trx-surface h-64 animate-pulse rounded-2xl" />
        </div>
      ) : error && (!charts || charts.sampleSize === 0) ? (
        <div className="trx-surface rounded-2xl p-8 text-center" data-testid="chart-error-state">
          <p className="text-sm font-semibold text-[#F43F5E]">Unable to load verified chart data</p>
          <p className="mt-1 font-mono text-xs text-slate-400">{error}</p>
        </div>
      ) : !charts || charts.sampleSize === 0 ? (
        <div className="trx-surface rounded-2xl p-8 text-center" data-testid="chart-empty-state">
          <p className="text-sm font-semibold text-[#EDF1F7]">
            {isFeedFrozen
              ? `Live Chart paused — official API ${connectionState}`
              : 'No verified chart data available yet'}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {isFeedFrozen
              ? 'Zero fabricated or approximate points are rendered while the official TRX WinGo API is unavailable. Charts populate strictly from validated database records.'
              : 'Charts populate automatically from verified settled records stored in the canonical database.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Chart 1: BIG vs SMALL Distribution & Continuity Metrics */}
          <div className="trx-surface rounded-2xl p-5 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#EDF1F7]">
                  BIG vs SMALL Distribution
                </h3>
                <span className="font-mono text-xs text-slate-400 trx-tabular">
                  N = {charts.sampleSize}
                </span>
              </div>

              <div className="flex items-baseline justify-between font-mono trx-tabular">
                <div>
                  <span className="text-xs text-slate-400">BIG (5–9)</span>
                  <p className="text-2xl font-bold text-[#10B981]">
                    {charts.bigPercentage}%{' '}
                    <span className="text-xs font-normal text-slate-500">({charts.bigCount})</span>
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-xs text-slate-400">SMALL (0–4)</span>
                  <p className="text-2xl font-bold text-[#F43F5E]">
                    {charts.smallPercentage}%{' '}
                    <span className="text-xs font-normal text-slate-500">({charts.smallCount})</span>
                  </p>
                </div>
              </div>

              <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-900">
                <div
                  className="bg-[#10B981] transition-all duration-300"
                  style={{ width: `${charts.bigPercentage}%` }}
                />
                <div
                  className="bg-[#F43F5E] transition-all duration-300"
                  style={{ width: `${charts.smallPercentage}%` }}
                />
              </div>

              <div className="grid grid-cols-3 gap-3 border-t border-slate-400/12 pt-3.5 font-mono text-xs trx-tabular">
                <div>
                  <p className="text-[11px] text-slate-500">Current Streak</p>
                  <p className="mt-0.5 font-semibold text-[#EDF1F7]">
                    {charts.currentStreak.classification
                      ? `${charts.currentStreak.length}× ${charts.currentStreak.classification}`
                      : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">Continuity</p>
                  <p className="mt-0.5 font-semibold text-[#38BDF8]">{charts.continuityRatePct}%</p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">Alternation</p>
                  <p className="mt-0.5 font-semibold text-[#818CF8]">{charts.alternationRatePct}%</p>
                </div>
              </div>
            </div>

            {/* Interactive Recent Sequence Strip (Latest 30 Chronological Canonical Records) */}
            <div className="border-t border-slate-400/12 pt-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-400 font-mono trx-tabular">
                <span>Recent Sequence (latest {Math.min(30, sequence.length)} · tap to inspect)</span>
                {activePoint && (
                  <span className="text-slate-200" data-testid="chart-active-point">
                    #{activePoint.issueNumber} → {activePoint.number} ({activePoint.classification}) ·{' '}
                    {formatClockTime(activePoint.blockTimestamp)} ·{' '}
                    {activePoint.verificationStatus === 'OFFICIAL_SETTLED' ? 'VERIFIED' : activePoint.verificationStatus}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5" data-testid="chart-sequence-strip">
                {sequence.slice(-30).map((pt) => {
                  const isSelected = activePoint?.issueNumber === pt.issueNumber;
                  return (
                    <button
                      key={pt.issueNumber}
                      type="button"
                      onClick={() => setSelectedPoint(pt)}
                      data-period={pt.issueNumber}
                      aria-label={`Period ${pt.issueNumber}, digit ${pt.number}, ${pt.classification}`}
                      title={`Period ${pt.issueNumber} | Digit ${pt.number} (${pt.classification}) | ${formatClockTime(pt.blockTimestamp)} | ${pt.verificationStatus}`}
                      className={`flex h-7 w-7 items-center justify-center rounded-md font-mono text-xs font-bold transition-transform hover:scale-105 trx-tabular ${
                        pt.classification === 'BIG'
                          ? 'bg-[#10B981]/18 text-[#10B981] border border-[#10B981]/35'
                          : 'bg-[#F43F5E]/18 text-[#F43F5E] border border-[#F43F5E]/35'
                      } ${isSelected ? 'ring-2 ring-[#38BDF8]' : ''}`}
                    >
                      {pt.number}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Chart 2: Rolling BIG % Trend Chart (5 / 10 / 20 Window SVG) */}
          <div className="trx-surface rounded-2xl p-5 flex flex-col justify-between gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#EDF1F7]">Rolling BIG % Trend</h3>
              <div className="flex items-center gap-3 font-mono text-[11px] text-slate-400">
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#38BDF8]" />
                  5P
                </span>
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#818CF8]" />
                  10P
                </span>
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-slate-400" />
                  20P
                </span>
              </div>
            </div>

            <div className="w-full overflow-hidden">
              <svg
                viewBox="0 0 420 175"
                className="h-[175px] w-full"
                role="img"
                aria-label="Rolling BIG percentage trend line chart"
              >
                {/* Horizontal gridlines at 100%, 75%, 50%, 25%, 0% */}
                {[0, 25, 50, 75, 100].map((pct) => {
                  const y = 14 + ((100 - pct) / 100) * 142;
                  return (
                    <g key={pct}>
                      <line
                        x1="34"
                        x2="410"
                        y1={y}
                        y2={y}
                        stroke={pct === 50 ? 'rgba(148,163,184,0.32)' : 'rgba(148,163,184,0.1)'}
                        strokeDasharray={pct === 50 ? '4 4' : undefined}
                        strokeWidth="1"
                      />
                      <text
                        x="28"
                        y={y + 3.5}
                        textAnchor="end"
                        fill="#64748B"
                        fontSize="9"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {pct}%
                      </text>
                    </g>
                  );
                })}

                {/* 20-period baseline */}
                <polyline
                  fill="none"
                  stroke="#94A3B8"
                  strokeWidth="1.4"
                  strokeOpacity="0.65"
                  points={coordsToPolyline(buildSvgCoords(rolling.map((r) => r.rolling20BigPct)))}
                />
                {/* 10-period rolling */}
                <polyline
                  fill="none"
                  stroke="#818CF8"
                  strokeWidth="2"
                  points={coordsToPolyline(buildSvgCoords(rolling.map((r) => r.rolling10BigPct)))}
                />
                {/* 5-period fast rolling */}
                <polyline
                  fill="none"
                  stroke="#38BDF8"
                  strokeWidth="2.2"
                  points={coordsToPolyline(buildSvgCoords(rolling.map((r) => r.rolling5BigPct)))}
                />
                {/* Visible data markers per completed period (ensures visibility even for 1..30 points) */}
                <g data-testid="chart-trend-points">
                  {buildSvgCoords(rolling.map((r) => r.rolling5BigPct)).map((coord, idx) => {
                    const pt = sequence[idx];
                    if (!pt) return null;
                    const isSelected = activePoint?.issueNumber === pt.issueNumber;
                    return (
                      <circle
                        key={pt.issueNumber}
                        cx={coord.x}
                        cy={coord.y}
                        r={isSelected ? 4 : 2.5}
                        fill={pt.classification === 'BIG' ? '#10B981' : '#F43F5E'}
                        stroke="#0B0E14"
                        strokeWidth="1"
                        className="cursor-pointer"
                        onClick={() => setSelectedPoint(pt)}
                      >
                        <title>
                          {`#${pt.issueNumber} → ${pt.number} (${pt.classification}) · 5P BIG ${rolling[idx]?.rolling5BigPct ?? 0}%`}
                        </title>
                      </circle>
                    );
                  })}
                </g>
              </svg>
            </div>

            <div className="flex items-center justify-between border-t border-slate-400/12 pt-3 font-mono text-[11px] text-slate-400 trx-tabular">
              <span>Oldest #{rolling[0]?.shortPeriod ?? '—'}</span>
              <span>
                Latest 5P: <strong className="text-[#38BDF8]">{rolling[rolling.length - 1]?.rolling5BigPct ?? 0}%</strong>
                {' · '}
                10P: <strong className="text-[#818CF8]">{rolling[rolling.length - 1]?.rolling10BigPct ?? 0}%</strong>
              </span>
              <span>Newest #{rolling[rolling.length - 1]?.shortPeriod ?? '—'}</span>
            </div>
          </div>

          {/* Chart 3: Weighted Factor Contribution Comparison */}
          <div className="trx-surface rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#EDF1F7]">
                High-Weighted Factor Pull (BIG vs SMALL)
              </h3>
              <span className="font-mono text-xs text-[#38BDF8] trx-tabular">
                {analysis?.confidence !== null && analysis?.confidence !== undefined
                  ? `Conf ${analysis.confidence}%`
                  : 'Waiting'}
              </span>
            </div>

            {analysis && analysis.factors.length > 0 ? (
              <div className="space-y-3">
                {analysis.factors.map((f) => (
                  <div key={f.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="truncate text-slate-300">{f.name}</span>
                      <span className="shrink-0 font-mono text-[11px] text-slate-400 trx-tabular">
                        <span className="text-[#10B981]">{f.bigScore}%</span>
                        {' / '}
                        <span className="text-[#F43F5E]">{f.smallScore}%</span>
                      </span>
                    </div>
                    <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-900">
                      <div className="bg-[#10B981]/85" style={{ width: `${f.bigScore}%` }} />
                      <div className="bg-[#F43F5E]/85" style={{ width: `${f.smallScore}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-8 text-center text-xs text-slate-500">
                Requires {analysis?.minRequiredSample ?? 12}+ verified records to plot weighted factor pull.
              </p>
            )}
          </div>

          {/* Chart 4: Digit Frequency (0-9) & Longest Streaks */}
          <div className="trx-surface rounded-2xl p-5 flex flex-col justify-between gap-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#EDF1F7]">
                Digit Frequency (0–9)
              </h3>
              <span className="font-mono text-xs text-slate-400 trx-tabular">
                Max Run: {charts.longestBigStreak}B / {charts.longestSmallStreak}S
              </span>
            </div>

            <div
              className="grid grid-cols-10 items-end gap-1.5 pt-2"
              style={{ height: '150px' }}
              data-testid="chart-digit-bars"
            >
              {charts.digitDistribution.map((d) => {
                const heightPct =
                  d.count === 0 ? 3 : Math.max(10, Math.round((d.count / maxDigitCount) * 100));
                const isBig = d.classification === 'BIG';
                return (
                  <div key={d.digit} className="flex h-full flex-col items-center justify-end gap-1">
                    <span className="font-mono text-[10px] text-slate-400 trx-tabular">
                      {d.count}
                    </span>
                    <div className="flex w-full flex-1 items-end justify-center">
                      <div
                        className={`w-full max-w-[26px] rounded-t-md transition-all duration-300 ${
                          d.count === 0
                            ? 'bg-slate-700/40'
                            : isBig
                              ? 'bg-[#10B981]/80'
                              : 'bg-[#F43F5E]/80'
                        }`}
                        style={{ height: `${heightPct}%` }}
                        title={`Digit ${d.digit} (${d.classification}): ${d.count} (${d.percentage}%)`}
                      />
                    </div>
                    <span
                      className={`font-mono text-xs font-semibold trx-tabular ${
                        isBig ? 'text-[#10B981]' : 'text-[#F43F5E]'
                      }`}
                    >
                      {d.digit}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between border-t border-slate-400/12 pt-3 font-mono text-[11px] text-slate-400 trx-tabular">
              <span className="text-[#F43F5E]">0–4 SMALL</span>
              <span>Streak buckets: {charts.streakDistribution.length}</span>
              <span className="text-[#10B981]">5–9 BIG</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
