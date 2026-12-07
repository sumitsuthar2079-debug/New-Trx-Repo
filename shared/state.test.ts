import test from 'node:test';
import assert from 'node:assert/strict';
import { runHighWeightedAnalysis } from './analysisEngine.ts';
import { resolvePredictionState, type PersistedPredictionSnapshot } from './predictionState.ts';
import { VERIFIED_RESULT_DISPLAY_MS, resolveDynamicIslandView } from './notifications.ts';
import { buildTronDirectSchedule, classifyDigit, deriveWinGoColor } from './wingo.ts';
import type { NotificationRecord, SettledResultRecord } from './types.ts';

function buildVerifiedHistory(count: number): SettledResultRecord[] {
  const baseTs = Date.UTC(2026, 11, 7, 2, 0, 0);
  return Array.from({ length: count }, (_, i) => {
    const digit = (i * 3 + 5) % 10;
    return {
      timeframe: '1M',
      gameCode: 'TrxWinGo_1M',
      issueNumber: `2026120710301${String(i + 1).padStart(4, '0')}`,
      number: digit,
      classification: classifyDigit(digit),
      color: deriveWinGoColor(digit),
      premium: String(digit),
      sumValue: digit,
      blockNumber: 88641000 + i * 20,
      blockId: `${'0'.repeat(63)}${digit}`,
      blockTimestamp: baseTs + i * 60_000,
      verificationStatus: 'TRON_MAINNET_VERIFIED',
      settledAtMs: baseTs + i * 60_000,
    };
  });
}

test('complete PENDING -> RESULT PENDING -> VERIFIED (WIN/LOSS) -> NEXT PERIOD lifecycle prevents premature outcomes', () => {
  const nowMs = Date.UTC(2026, 11, 7, 4, 30, 15);
  const schedule = buildTronDirectSchedule('1M', nowMs);
  const history = buildVerifiedHistory(30);
  const analysis = runHighWeightedAnalysis(history, '1M', nowMs);

  const lockedPred: PersistedPredictionSnapshot = {
    timeframe: '1M',
    periodId: schedule.current.issueNumber,
    predictionValue: 'BIG',
    bigWeightedScore: analysis.bigWeightedScore,
    smallWeightedScore: analysis.smallWeightedScore,
    confidence: analysis.confidence,
    uncertainty: analysis.uncertainty,
    calculationVersion: analysis.methodVersion,
    status: 'PENDING',
    actualOutcome: null,
    actualNumber: null,
    createdAt: nowMs,
    lockedAt: nowMs,
    evaluatedAt: null,
  };

  // Step 1: Active period with countdown > 0 -> strictly PENDING, never WIN/LOSS
  const activeState = resolvePredictionState({
    timeframe: '1M',
    schedule,
    countdownSeconds: 45,
    connectionState: 'LIVE',
    analysis,
    persistedPrediction: lockedPred,
    matchingSettledResult: null,
  });
  assert.equal(activeState.status, 'PENDING');
  assert.equal(activeState.predicted, 'BIG');
  assert.equal(activeState.predictionOutcome, null);

  // Step 2: Countdown hits 00:00 -> RESULT PENDING until verified result arrives
  const waitingState = resolvePredictionState({
    timeframe: '1M',
    schedule,
    countdownSeconds: 0,
    connectionState: 'LIVE',
    analysis,
    persistedPrediction: lockedPred,
    matchingSettledResult: null,
  });
  assert.equal(waitingState.status, 'RESULT PENDING');
  assert.equal(waitingState.predictionOutcome, null);

  // Step 3: Actual verified result arrives for EXACT period -> VERIFIED + WIN
  const settledMatch: SettledResultRecord = {
    timeframe: '1M',
    gameCode: 'TrxWinGo_1M',
    issueNumber: schedule.current.issueNumber,
    number: 8,
    classification: 'BIG',
    color: 'red',
    premium: '8',
    sumValue: 8,
    blockNumber: 88649000,
    blockId: `${'0'.repeat(63)}8`,
    blockTimestamp: schedule.current.endTime,
    verificationStatus: 'TRON_MAINNET_VERIFIED',
    settledAtMs: schedule.current.endTime,
  };
  const verifiedWin = resolvePredictionState({
    timeframe: '1M',
    schedule,
    countdownSeconds: 0,
    connectionState: 'LIVE',
    analysis,
    persistedPrediction: lockedPred,
    matchingSettledResult: settledMatch,
  });
  assert.equal(verifiedWin.status, 'VERIFIED');
  assert.equal(verifiedWin.predictionOutcome, 'WIN');
  assert.equal(verifiedWin.actualOutcome, 'BIG');

  // Step 4: Next period begins -> old period's locked prediction MUST NOT leak into next period
  const nextSchedule = buildTronDirectSchedule('1M', nowMs + 60_000);
  const nextPeriodState = resolvePredictionState({
    timeframe: '1M',
    schedule: nextSchedule,
    countdownSeconds: 58,
    connectionState: 'LIVE',
    analysis,
    persistedPrediction: lockedPred, // old period snapshot
    matchingSettledResult: null,
  });
  assert.equal(nextPeriodState.periodId, nextSchedule.current.issueNumber);
  assert.equal(nextPeriodState.status, 'PENDING');
  assert.equal(nextPeriodState.predictionOutcome, null);
});

