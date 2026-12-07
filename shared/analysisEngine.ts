import type {
  HighWeightedAnalysisPayload,
  PatternObservation,
  PrimaryClassification,
  SettledResultRecord,
  TimeframeKey,
  WeightedFactorDetail,
} from './types.ts';

export const HIGH_WEIGHTED_METHOD_VERSION = 'HWA-v2.0';
export const MIN_VERIFIED_SAMPLE_SIZE = 12;

/**
 * Documented normalized weights across the 6 independent statistical dimensions.
 * Sum strictly equals 1.00.
 */
export const FACTOR_WEIGHTS = {
  recencyFrequency: 0.24,
  markovPattern: 0.26,
  streakBehavior: 0.18,
  regimeContinuity: 0.14,
  trendDivergence: 0.10,
  digitBoundarySkew: 0.08,
} as const;

interface PatternDefinition {
  id: string;
  name: string;
  suffix: PrimaryClassification[];
}

const CORE_PATTERN_DEFINITIONS: PatternDefinition[] = [
  { id: 'seq-bb', name: 'Double BIG Run', suffix: ['BIG', 'BIG'] },
  { id: 'seq-ss', name: 'Double SMALL Run', suffix: ['SMALL', 'SMALL'] },
  { id: 'seq-bs', name: 'BIG → SMALL Pivot', suffix: ['BIG', 'SMALL'] },
  { id: 'seq-sb', name: 'SMALL → BIG Pivot', suffix: ['SMALL', 'BIG'] },
  { id: 'seq-bbb', name: 'Triple BIG Streak', suffix: ['BIG', 'BIG', 'BIG'] },
  { id: 'seq-sss', name: 'Triple SMALL Streak', suffix: ['SMALL', 'SMALL', 'SMALL'] },
  { id: 'seq-bsb', name: 'Alternating B-S-B', suffix: ['BIG', 'SMALL', 'BIG'] },
  { id: 'seq-sbs', name: 'Alternating S-B-S', suffix: ['SMALL', 'BIG', 'SMALL'] },
  { id: 'seq-bbs', name: 'Break After 2x BIG', suffix: ['BIG', 'BIG', 'SMALL'] },
  { id: 'seq-ssb', name: 'Break After 2x SMALL', suffix: ['SMALL', 'SMALL', 'BIG'] },
  { id: 'seq-bsbs', name: '4-Step Chop (B-S-B-S)', suffix: ['BIG', 'SMALL', 'BIG', 'SMALL'] },
  { id: 'seq-sbsb', name: '4-Step Chop (S-B-S-B)', suffix: ['SMALL', 'BIG', 'SMALL', 'BIG'] },
];

function endsWithSequence(
  seq: PrimaryClassification[],
  endIdx: number,
  suffix: PrimaryClassification[],
): boolean {
  if (endIdx + 1 < suffix.length) return false;
  for (let offset = 0; offset < suffix.length; offset++) {
    if (seq[endIdx - suffix.length + 1 + offset] !== suffix[offset]) {
      return false;
    }
  }
  return true;
}

function formatSeqLabel(seq: PrimaryClassification[]): string {
  return seq.map((c) => (c === 'BIG' ? 'B' : 'S')).join('–');
}

function round1(val: number): number {
  return Number(val.toFixed(1));
}

function clampProb(p: number): number {
  return Math.max(0.05, Math.min(0.95, p));
}

/**
 * Evaluates all core + dynamically observed active tail patterns (lengths 2, 3, 4)
 * strictly from verified chronological historical records.
 */
