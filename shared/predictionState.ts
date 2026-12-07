import type {
  AuthoritativeSchedule,
  ConnectionState,
  CurrentPredictionState,
  HighWeightedAnalysisPayload,
  PrimaryClassification,
  SettledResultRecord,
  TimeframeKey,
} from './types.ts';

export interface PersistedPredictionSnapshot {
  timeframe: TimeframeKey;
  periodId: string;
  predictionValue: PrimaryClassification;
  bigWeightedScore: number | null;
  smallWeightedScore: number | null;
  confidence: number | null;
  uncertainty: number | null;
  calculationVersion: string;
  status: 'PENDING' | 'WIN' | 'LOSS';
  actualOutcome: PrimaryClassification | null;
  actualNumber: number | null;
  createdAt: number;
  lockedAt: number | null;
  evaluatedAt: number | null;
}

export interface ResolvePredictionInput {
  timeframe: TimeframeKey;
  schedule: AuthoritativeSchedule | null;
  countdownSeconds: number;
  connectionState: ConnectionState;
  analysis: HighWeightedAnalysisPayload;
  persistedPrediction: PersistedPredictionSnapshot | null;
  matchingSettledResult: SettledResultRecord | null;
}

/**
 * Pure deterministic period & result lifecycle resolver.
 * Guarantees:
 * - When connectionState is DISCONNECTED, STALE, or RECOVERING -> halts live predictions,
 *   marks status UNVERIFIED (never emits premature/unverified WIN or LOSS, never fabricates).
 * - Before actual verified result arrives -> strictly PENDING or RESULT PENDING (never premature WIN/LOSS).
 * - Only when connectionState is LIVE AND matchingSettledResult for the exact periodId exists
 *   with a validated verificationStatus -> VERIFIED with WIN or LOSS.
 * - When verified sample < threshold -> INSUFFICIENT DATA (never fabricated).
 */
