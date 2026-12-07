import { Activity, TrendingUp } from 'lucide-react';
import type { HighWeightedAnalysisPayload } from '../../shared/types.ts';

interface HighWeightedAnalysisPanelProps {
  analysis: HighWeightedAnalysisPayload | null;
}

const REGIME_LABELS: Record<HighWeightedAnalysisPayload['regimeLabel'], { label: string; color: string }> = {
  TRENDING_BIG: { label: 'Trending BIG', color: 'text-[#10B981]' },
  TRENDING_SMALL: { label: 'Trending SMALL', color: 'text-[#F43F5E]' },
  ALTERNATING: { label: 'Alternating Regime', color: 'text-[#818CF8]' },
  BALANCED: { label: 'Balanced Distribution', color: 'text-[#38BDF8]' },
  INSUFFICIENT: { label: 'Insufficient Sample', color: 'text-slate-400' },
};

export function HighWeightedAnalysisPanel({ analysis }: HighWeightedAnalysisPanelProps) {
  const factors = analysis?.factors ?? [];
  const observations = analysis?.observations ?? [];
  const regime = REGIME_LABELS[analysis?.regimeLabel ?? 'INSUFFICIENT'];

  return (
    <section id="analysis" aria-labelledby="analysis-heading" className="space-y-4">
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="analysis-heading" className="text-lg font-bold tracking-tight text-[#EDF1F7]">
            High-Weighted Calculation &amp; Pattern Analysis
          </h2>
          <p className="text-xs text-slate-400">
            Documented 6-factor statistical weighting and historical pattern transitions computed strictly from verified records.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-slate-400 trx-tabular">
          <span>{analysis?.dataWindowLabel ?? 'Loading window…'}</span>
          <span aria-hidden="true">·</span>
          <span className={`font-semibold ${regime.color}`}>{regime.label}</span>
        </div>
      </div>

      {/* Transparent 6-Factor High-Weighted Calculation Matrix */}
      <div className="trx-surface rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col gap-3 border-b border-slate-400/12 pb-4 md:flex-row md:items-center md:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#EDF1F7]">
              <Activity className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
              <span>Transparent Factor Weights ({analysis?.methodVersion ?? 'HWA-v2.0'})</span>
            </div>
            <p className="text-xs leading-relaxed text-slate-400">
              {analysis?.reasoningSummary ??
                'Evaluating recency frequency, Markov pattern transitions, streak behavior, regime continuity, trend divergence, and digit skew.'}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-5 font-mono text-xs trx-tabular">
            <div>
              <p className="text-[11px] text-slate-500">BIG Score</p>
              <p className="mt-0.5 text-base font-bold text-[#10B981]">
                {analysis?.bigWeightedScore !== null && analysis?.bigWeightedScore !== undefined
                  ? `${analysis.bigWeightedScore}%`
                  : '—'}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">SMALL Score</p>
              <p className="mt-0.5 text-base font-bold text-[#F43F5E]">
                {analysis?.smallWeightedScore !== null && analysis?.smallWeightedScore !== undefined
                  ? `${analysis.smallWeightedScore}%`
                  : '—'}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500">Spread</p>
              <p className="mt-0.5 text-base font-bold text-[#38BDF8]">
                {analysis?.scoreSpread !== null && analysis?.scoreSpread !== undefined
                  ? `${analysis.scoreSpread}pp`
                  : '—'}
              </p>
            </div>
          </div>
        </div>

        {/* Trend Change Notice */}
        {analysis && analysis.status === 'READY' && (
          <div className="flex items-start gap-2.5 rounded-xl bg-[#161C2C]/75 px-3.5 py-2.5 text-xs text-slate-300 border border-slate-400/10">
            <TrendingUp
              className={`mt-0.5 h-4 w-4 shrink-0 ${
                analysis.trendShiftDetected ? 'text-[#F59E0B]' : 'text-[#38BDF8]'
              }`}
              aria-hidden="true"
            />
            <div>
              <span className="font-semibold text-[#EDF1F7]">
                {analysis.trendShiftDetected ? 'Trend Shift Detected: ' : 'Trend Continuity: '}
              </span>
              <span className="text-slate-400">{analysis.trendShiftSummary}</span>
            </div>
          </div>
        )}

        {/* Factor List */}
        {factors.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-400">
            Minimum {analysis?.minRequiredSample ?? 12} verified records are required before weighted factor scores activate.
            Current verified sample: <strong className="font-mono text-slate-200">{analysis?.sampleSize ?? 0}</strong>.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2" data-testid="hwa-factors-grid">
            {factors.map((f) => {
              const favorsBig = f.bigScore >= f.smallScore;
              return (
                <div
                  key={f.id}
                  className="trx-surface-subtle rounded-xl p-4 space-y-2.5"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[#EDF1F7]">{f.name}</h3>
                    <span className="shrink-0 font-mono text-[11px] text-[#818CF8] trx-tabular">
                      Weight {Math.round(f.weight * 100)}%
                    </span>
                  </div>

                  <div className="flex items-center justify-between font-mono text-xs trx-tabular">
                    <span className={favorsBig ? 'font-semibold text-[#10B981]' : 'text-slate-400'}>
                      BIG {f.bigScore}% (+{f.weightedBigContribution})
                    </span>
                    <span className={!favorsBig ? 'font-semibold text-[#F43F5E]' : 'text-slate-400'}>
                      SMALL {f.smallScore}% (+{f.weightedSmallContribution})
                    </span>
                  </div>

                  <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-900">
                    <div className="bg-[#10B981]" style={{ width: `${f.bigScore}%` }} />
                    <div className="bg-[#F43F5E]" style={{ width: `${f.smallScore}%` }} />
                  </div>

                  <p className="text-[11px] leading-relaxed text-slate-400">
                    {f.evidenceSummary}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        {/* Historical Pattern Observations */}
        <div className="border-t border-slate-400/12 pt-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#EDF1F7]">
                Detected Historical Patterns &amp; Next-Period Transitions
              </h3>
              <p className="text-xs text-slate-400">
                Active trailing patterns matched against all stored historical occurrences.
              </p>
            </div>
            <span className="font-mono text-xs text-[#818CF8] trx-tabular" data-testid="active-pattern-summary">
              {analysis?.activePatternCount ?? 0} active now · {observations.length} tracked
            </span>
          </div>

          {observations.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500">
              Waiting for verified historical periods to evaluate sequence patterns.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {observations.slice(0, 9).map((obs) => (
                <div
                  key={obs.patternId}
                  className={`rounded-xl border p-3.5 transition-colors ${
                    obs.currentlyActive
                      ? 'border-[#818CF8]/45 bg-[#161C2C]/90'
                      : 'border-slate-400/10 bg-[#0E131D]/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="truncate text-xs font-semibold text-[#EDF1F7]">
                      {obs.patternName}
                    </h4>
                    <span
                      className={`shrink-0 font-mono text-[11px] font-medium ${
                        obs.currentlyActive ? 'text-[#38BDF8]' : 'text-slate-500'
                      }`}
                    >
                      {obs.currentlyActive ? 'Active Now' : obs.sequenceLabel}
                    </span>
                  </div>

                  <div className="mt-2.5 grid grid-cols-3 gap-2 font-mono text-xs trx-tabular">
                    <div>
                      <p className="text-[11px] text-slate-500">Seen</p>
                      <p className="mt-0.5 font-semibold text-[#EDF1F7]">{obs.occurrenceCount}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-slate-500">Next BIG</p>
                      <p className="mt-0.5 font-semibold text-[#10B981]">
                        {obs.sampleSize > 0 ? `${obs.followingBigPct}%` : '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-slate-500">Next SMALL</p>
                      <p className="mt-0.5 font-semibold text-[#F43F5E]">
                        {obs.sampleSize > 0 ? `${obs.followingSmallPct}%` : '—'}
                      </p>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between border-t border-slate-400/10 pt-2 font-mono text-[11px] text-slate-500 trx-tabular">
                    <span>Pattern {obs.sequenceLabel}</span>
                    <span>
                      Follow-up: {obs.sampleSize} ({obs.followingBigCount}B / {obs.followingSmallCount}S)
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