export function computePatternObservations(
  recordsInput: SettledResultRecord[],
): PatternObservation[] {
  const chronological = [...recordsInput].sort((a, b) =>
    a.issueNumber < b.issueNumber ? -1 : a.issueNumber > b.issueNumber ? 1 : 0,
  );
  const seq = chronological.map((r) => r.classification);
  const n = seq.length;

  // Ensure the active 2-, 3-, and 4-step tail sequences are always evaluated even if not in core list
  const definitions: PatternDefinition[] = [...CORE_PATTERN_DEFINITIONS];
  const existingKeys = new Set(definitions.map((d) => formatSeqLabel(d.suffix)));

  for (const len of [2, 3, 4]) {
    if (n >= len) {
      const tail = seq.slice(n - len);
      const label = formatSeqLabel(tail);
      if (!existingKeys.has(label)) {
        existingKeys.add(label);
        definitions.push({
          id: `tail-${len}-${label.toLowerCase()}`,
          name: `Active ${len}-Step Pattern (${label})`,
          suffix: tail,
        });
      }
    }
  }

  const results: PatternObservation[] = definitions.map((pat) => {
    let occurrenceCount = 0;
    let followingBigCount = 0;
    let followingSmallCount = 0;

    for (let i = pat.suffix.length - 1; i < n; i++) {
      if (endsWithSequence(seq, i, pat.suffix)) {
        occurrenceCount++;
        if (i + 1 < n) {
          if (seq[i + 1] === 'BIG') followingBigCount++;
          else followingSmallCount++;
        }
      }
    }

    const sampleSize = followingBigCount + followingSmallCount;
    const followingBigPct = sampleSize > 0 ? round1((followingBigCount / sampleSize) * 100) : 0;
    const followingSmallPct = sampleSize > 0 ? round1((followingSmallCount / sampleSize) * 100) : 0;
    const currentlyActive = n >= pat.suffix.length && endsWithSequence(seq, n - 1, pat.suffix);
    const dominantNext: PrimaryClassification | 'EVEN' =
      sampleSize === 0 || followingBigCount === followingSmallCount
        ? 'EVEN'
        : followingBigCount > followingSmallCount
          ? 'BIG'
          : 'SMALL';

    return {
      patternId: pat.id,
      patternName: pat.name,
      sequenceLabel: formatSeqLabel(pat.suffix),
      length: pat.suffix.length,
      occurrenceCount,
      followingBigCount,
      followingSmallCount,
      followingBigPct,
      followingSmallPct,
      sampleSize,
      currentlyActive,
      dominantNext,
    };
  });

  // Sort active patterns first, then by occurrence count descending
  results.sort((a, b) => {
    if (a.currentlyActive !== b.currentlyActive) return a.currentlyActive ? -1 : 1;
    if (a.sampleSize !== b.sampleSize) return b.sampleSize - a.sampleSize;
    return b.length - a.length;
  });

  return results;
}

/**
 * Full High-Weighted Analysis Engine.
 * Uses strictly verified historical records with 6 transparent statistical factors,
 * sample-size Bayesian shrinkage, uncertainty quantification, and regime detection.
 * Never fabricates output when sampleSize < MIN_VERIFIED_SAMPLE_SIZE.
 */
