import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TrxDatabase } from './db.ts';
import { classifyDigit, deriveWinGoColor } from '../shared/wingo.ts';
import type { SettledResultRecord, TimeframeKey } from '../shared/types.ts';

function makeRec(tf: TimeframeKey, idx: number, digit: number, blockNum: number): SettledResultRecord {
  const gameCode = tf === '1M' ? 'TrxWinGo_1M' : tf === '3M' ? 'TrxWinGo_3M' : tf === '5M' ? 'TrxWinGo_5M' : 'TrxWinGo_10M';
  const prefix = tf === '1M' ? '10301' : tf === '3M' ? '10302' : tf === '5M' ? '10303' : '10304';
  return {
    timeframe: tf,
    gameCode,
    issueNumber: `20261207${prefix}${String(idx).padStart(4, '0')}`,
    number: digit,
    classification: classifyDigit(digit),
    color: deriveWinGoColor(digit),
    premium: String(digit),
    sumValue: digit,
    blockNumber: blockNum,
    blockId: `${String(blockNum).padStart(63, '0')}${digit}`,
    blockTimestamp: 1796600000000 + idx * 60_000,
    verificationStatus: 'TRON_MAINNET_VERIFIED',
    settledAtMs: 1796600000000 + idx * 60_000,
  };
}

test('TrxDatabase prevents duplicates, preserves existing records on conflict, and logs conflicts', () => {
  const db = new TrxDatabase(':memory:');
  try {
    const first = makeRec('1M', 100, 7, 88645000);
    const r1 = db.upsertSettledResults([first], 1796600000000, 'TRON_MAINNET_DIRECT');
    assert.equal(r1.inserted, 1);
    assert.equal(r1.duplicatesSkipped, 0);
    assert.equal(r1.conflictsDetected, 0);

    // Exact duplicate is skipped cleanly
    const r2 = db.upsertSettledResults([first], 1796600000000, 'TRON_MAINNET_DIRECT');
    assert.equal(r2.inserted, 0);
    assert.equal(r2.duplicatesSkipped, 1);
    assert.equal(r2.conflictsDetected, 0);

    // Conflicting digit for same period is NEVER silently overwritten
    const conflicting = makeRec('1M', 100, 2, 88645000);
    const r3 = db.upsertSettledResults([conflicting], 1796600000000, 'TRON_MAINNET_DIRECT');
    assert.equal(r3.inserted, 0);
    assert.equal(r3.conflictsDetected, 1);

    const stored = db.getResultByIssueNumber('1M', first.issueNumber);
    assert.equal(stored?.number, 7, 'Original verified record must remain untouched');
    const logs = db.getRecentRecoveryLogs(10);
    assert.ok(logs.some((l) => l.eventType === 'CONFLICT_DETECTED'));
  } finally {
    db.close();
  }
});

test('TrxDatabase isolates 1M/3M/5M/10M timeframes, joins predictions & TRON blocks, and paginates 30+ records', () => {
  const db = new TrxDatabase(':memory:');
  try {
    const records1m = Array.from({ length: 35 }, (_, i) => makeRec('1M', i + 1, i % 10, 88640000 + i * 20));
    const records3m = Array.from({ length: 14 }, (_, i) => makeRec('3M', i + 1, (i + 3) % 10, 88641000 + i * 60));

    db.upsertSettledResults(records1m, Date.now(), 'TRON_MAINNET_DIRECT');
    db.upsertSettledResults(records3m, Date.now(), 'TRON_MAINNET_DIRECT');

    assert.equal(db.getTotalResultCount('1M'), 35);
    assert.equal(db.getTotalResultCount('3M'), 14);
    assert.equal(db.getTotalResultCount('5M'), 0);

    // Lock prediction and settle once (second settle must return null)
    const latest1m = records1m[records1m.length - 1];
    db.lockPredictionIfAbsent({
      timeframe: '1M',
      periodId: latest1m.issueNumber,
      predictionValue: latest1m.classification,
      bigWeightedScore: 56.2,
      smallWeightedScore: 43.8,
      confidence: 61.5,
      uncertainty: 38.5,
      calculationVersion: 'HWA-v2.0',
    });

    const settledOnce = db.settlePredictionIfPending(
      '1M',
      latest1m.issueNumber,
      latest1m.classification,
      latest1m.number,
    );
    assert.equal(settledOnce?.status, 'WIN');

    const settledTwice = db.settlePredictionIfPending(
      '1M',
      latest1m.issueNumber,
      latest1m.classification,
      latest1m.number,
    );
    assert.equal(settledTwice, null, 'Prediction must never be evaluated twice');

    // Attach verified TRON tx hash
    db.saveTronBlockVerification({
      blockNumber: latest1m.blockNumber,
      fullBlockId: latest1m.blockId,
      blockTimestamp: latest1m.blockTimestamp,
      periodId: latest1m.issueNumber,
      timeframe: '1M',
      txCount: 142,
      txIds: ['a'.repeat(64)],
      verificationState: 'VERIFIED',
      correlationDeltaMs: 1200,
    });

    // Query default 30-record page
    const page1 = db.queryHistoryWithAudit({ timeframe: '1M', page: 1, pageSize: 30 });
    assert.equal(page1.records.length, 30);
    assert.equal(page1.totalCount, 35);
    assert.equal(page1.totalPages, 2);
    assert.equal(page1.records[0].issueNumber, latest1m.issueNumber);
    assert.equal(page1.records[0].evaluationStatus, 'WIN');
    assert.equal(page1.records[0].tronVerificationState, 'VERIFIED');
    assert.equal(page1.records[0].tronPrimaryTxId, 'a'.repeat(64));

    // Deduplicated notification test
    const n1 = db.recordNotificationOnce({
      timeframe: '1M',
      periodId: latest1m.issueNumber,
      eventType: 'WIN',
      title: '1M · Period #035',
      subtitle: 'WIN',
      predicted: latest1m.classification,
      actual: latest1m.classification,
      actualNumber: latest1m.number,
      verificationStatus: 'TRON_MAINNET_VERIFIED',
    });
    const n2 = db.recordNotificationOnce({
      timeframe: '1M',
      periodId: latest1m.issueNumber,
      eventType: 'WIN',
      title: '1M · Period #035',
      subtitle: 'WIN',
      predicted: latest1m.classification,
      actual: latest1m.classification,
      actualNumber: latest1m.number,
      verificationStatus: 'TRON_MAINNET_VERIFIED',
    });
    assert.ok(n1 !== null);
    assert.equal(n2, null, 'Duplicate notifications for same period + event must be suppressed');
  } finally {
    db.close();
  }
});

test('TrxDatabase persists records cleanly across server restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trx-db-restart-'));
  const dbPath = path.join(tmpDir, 'test.db');
  try {
    const db1 = new TrxDatabase(dbPath);
    db1.upsertSettledResults([makeRec('5M', 10, 6, 88649100)], Date.now(), 'TRON_MAINNET_DIRECT');
    db1.close();

    // Reopen fresh instance simulating server restart
    const db2 = new TrxDatabase(dbPath);
    assert.equal(db2.getTotalResultCount('5M'), 1);
    assert.equal(db2.getLatestResult('5M')?.number, 6);
    db2.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