test('Dynamic Island expands with checkmark only on verified WIN/RESULT_VERIFIED and auto-dismisses in 3000ms', () => {
  const compact = resolveDynamicIslandView(null, '20261207103010285', 22, '1M');
  assert.equal(compact.isExpanded, false);
  assert.equal(compact.showCheckmark, false);

  const pendingZero = resolveDynamicIslandView(null, '20261207103010285', 0, '1M');
  assert.equal(pendingZero.isExpanded, true);
  assert.equal(pendingZero.showCheckmark, false);
  assert.equal(pendingZero.secondaryLine, 'RESULT PENDING');

  const winNotif: NotificationRecord = {
    id: 1,
    timeframe: '1M',
    periodId: '20261207103010285',
    eventType: 'WIN',
    title: '1M · Period #285',
    subtitle: 'WIN',
    predicted: 'BIG',
    actual: 'BIG',
    actualNumber: 7,
    verificationStatus: 'TRON_MAINNET_VERIFIED',
    acknowledged: false,
    createdAtMs: Date.now(),
  };
  const winView = resolveDynamicIslandView(winNotif, '20261207103010286', 55, '1M');
  assert.equal(winView.mode, 'EXPANDED_WIN');
  assert.equal(winView.isExpanded, true);
  assert.equal(winView.showCheckmark, true);
  assert.equal(winView.autoDismissMs, VERIFIED_RESULT_DISPLAY_MS);
  assert.equal(winView.autoDismissMs, 3000);

  const lossView = resolveDynamicIslandView(
    { ...winNotif, eventType: 'LOSS', actual: 'SMALL', actualNumber: 2 },
    '20261207103010286',
    55,
    '1M',
  );
  assert.equal(lossView.mode, 'EXPANDED_LOSS');
  assert.equal(lossView.showCheckmark, false);
  assert.equal(lossView.autoDismissMs, 3000);

  const offlineCompact = resolveDynamicIslandView(null, '20261207103010285', 0, '1M', 'DISCONNECTED');
  assert.equal(offlineCompact.isExpanded, false);
  assert.equal(offlineCompact.secondaryLine, 'DISCONNECTED');
});

test('resolvePredictionState halts predictions and prevents WIN/LOSS when STALE, DISCONNECTED, or RECOVERING', () => {
  const nowMs = Date.UTC(2026, 11, 7, 4, 30, 15);
  const schedule = buildTronDirectSchedule('1M', nowMs);
  const history = buildVerifiedHistory(30);
  const analysis = runHighWeightedAnalysis(history, '1M', nowMs);

  const lockedPred: PersistedPredictionSnapshot = {
    timeframe: '1M',
    periodId: schedule.current.issueNumber,
    predictionValue: 'BIG',
    bigWeightedScore: analysis.bigWeightedScore,
    smallWeightedScore: analysis.smallWeightedScore,
    confidence: analysis.confidence,
    uncertainty: analysis.uncertainty,
    calculationVersion: analysis.methodVersion,
    status: 'PENDING',
    actualOutcome: null,
    actualNumber: null,
    createdAt: nowMs,
    lockedAt: nowMs,
    evaluatedAt: null,
  };

  for (const state of ['DISCONNECTED', 'STALE', 'RECOVERING'] as const) {
    const resolved = resolvePredictionState({
      timeframe: '1M',
      schedule,
      countdownSeconds: 0,
      connectionState: state,
      analysis,
      persistedPrediction: lockedPred,
      matchingSettledResult: null,
    });
    assert.equal(resolved.status, 'UNVERIFIED');
    assert.equal(resolved.predicted, null);
    assert.equal(resolved.predictionOutcome, null);
    assert.equal(resolved.highWeightedStatus, 'UNAVAILABLE');
  }
});

