import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FACTOR_WEIGHTS,
  MIN_VERIFIED_SAMPLE_SIZE,
  runHighWeightedAnalysis,
} from './analysisEngine.ts';
import { classifyDigit, deriveWinGoColor } from './wingo.ts';
import type { SettledResultRecord } from './types.ts';

function makeRecords(digits: number[]): SettledResultRecord[] {
  const baseTs = Date.UTC(2026, 11, 7, 1, 0, 0);
  return digits.map((digit, i) => ({
    timeframe: '1M',
    gameCode: 'TrxWinGo_1M',
    issueNumber: `2026120710301${String(i + 1).padStart(4, '0')}`,
    number: digit,
    classification: classifyDigit(digit),
    color: deriveWinGoColor(digit),
    premium: String(digit),
    sumValue: digit,
    blockNumber: 88640000 + i * 20,
    blockId: `${String(i + 1000).padStart(63, '0')}${digit}`,
    blockTimestamp: baseTs + i * 60_000,
    verificationStatus: 'TRON_MAINNET_VERIFIED',
    settledAtMs: baseTs + i * 60_000,
  }));
}

test('factor weights sum strictly to 1.00', () => {
  const sum = Object.values(FACTOR_WEIGHTS).reduce((acc, w) => acc + w, 0);
  assert.ok(Math.abs(sum - 1.0) < 1e-9, `Expected weight sum 1.0, got ${sum}`);
});

test('empty database and below-threshold records honestly return INSUFFICIENT_DATA without fabricating output', () => {
  const emptyResult = runHighWeightedAnalysis([], '1M', Date.now());
  assert.equal(emptyResult.status, 'INSUFFICIENT_DATA');
  assert.equal(emptyResult.analyticalOutput, null);
  assert.equal(emptyResult.bigWeightedScore, null);
  assert.equal(emptyResult.smallWeightedScore, null);
  assert.equal(emptyResult.sampleSize, 0);

  const partialResult = runHighWeightedAnalysis(makeRecords([1, 7, 4, 8, 2]), '1M', Date.now());
  assert.equal(partialResult.status, 'INSUFFICIENT_DATA');
  assert.equal(partialResult.sampleSize, 5);
  assert.equal(partialResult.minRequiredSample, MIN_VERIFIED_SAMPLE_SIZE);
  assert.equal(partialResult.analyticalOutput, null);
});

test('84-record verified scenario resolves High-Weighted Analysis with non-zero active patterns and valid scores', () => {
  // Deterministic 84-record realistic sequence with mixed streaks and alternations
  const digits84: number[] = [];
  for (let i = 0; i < 84; i++) {
    digits84.push((i * 7 + (i % 5) * 3 + 2) % 10);
  }
  const records = makeRecords(digits84);
  const analysis = runHighWeightedAnalysis(records, '1M', 1796600000000);

  assert.equal(analysis.status, 'READY');
  assert.equal(analysis.sampleSize, 84);
  assert.ok(analysis.analyticalOutput === 'BIG' || analysis.analyticalOutput === 'SMALL');
  assert.ok(analysis.activePatternCount > 0, 'Active patterns must be > 0 with 84 verified records');
  assert.equal(analysis.factors.length, 6);

  assert.ok(analysis.bigWeightedScore !== null && analysis.smallWeightedScore !== null);
  assert.ok(
    Math.abs(analysis.bigWeightedScore + analysis.smallWeightedScore - 100) <= 0.2,
    'BIG + SMALL weighted scores must sum to 100%',
  );
  assert.ok(analysis.confidence !== null && analysis.confidence >= 50 && analysis.confidence <= 82);
  assert.ok(analysis.uncertainty !== null && Math.abs(analysis.confidence + analysis.uncertainty - 100) <= 0.2);
  assert.ok(analysis.standardErrorPct !== null && analysis.standardErrorPct > 0);
  assert.ok(analysis.observations.some((o) => o.currentlyActive));

  // Reproducibility: identical inputs yield identical output
  const rerun = runHighWeightedAnalysis(records, '1M', 1796600000000);
  assert.deepEqual(analysis, rerun);
});

test('strongly BIG-trending historical sequence yields BIG weighted edge', () => {
  const mostlyBig = [8, 7, 6, 9, 5, 8, 7, 3, 6, 8, 9, 7, 6, 8, 5, 9, 7, 6, 8, 9];
  const analysis = runHighWeightedAnalysis(makeRecords(mostlyBig), '5M', Date.now());
  assert.equal(analysis.status, 'READY');
  assert.equal(analysis.analyticalOutput, 'BIG');
  assert.ok((analysis.bigWeightedScore ?? 0) > 55);
  assert.equal(analysis.regimeLabel, 'TRENDING_BIG');
});