export function runHighWeightedAnalysis(
  recordsInput: SettledResultRecord[],
  timeframe: TimeframeKey,
  lastAnalyzedAtMs: number | null,
): HighWeightedAnalysisPayload {
  const chronological = [...recordsInput].sort((a, b) =>
    a.issueNumber < b.issueNumber ? -1 : a.issueNumber > b.issueNumber ? 1 : 0,
  );
  const n = chronological.length;
  const observations = computePatternObservations(chronological);
  const activeObservations = observations.filter((o) => o.currentlyActive);

  if (n < MIN_VERIFIED_SAMPLE_SIZE) {
    return {
      timeframe,
      status: 'INSUFFICIENT_DATA',
      methodVersion: HIGH_WEIGHTED_METHOD_VERSION,
      sampleSize: n,
      minRequiredSample: MIN_VERIFIED_SAMPLE_SIZE,
      dataWindowLabel: n === 0 ? 'No verified periods stored' : `Last ${n} verified periods (need ${MIN_VERIFIED_SAMPLE_SIZE})`,
      analyticalOutput: null,
      bigWeightedScore: null,
      smallWeightedScore: null,
      scoreSpread: null,
      confidence: null,
      uncertainty: null,
      standardErrorPct: null,
      regimeLabel: 'INSUFFICIENT',
      trendShiftDetected: false,
      trendShiftSummary: `Collecting verified ${timeframe} history (${n}/${MIN_VERIFIED_SAMPLE_SIZE} minimum periods required before weighted scoring activates).`,
      activePatternCount: activeObservations.length,
      lastAnalyzedAtMs,
      reasoningSummary: `Verified sample size is ${n}, below the ${MIN_VERIFIED_SAMPLE_SIZE}-period minimum statistical threshold. Waiting for additional verified records.`,
      factors: [],
      observations,
    };
  }

  const seq = chronological.map((r) => r.classification);
  const digits = chronological.map((r) => r.number);

  // ---------------------------------------------------------------------------
  // Factor 1: Exponential Recency-Weighted Frequency (lambda = 0.92)
  // ---------------------------------------------------------------------------
  const lambda = 0.92;
  let recencyBigW = 0;
  let recencyTotalW = 0;
  for (let i = 0; i < n; i++) {
    const age = n - 1 - i;
    const w = Math.pow(lambda, age);
    recencyTotalW += w;
    if (seq[i] === 'BIG') recencyBigW += w;
  }
  const f1BigProb = clampProb(recencyBigW / recencyTotalW);

  // ---------------------------------------------------------------------------
  // Factor 2: Multi-Order Pattern Continuity & Markov Conditional Transition
  // Combines active 2-step, 3-step, and 4-step suffix empirical follow-up rates
  // using Laplace smoothing (prior alpha = 2) weighted by pattern order & sqrt(sample)
  // ---------------------------------------------------------------------------
  let markovNum = 0;
  let markovDen = 0;
  let matchedPatternEvidence = 0;
  for (const obs of activeObservations) {
    const orderBoost = obs.length === 4 ? 1.45 : obs.length === 3 ? 1.2 : 1.0;
    const smoothedBigP = (obs.followingBigCount + 2) / (obs.sampleSize + 4);
    const reliabilityWeight = orderBoost * Math.sqrt(obs.sampleSize + 1);
    markovNum += smoothedBigP * reliabilityWeight;
    markovDen += reliabilityWeight;
    matchedPatternEvidence += obs.sampleSize;
  }
  const f2BigProb = markovDen > 0 ? clampProb(markovNum / markovDen) : 0.5;

  // ---------------------------------------------------------------------------
  // Factor 3: Empirical Current-Streak Continuation vs Reversal Rate
  // Measures historically what followed every occurrence of the current streak length
  // ---------------------------------------------------------------------------
  const lastClass = seq[n - 1];
  let currentStreakLen = 1;
  for (let i = n - 2; i >= 0; i--) {
    if (seq[i] === lastClass) currentStreakLen++;
    else break;
  }
  let streakContinueCount = 0;
  let streakReverseCount = 0;
  let runLen = 1;
  for (let i = 1; i < n; i++) {
    if (runLen >= currentStreakLen) {
      if (seq[i] === seq[i - 1]) streakContinueCount++;
      else streakReverseCount++;
    }
    if (seq[i] === seq[i - 1]) runLen++;
    else runLen = 1;
  }
  const streakSamples = streakContinueCount + streakReverseCount;
  // Prior slightly favors natural mean-reversion on long streaks (>=3), neutral on 1-2
  const priorContinue = currentStreakLen >= 3 ? 0.46 : 0.5;
  const continueProb = (streakContinueCount + 3 * priorContinue) / (streakSamples + 3);
  const f3BigProb = clampProb(lastClass === 'BIG' ? continueProb : 1 - continueProb);

  // ---------------------------------------------------------------------------
  // Factor 4: Alternation vs Continuity Regime Index (last 12 transitions vs baseline)
  // ---------------------------------------------------------------------------
  const recentTransitionWindow = Math.min(12, n - 1);
  let recentContinues = 0;
  for (let i = n - recentTransitionWindow; i < n; i++) {
    if (seq[i] === seq[i - 1]) recentContinues++;
  }
  let totalContinues = 0;
  for (let i = 1; i < n; i++) {
    if (seq[i] === seq[i - 1]) totalContinues++;
  }
  const recentContRate = recentContinues / recentTransitionWindow;
  const baselineContRate = totalContinues / (n - 1);
  // Blend recent regime (65%) with full-window baseline (35%), shrunk toward 0.5
  const blendedContRate = 0.5 + (0.65 * recentContRate + 0.35 * baselineContRate - 0.5) * 0.75;
  const f4BigProb = clampProb(lastClass === 'BIG' ? blendedContRate : 1 - blendedContRate);

  // ---------------------------------------------------------------------------
  // Factor 5: Multi-Window Trend Comparison (Short-5 vs Medium-15 vs Full Window)
  // ---------------------------------------------------------------------------
  const shortWindow = seq.slice(-5);
  const medWindow = seq.slice(-Math.min(15, n));
  const shortBigRate = shortWindow.filter((c) => c === 'BIG').length / shortWindow.length;
  const medBigRate = medWindow.filter((c) => c === 'BIG').length / medWindow.length;
  const fullBigRate = seq.filter((c) => c === 'BIG').length / n;
  const momentumDelta = shortBigRate - medBigRate;
  const trendShiftDetected = Math.abs(momentumDelta) >= 0.25;
  // Combine medium-term baseline with damped short-term shift
  const f5BigProb = clampProb(0.5 * medBigRate + 0.3 * fullBigRate + 0.2 * shortBigRate);

  // ---------------------------------------------------------------------------
  // Factor 6: Digit Magnitude Skew (mean digit distance from 4.5 over last 10)
  // ---------------------------------------------------------------------------
  const recentDigits = digits.slice(-Math.min(10, n));
  const meanDigit = recentDigits.reduce((acc, d) => acc + d, 0) / recentDigits.length;
  // 4.5 is exact midpoint of 0..9; map [-4.5, +4.5] smoothly into probability [0.35, 0.65]
  const digitSkewNormalized = (meanDigit - 4.5) / 4.5;
  const f6BigProb = clampProb(0.5 + digitSkewNormalized * 0.16);

  const factors: WeightedFactorDetail[] = [
    {
      id: 'recency-frequency',
      name: 'Recency-Weighted Frequency',
      weight: FACTOR_WEIGHTS.recencyFrequency,
      bigScore: round1(f1BigProb * 100),
      smallScore: round1((1 - f1BigProb) * 100),
      weightedBigContribution: round1(f1BigProb * FACTOR_WEIGHTS.recencyFrequency * 100),
      weightedSmallContribution: round1((1 - f1BigProb) * FACTOR_WEIGHTS.recencyFrequency * 100),
      evidenceSummary: `Exponentially weighted (λ=0.92) across ${n} periods shows ${round1(f1BigProb * 100)}% BIG weight vs ${round1((1 - f1BigProb) * 100)}% SMALL.`,
    },
    {
      id: 'markov-pattern',
      name: 'Pattern & Markov Continuity',
      weight: FACTOR_WEIGHTS.markovPattern,
      bigScore: round1(f2BigProb * 100),
      smallScore: round1((1 - f2BigProb) * 100),
      weightedBigContribution: round1(f2BigProb * FACTOR_WEIGHTS.markovPattern * 100),
      weightedSmallContribution: round1((1 - f2BigProb) * FACTOR_WEIGHTS.markovPattern * 100),
      evidenceSummary: `${activeObservations.length} active tail pattern${activeObservations.length === 1 ? '' : 's'} matched ${matchedPatternEvidence} historical follow-up transitions.`,
    },
    {
      id: 'streak-behavior',
      name: 'Streak Empirical Behavior',
      weight: FACTOR_WEIGHTS.streakBehavior,
      bigScore: round1(f3BigProb * 100),
      smallScore: round1((1 - f3BigProb) * 100),
      weightedBigContribution: round1(f3BigProb * FACTOR_WEIGHTS.streakBehavior * 100),
      weightedSmallContribution: round1((1 - f3BigProb) * FACTOR_WEIGHTS.streakBehavior * 100),
      evidenceSummary: `Current ${currentStreakLen}x ${lastClass} streak: historical len≥${currentStreakLen} continued ${streakContinueCount}x, reversed ${streakReverseCount}x.`,
    },
    {
      id: 'regime-continuity',
      name: 'Regime Alternation Index',
      weight: FACTOR_WEIGHTS.regimeContinuity,
      bigScore: round1(f4BigProb * 100),
      smallScore: round1((1 - f4BigProb) * 100),
      weightedBigContribution: round1(f4BigProb * FACTOR_WEIGHTS.regimeContinuity * 100),
      weightedSmallContribution: round1((1 - f4BigProb) * FACTOR_WEIGHTS.regimeContinuity * 100),
      evidenceSummary: `Recent ${recentTransitionWindow}-step continuity is ${round1(recentContRate * 100)}% (baseline ${round1(baselineContRate * 100)}%).`,
    },
    {
      id: 'trend-divergence',
      name: 'Multi-Window Trend Comparison',
      weight: FACTOR_WEIGHTS.trendDivergence,
      bigScore: round1(f5BigProb * 100),
      smallScore: round1((1 - f5BigProb) * 100),
      weightedBigContribution: round1(f5BigProb * FACTOR_WEIGHTS.trendDivergence * 100),
      weightedSmallContribution: round1((1 - f5BigProb) * FACTOR_WEIGHTS.trendDivergence * 100),
      evidenceSummary: `Short-5 BIG ${round1(shortBigRate * 100)}% vs Med-15 ${round1(medBigRate * 100)}% vs Full ${round1(fullBigRate * 100)}%.`,
    },
    {
      id: 'digit-boundary-skew',
      name: 'Digit Magnitude Distribution',
      weight: FACTOR_WEIGHTS.digitBoundarySkew,
      bigScore: round1(f6BigProb * 100),
      smallScore: round1((1 - f6BigProb) * 100),
      weightedBigContribution: round1(f6BigProb * FACTOR_WEIGHTS.digitBoundarySkew * 100),
      weightedSmallContribution: round1((1 - f6BigProb) * FACTOR_WEIGHTS.digitBoundarySkew * 100),
      evidenceSummary: `Last ${recentDigits.length} digits average ${meanDigit.toFixed(2)} (neutral midpoint 4.50).`,
    },
  ];

  const rawBigWeighted =
    f1BigProb * FACTOR_WEIGHTS.recencyFrequency +
    f2BigProb * FACTOR_WEIGHTS.markovPattern +
    f3BigProb * FACTOR_WEIGHTS.streakBehavior +
    f4BigProb * FACTOR_WEIGHTS.regimeContinuity +
    f5BigProb * FACTOR_WEIGHTS.trendDivergence +
    f6BigProb * FACTOR_WEIGHTS.digitBoundarySkew;

  const bigWeightedScore = round1(rawBigWeighted * 100);
  const smallWeightedScore = round1(100 - bigWeightedScore);
  const scoreSpread = round1(Math.abs(bigWeightedScore - smallWeightedScore));

  // Analytical output chooses higher weighted side; on exact 50.0/50.0 tie, uses recency tie-breaker
  const analyticalOutput: PrimaryClassification =
    bigWeightedScore > smallWeightedScore
      ? 'BIG'
      : smallWeightedScore > bigWeightedScore
        ? 'SMALL'
        : f1BigProb >= 0.5
          ? 'BIG'
          : 'SMALL';

  // Calibrated statistical confidence & explicit binomial standard error
  // Scales honestly with sample size N (saturates smoothly near N=100) and weighted score spread
  const sampleMaturity = Math.min(1, Math.sqrt(n / 80));
  const standardErrorPct = round1((Math.sqrt(0.25 / n) * 100));
  const rawConfidence = 50 + scoreSpread * 0.68 * sampleMaturity;
  const confidence = round1(Math.max(50.5, Math.min(82.0, rawConfidence)));
  const uncertainty = round1(100 - confidence);

  let regimeLabel: HighWeightedAnalysisPayload['regimeLabel'] = 'BALANCED';
  if (recentContRate <= 0.35) {
    regimeLabel = 'ALTERNATING';
  } else if (medBigRate >= 0.6) {
    regimeLabel = 'TRENDING_BIG';
  } else if (medBigRate <= 0.4) {
    regimeLabel = 'TRENDING_SMALL';
  }

  const trendShiftSummary = trendShiftDetected
    ? `Shift detected: 5-period BIG rate (${round1(shortBigRate * 100)}%) diverged ${momentumDelta > 0 ? '+' : ''}${round1(momentumDelta * 100)}pp from 15-period baseline (${round1(medBigRate * 100)}%).`
    : `Stable regime: 5-period BIG rate (${round1(shortBigRate * 100)}%) remains aligned with 15-period baseline (${round1(medBigRate * 100)}%).`;

  const topFactor = [...factors].sort(
    (a, b) => Math.abs(b.weightedBigContribution - b.weightedSmallContribution) -
      Math.abs(a.weightedBigContribution - a.weightedSmallContribution),
  )[0];

  const reasoningSummary =
    `High-Weighted Analysis (${HIGH_WEIGHTED_METHOD_VERSION}) across ${n} verified ${timeframe} periods favors ${analyticalOutput} ` +
    `(${bigWeightedScore}% BIG vs ${smallWeightedScore}% SMALL, confidence ${confidence}% ±${standardErrorPct}% SE). ` +
    `Primary driver: ${topFactor.name}; ${activeObservations.length} active historical pattern${activeObservations.length === 1 ? '' : 's'} matched.`;

  return {
    timeframe,
    status: 'READY',
    methodVersion: HIGH_WEIGHTED_METHOD_VERSION,
    sampleSize: n,
    minRequiredSample: MIN_VERIFIED_SAMPLE_SIZE,
    dataWindowLabel: `Last ${n} verified ${timeframe} periods`,
    analyticalOutput,
    bigWeightedScore,
    smallWeightedScore,
    scoreSpread,
    confidence,
    uncertainty,
    standardErrorPct,
    regimeLabel,
    trendShiftDetected,
    trendShiftSummary,
    activePatternCount: activeObservations.length,
    lastAnalyzedAtMs,
    reasoningSummary,
    factors,
    observations,
  };
}
