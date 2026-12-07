import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTronDirectSchedule,
  buildUtcIssueNumber,
  classifyDigit,
  computeChartMetrics,
  computeCountdownSeconds,
  detectMissingIssueNumbers,
  extractDigitFromTronBlockHash,
  isNewerSchedule,
  parseHistoryResponse,
  parseScheduleResponse,
} from './wingo.ts';
import type { SettledResultRecord } from './types.ts';

test('classifyDigit maps 0-4 to SMALL and 5-9 to BIG and rejects invalid inputs', () => {
  for (let d = 0; d <= 4; d++) {
    assert.equal(classifyDigit(d), 'SMALL');
    assert.equal(classifyDigit(String(d)), 'SMALL');
  }
  for (let d = 5; d <= 9; d++) {
    assert.equal(classifyDigit(d), 'BIG');
    assert.equal(classifyDigit(String(d)), 'BIG');
  }
  assert.throws(() => classifyDigit(-1));
  assert.throws(() => classifyDigit(10));
  assert.throws(() => classifyDigit('xyz'));
});

test('extractDigitFromTronBlockHash extracts the last decimal digit from verified TRON block hash', () => {
  assert.equal(
    extractDigitFromTronBlockHash('000000000548a968b015c92a542c0227107c6fa1c9745ef3c85416d6fa28f0c4'),
    4,
  );
  assert.equal(
    extractDigitFromTronBlockHash('000000000548a95fb8f8637cb5e4937a4e1d60f6cb4c37ab564f23fd9edf2bec'),
    2,
  );
  assert.equal(
    extractDigitFromTronBlockHash('000000000548a95ec0ac94fdcd125ace8a42867ea49177938f92970a2037e735'),
    5,
  );
  assert.throws(() => extractDigitFromTronBlockHash('not-a-hash'));
});

test('parseScheduleResponse validates timeframe-specific gameCode and intervalMinute', () => {
  const payload3m = {
    gameCode: 'TrxWinGo_3M',
    intervalMinute: 3,
    state: 1,
    previous: { issueNumber: '20261206103020100', startTime: 1000, endTime: 181000 },
    current: { issueNumber: '20261206103020101', startTime: 181000, endTime: 361000 },
    next: { issueNumber: '20261206103020102', startTime: 361000, endTime: 541000 },
  };
  const parsed = parseScheduleResponse(payload3m, '3M', 200000);
  assert.equal(parsed.timeframe, '3M');
  assert.equal(parsed.current.issueNumber, '20261206103020101');

  // Mismatched timeframe must reject
  assert.throws(() => parseScheduleResponse(payload3m, '1M', 200000));
});

test('buildTronDirectSchedule produces distinct schedules and issue prefixes for 1M, 3M, 5M, 10M', () => {
  const refMs = Date.UTC(2026, 11, 7, 4, 44, 25);
  const s1 = buildTronDirectSchedule('1M', refMs);
  const s3 = buildTronDirectSchedule('3M', refMs);
  const s5 = buildTronDirectSchedule('5M', refMs);
  const s10 = buildTronDirectSchedule('10M', refMs);

  assert.equal(s1.current.endTime - s1.current.startTime, 60_000);
  assert.equal(s3.current.endTime - s3.current.startTime, 180_000);
  assert.equal(s5.current.endTime - s5.current.startTime, 300_000);
  assert.equal(s10.current.endTime - s10.current.startTime, 600_000);

  const uniqueIssues = new Set([
    s1.current.issueNumber,
    s3.current.issueNumber,
    s5.current.issueNumber,
    s10.current.issueNumber,
  ]);
  assert.equal(uniqueIssues.size, 4);
  assert.equal(buildUtcIssueNumber('1M', Date.UTC(2026, 11, 7, 0, 0, 0)), '20261207103010001');
});

test('isNewerSchedule rejects stale responses and computeCountdownSeconds clamps to >= 0', () => {
  const ref = Date.UTC(2026, 11, 7, 5, 0, 10);
  const older = buildTronDirectSchedule('1M', ref - 60_000);
  const newer = buildTronDirectSchedule('1M', ref);
  assert.equal(isNewerSchedule(newer, older), true);
  assert.equal(isNewerSchedule(older, newer), false);
  assert.equal(computeCountdownSeconds(ref + 12_200, ref), 13);
  assert.equal(computeCountdownSeconds(ref - 5_000, ref), 0);
});

test('detectMissingIssueNumbers finds exact sequential gaps without false positives', () => {
  const issues = [
    '20261207103010015',
    '20261207103010014',
    '20261207103010011', // missing 0012, 0013
    '20261207103010010',
  ];
  const missing = detectMissingIssueNumbers(issues);
  assert.deepEqual(missing, ['20261207103010012', '20261207103010013']);
});

test('parseHistoryResponse deduplicates issues and computeChartMetrics computes rolling ratios', () => {
  const raw = {
    code: 0,
    serviceTime: 1796600000000,
    data: {
      list: [
        { issueNumber: '20261207103010002', number: '7', blockNumber: 88648020, blockId: 'a'.repeat(64), blockTimestamp: 1796600060000 },
        { issueNumber: '20261207103010002', number: '7', blockNumber: 88648020, blockId: 'a'.repeat(64), blockTimestamp: 1796600060000 },
        { issueNumber: '20261207103010001', number: '2', blockNumber: 88648000, blockId: 'b'.repeat(64), blockTimestamp: 1796600000000 },
      ],
    },
  };
  const { records } = parseHistoryResponse(raw, '1M');
  assert.equal(records.length, 2);
  const metrics = computeChartMetrics(records as SettledResultRecord[], '1M');
  assert.equal(metrics.sampleSize, 2);
  assert.equal(metrics.bigCount, 1);
  assert.equal(metrics.smallCount, 1);
  assert.equal(metrics.alternationCount, 1);
  assert.equal(metrics.rollingTrend.length, 2);
});
