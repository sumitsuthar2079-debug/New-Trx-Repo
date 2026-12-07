import {
  HIGH_WEIGHTED_METHOD_VERSION,
  MIN_VERIFIED_SAMPLE_SIZE,
  runHighWeightedAnalysis,
} from '../../shared/analysisEngine.ts';
import type {
  HighWeightedAnalysisPayload,
  SettledResultRecord,
  TimeframeKey,
} from '../../shared/types.ts';

export const PATTERN_ENGINE_INFO = {
  moduleId: 'pattern-engine' as const,
  name: 'High-Weighted Statistical & Pattern Engine',
  version: HIGH_WEIGHTED_METHOD_VERSION,
  minVerifiedSample: MIN_VERIFIED_SAMPLE_SIZE,
};

/**
 * Connected High-Weighted Pattern & Trend Analysis Engine.
 * Evaluates actual verified historical records stored in SQLite for the active timeframe.
 */
export function evaluateHighWeightedPatternEngine(
  timeframe: TimeframeKey,
  historicalRecords: SettledResultRecord[],
  analyzedAtMs: number | null = Date.now(),
): HighWeightedAnalysisPayload {
  return runHighWeightedAnalysis(historicalRecords, timeframe, analyzedAtMs);
}