export function resolvePredictionState(input: ResolvePredictionInput): CurrentPredictionState {
  const periodId = input.schedule?.current.issueNumber ?? null;
  const nextPeriodId = input.schedule?.next.issueNumber ?? null;
  const { analysis, persistedPrediction, matchingSettledResult } = input;

  const isFeedOfflineOrStale =
    input.connectionState === 'DISCONNECTED' ||
    input.connectionState === 'STALE' ||
    input.connectionState === 'RECOVERING';

  // Strict live-data guard: never emit active predictions or WIN/LOSS while feed is offline/stale/recovering
  if (isFeedOfflineOrStale) {
    const reason =
      input.connectionState === 'DISCONNECTED'
        ? `Live ${input.timeframe} feed is disconnected. Predictions and WIN/LOSS evaluations are paused until fresh verified data resumes.`
        : input.connectionState === 'RECOVERING'
          ? `Reconnecting to live ${input.timeframe} feed. Waiting for fresh validated payload before resuming analysis.`
          : `Live ${input.timeframe} data is stale (no fresh verified period update). Predictions and evaluations are paused until fresh data arrives.`;

    return {
      timeframe: input.timeframe,
      periodId,
      nextPeriodId,
      predicted: null,
      status: 'UNVERIFIED',
      highWeightedStatus: 'UNAVAILABLE',
      bigWeightedScore: null,
      smallWeightedScore: null,
      confidence: null,
      uncertainty: null,
      analysisTimestampMs: analysis.lastAnalyzedAtMs,
      cycleStage: 'UNAVAILABLE',
      statusReason: reason,
      verifiedSampleSize: analysis.sampleSize,
      activePatternCount: analysis.activePatternCount,
      actualOutcome: null,
      actualNumber: null,
      predictionOutcome: null,
      lockedAtMs: null,
    };
  }

  if (!input.schedule) {
    return {
      timeframe: input.timeframe,
      periodId: null,
      nextPeriodId: null,
      predicted: null,
      status: input.connectionState === 'CONNECTING' ? 'PENDING' : 'UNAVAILABLE',
      highWeightedStatus: 'UNAVAILABLE',
      bigWeightedScore: null,
      smallWeightedScore: null,
      confidence: null,
      uncertainty: null,
      analysisTimestampMs: analysis.lastAnalyzedAtMs,
      cycleStage: 'UNAVAILABLE',
      statusReason: `Awaiting initial verified ${input.timeframe} schedule from live data source.`,
      verifiedSampleSize: analysis.sampleSize,
      activePatternCount: analysis.activePatternCount,
      actualOutcome: null,
      actualNumber: null,
      predictionOutcome: null,
      lockedAtMs: null,
    };
  }

  const hasValidatedSettledMatch =
    matchingSettledResult !== null &&
    periodId !== null &&
    matchingSettledResult.issueNumber === periodId &&
    Number.isInteger(matchingSettledResult.number) &&
    matchingSettledResult.number >= 0 &&
    matchingSettledResult.number <= 9 &&
    (matchingSettledResult.verificationStatus === 'OFFICIAL_SETTLED' ||
      matchingSettledResult.verificationStatus === 'TRON_MAINNET_VERIFIED');

  // Case 1: Locked prediction exists for this exact active period
  if (persistedPrediction && periodId && persistedPrediction.periodId === periodId) {
    // Only mark VERIFIED (WIN/LOSS) when actual verified settled result exists for this exact period
    if (hasValidatedSettledMatch && matchingSettledResult) {
      const outcome: 'WIN' | 'LOSS' =
        persistedPrediction.predictionValue === matchingSettledResult.classification ? 'WIN' : 'LOSS';
      return {
        timeframe: input.timeframe,
        periodId,
        nextPeriodId,
        predicted: persistedPrediction.predictionValue,
        status: 'VERIFIED',
        highWeightedStatus: 'ACTIVE',
        bigWeightedScore: persistedPrediction.bigWeightedScore ?? analysis.bigWeightedScore,
        smallWeightedScore: persistedPrediction.smallWeightedScore ?? analysis.smallWeightedScore,
        confidence: persistedPrediction.confidence ?? analysis.confidence,
        uncertainty: persistedPrediction.uncertainty ?? analysis.uncertainty,
        analysisTimestampMs: analysis.lastAnalyzedAtMs,
        cycleStage: 'EVALUATED',
        statusReason: `Verified period ${periodId}: actual result ${matchingSettledResult.number} (${matchingSettledResult.classification}) vs analytical output ${persistedPrediction.predictionValue} → ${outcome}.`,
        verifiedSampleSize: analysis.sampleSize,
        activePatternCount: analysis.activePatternCount,
        actualOutcome: matchingSettledResult.classification,
        actualNumber: matchingSettledResult.number,
        predictionOutcome: outcome,
        lockedAtMs: persistedPrediction.lockedAt ?? persistedPrediction.createdAt,
      };
    }

    // Countdown reached 00:00 -> waiting for settlement verification
    if (input.countdownSeconds <= 0) {
      return {
        timeframe: input.timeframe,
        periodId,
        nextPeriodId,
        predicted: persistedPrediction.predictionValue,
        status: 'RESULT PENDING',
        highWeightedStatus: 'ACTIVE',
        bigWeightedScore: persistedPrediction.bigWeightedScore ?? analysis.bigWeightedScore,
        smallWeightedScore: persistedPrediction.smallWeightedScore ?? analysis.smallWeightedScore,
        confidence: persistedPrediction.confidence ?? analysis.confidence,
        uncertainty: persistedPrediction.uncertainty ?? analysis.uncertainty,
        analysisTimestampMs: analysis.lastAnalyzedAtMs,
        cycleStage: 'AWAITING_RESULT',
        statusReason: `Period ${periodId} closed. Waiting for verified result before evaluating locked ${persistedPrediction.predictionValue} output.`,
        verifiedSampleSize: analysis.sampleSize,
        activePatternCount: analysis.activePatternCount,
        actualOutcome: null,
        actualNumber: null,
        predictionOutcome: null,
        lockedAtMs: persistedPrediction.lockedAt ?? persistedPrediction.createdAt,
      };
    }

    // Active period with countdown > 0 -> locked PENDING (no premature WIN/LOSS)
    return {
      timeframe: input.timeframe,
      periodId,
      nextPeriodId,
      predicted: persistedPrediction.predictionValue,
      status: 'PENDING',
      highWeightedStatus: 'ACTIVE',
      bigWeightedScore: persistedPrediction.bigWeightedScore ?? analysis.bigWeightedScore,
      smallWeightedScore: persistedPrediction.smallWeightedScore ?? analysis.smallWeightedScore,
      confidence: persistedPrediction.confidence ?? analysis.confidence,
      uncertainty: persistedPrediction.uncertainty ?? analysis.uncertainty,
      analysisTimestampMs: analysis.lastAnalyzedAtMs,
      cycleStage: 'ACTIVE_PENDING',
      statusReason: `High-Weighted Analysis locked ${persistedPrediction.predictionValue} for period ${periodId}. Evaluation waits until verified result settles.`,
      verifiedSampleSize: analysis.sampleSize,
      activePatternCount: analysis.activePatternCount,
      actualOutcome: null,
      actualNumber: null,
      predictionOutcome: null,
      lockedAtMs: persistedPrediction.lockedAt ?? persistedPrediction.createdAt,
    };
  }

  // Case 2: Insufficient verified data (< minimum threshold)
  if (analysis.status === 'INSUFFICIENT_DATA') {
    return {
      timeframe: input.timeframe,
      periodId,
      nextPeriodId,
      predicted: null,
      status: 'INSUFFICIENT DATA',
      highWeightedStatus: 'INSUFFICIENT_DATA',
      bigWeightedScore: null,
      smallWeightedScore: null,
      confidence: null,
      uncertainty: null,
      analysisTimestampMs: analysis.lastAnalyzedAtMs,
      cycleStage: 'INSUFFICIENT',
      statusReason: analysis.reasoningSummary,
      verifiedSampleSize: analysis.sampleSize,
      activePatternCount: analysis.activePatternCount,
      actualOutcome: null,
      actualNumber: null,
      predictionOutcome: null,
      lockedAtMs: null,
    };
  }

  // Case 3: Countdown at 00:00 awaiting settlement / next period rollover
  if (input.countdownSeconds <= 0 && periodId) {
    return {
      timeframe: input.timeframe,
      periodId,
      nextPeriodId,
      predicted: analysis.analyticalOutput,
      status: 'RESULT PENDING',
      highWeightedStatus: 'ACTIVE',
      bigWeightedScore: analysis.bigWeightedScore,
      smallWeightedScore: analysis.smallWeightedScore,
      confidence: analysis.confidence,
      uncertainty: analysis.uncertainty,
      analysisTimestampMs: analysis.lastAnalyzedAtMs,
      cycleStage: 'AWAITING_RESULT',
      statusReason: `Period ${periodId} closed. Synchronizing verified result and advancing to next period.`,
      verifiedSampleSize: analysis.sampleSize,
      activePatternCount: analysis.activePatternCount,
      actualOutcome: null,
      actualNumber: null,
      predictionOutcome: null,
      lockedAtMs: null,
    };
  }

  // Case 4: Active analysis ready (before DB lock completes on first tick)
  return {
    timeframe: input.timeframe,
    periodId,
    nextPeriodId,
    predicted: analysis.analyticalOutput,
    status: 'PENDING',
    highWeightedStatus: 'ACTIVE',
    bigWeightedScore: analysis.bigWeightedScore,
    smallWeightedScore: analysis.smallWeightedScore,
    confidence: analysis.confidence,
    uncertainty: analysis.uncertainty,
    analysisTimestampMs: analysis.lastAnalyzedAtMs,
    cycleStage: 'ACTIVE_PENDING',
    statusReason: analysis.reasoningSummary,
    verifiedSampleSize: analysis.sampleSize,
    activePatternCount: analysis.activePatternCount,
    actualOutcome: null,
    actualNumber: null,
    predictionOutcome: null,
    lockedAtMs: null,
  };
}
