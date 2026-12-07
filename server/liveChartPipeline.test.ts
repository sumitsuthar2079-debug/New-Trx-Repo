import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApiApp } from '../server.ts';
import { TrxDatabase } from './db.ts';
import { TrxSyncService, type SyncTransport } from './syncService.ts';
import {
  UpstreamHttpError,
  UpstreamMalformedError,
  fetchAuthoritativeSchedule,
  fetchOfficialHistory,
  resolveTimeframeEndpoints,
} from './apiClient.ts';
import {
  classifyDigit,
  computeChartMetrics,
  deriveWinGoColor,
  parseHistoryResponse,
  parseScheduleResponse,
} from '../shared/wingo.ts';
import { fetchAndValidateBrowser1MPayload } from '../src/lib/officialBrowserSync.ts';
import type {
  AuthoritativeSchedule,
  ChartAnalytics,
  DashboardStatePayload,
  HistoryPageResponse,
  SettledResultRecord,
  SyncDiagnostics,
} from '../shared/types.ts';

function makeIssue(seq: number): string {
  return `2026120710301${String(seq).padStart(4, '0')}`;
}

function makeRawHistoryItem(seq: number, digit: number, baseTs: number) {
  const ts = baseTs + seq * 60_000;
  const blockNum = 88_700_000 + seq * 20;
  return {
    issueNumber: makeIssue(seq),
    number: String(digit),
    color: deriveWinGoColor(digit),
    premium: String(digit),
    sum: digit,
    blockNumber: blockNum,
    blockId: `${String(blockNum).padStart(63, '0')}${digit}`,
    blockTimestamp: ts,
  };
}

function makeRawSchedule(currentSeq: number, nowMs: number) {
  const start = Math.floor(nowMs / 60_000) * 60_000;
  return {
    gameCode: 'TrxWinGo_1M',
    intervalMinute: 1,
    state: 1,
    previous: {
      issueNumber: makeIssue(currentSeq - 1),
      startTime: start - 60_000,
      endTime: start,
    },
    current: {
      issueNumber: makeIssue(currentSeq),
      startTime: start,
      endTime: start + 60_000,
    },
    next: {
      issueNumber: makeIssue(currentSeq + 1),
      startTime: start + 60_000,
      endTime: start + 120_000,
    },
  };
}

function makeOfficialRecords(startSeq: number, count: number, baseTs: number): SettledResultRecord[] {
  const items = Array.from({ length: count }, (_, idx) => {
    const seq = startSeq + idx;
    const digit = (seq * 7 + 2) % 10;
    return makeRawHistoryItem(seq, digit, baseTs);
  });
  return parseHistoryResponse(
    { code: 0, msg: 'Succeed', serviceTime: baseTs + (startSeq + count) * 60_000, data: { list: items } },
    '1M',
    'OFFICIAL_SETTLED',
  ).records;
}

function makeSchedule(currentSeq: number, nowMs: number): AuthoritativeSchedule {
  return parseScheduleResponse(makeRawSchedule(currentSeq, nowMs), '1M', nowMs, 'OFFICIAL_WINGO_AND_TRON');
}

function makeTransport(overrides: Partial<SyncTransport>): Partial<SyncTransport> {
  return {
    fetchAuthoritativeSchedule: async () => {
      throw new UpstreamHttpError('HTTP 403 Forbidden from draw.ar-lottery01.com', 403, 22);
    },
    fetchOfficialHistory: async () => {
      throw new UpstreamHttpError('HTTP 403 Forbidden from draw.ar-lottery01.com', 403, 25);
    },
    fetchLatestTronBlock: async () => {
      throw new Error('TRON RPC mocked offline in test');
    },
    fetchTronBlockByNumber: async () => {
      throw new Error('TRON RPC mocked offline in test');
    },
    fetchTronBlockRange: async () => {
      throw new Error('TRON RPC mocked offline in test');
    },
    ...overrides,
  };
}

function getDbChart30(db: TrxDatabase): ChartAnalytics {
  return computeChartMetrics(db.getRecentSettledRecords('1M', 30), '1M');
}

test('Scenario 1 & 10: API working normally + Latest 30 Live Chart matches Latest 30 canonical DB records 1:1', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 60 * 60_000;
  const records35 = makeOfficialRecords(1, 35, baseTs);

  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchAuthoritativeSchedule: async () => ({
        schedule: makeSchedule(36, now),
        metrics: { latencyMs: 18, httpStatus: 200, serverDateMs: now },
      }),
      fetchOfficialHistory: async () => ({
        records: records35,
        serviceTimeMs: now,
        receivedCount: 35,
        acceptedCount: 35,
        rejectedCount: 0,
        duplicateCount: 0,
        latestReceivedPeriodId: makeIssue(35),
        metrics: { latencyMs: 24, httpStatus: 200, serverDateMs: now },
      }),
    }),
  });

  const app = createApiApp(db, syncService);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    await syncService.syncTimeframe('1M', 'manual');

    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const [stateRes, historyRes, chartsRes, diagRes] = await Promise.all([
      fetch(`${base}/api/state?timeframe=1M`),
      fetch(`${base}/api/history?timeframe=1M&page=1&pageSize=30`),
      fetch(`${base}/api/charts?timeframe=1M&window=30`),
      fetch(`${base}/api/diagnostics?timeframe=1M`),
    ]);

    assert.equal(stateRes.status, 200);
    assert.equal(historyRes.status, 200);
    assert.equal(chartsRes.status, 200);
    assert.equal(diagRes.status, 200);

    const state = (await stateRes.json()) as DashboardStatePayload;
    const history = (await historyRes.json()) as HistoryPageResponse;
    const charts = (await chartsRes.json()) as ChartAnalytics;
    const diag = (await diagRes.json()) as SyncDiagnostics;

    assert.equal(state.connectionState, 'LIVE');
    assert.equal(state.dataSourceMode, 'OFFICIAL_WINGO_AND_TRON');
    assert.equal(state.totalStoredRecords, 35);
    assert.equal(diag.apiRequestStatus, 'HTTP 200 OK');
    assert.ok(diag.lastSuccessfulApiResponseMs !== null);
    assert.equal(diag.latestReceivedPeriodId, makeIssue(35));
    assert.equal(diag.latestValidatedPeriodId, makeIssue(35));
    assert.equal(diag.latestDatabasePeriodId, makeIssue(35));
    assert.equal(diag.acceptedRecordsCount, 35);
    assert.equal(diag.rejectedRecordsCount, 0);
    assert.equal(diag.duplicateRecordsCount, 0);
    assert.equal(diag.connectionState, 'LIVE');
    assert.ok(diag.liveChartDataSource.includes('SQLite Canonical Validated'));
    assert.equal(diag.chartPointCount, 30);

    // Scenario 10: Compare latest 30 Live Chart points strictly 1:1 against latest 30 validated DB records
    assert.equal(history.records.length, 30);
    assert.equal(charts.dataSource, 'CANONICAL_DB_VALIDATED');
    assert.equal(charts.sampleSize, 30);
    assert.equal(charts.sequence.length, 30);
    assert.equal(charts.latestPeriodId, history.records[0].issueNumber);

    const expectedChronological = [...history.records].reverse();
    for (let i = 0; i < 30; i++) {
      const chartPt = charts.sequence[i];
      const dbRec = expectedChronological[i];
      assert.equal(chartPt.issueNumber, dbRec.issueNumber, `Mismatch issueNumber at index ${i}`);
      assert.equal(chartPt.number, dbRec.number, `Mismatch number at index ${i}`);
      assert.equal(chartPt.classification, dbRec.classification, `Mismatch classification at index ${i}`);
      assert.equal(chartPt.classification, classifyDigit(dbRec.number));
      assert.equal(chartPt.blockNumber, dbRec.blockNumber, `Mismatch blockNumber at index ${i}`);
      assert.equal(chartPt.blockTimestamp, dbRec.blockTimestamp, `Mismatch blockTimestamp at index ${i}`);
      assert.equal(chartPt.verificationStatus, 'OFFICIAL_SETTLED');
      assert.equal(chartPt.verificationStatus, dbRec.verificationStatus);
    }
  } finally {
    syncService.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('Scenario 2: API temporarily disconnected freezes chart and DB with zero fabricated results', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 40 * 60_000;
  let online = true;

  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchAuthoritativeSchedule: async () => {
        if (!online) throw new UpstreamHttpError('HTTP 403 Forbidden from draw.ar-lottery01.com', 403, 15);
        return {
          schedule: makeSchedule(21, now),
          metrics: { latencyMs: 12, httpStatus: 200, serverDateMs: now },
        };
      },
      fetchOfficialHistory: async () => {
        if (!online) throw new UpstreamHttpError('HTTP 403 Forbidden from draw.ar-lottery01.com', 403, 16);
        return {
          records: makeOfficialRecords(1, 20, baseTs),
          serviceTimeMs: now,
          receivedCount: 20,
          acceptedCount: 20,
          rejectedCount: 0,
          duplicateCount: 0,
          latestReceivedPeriodId: makeIssue(20),
          metrics: { latencyMs: 14, httpStatus: 200, serverDateMs: now },
        };
      },
    }),
  });

  try {
    await syncService.syncTimeframe('1M', 'manual');
    const beforeCharts = getDbChart30(db);
    const beforeSyncTs = syncService.getDashboardState('1M').lastSuccessfulSyncMs;
    assert.equal(beforeCharts.sampleSize, 20);
    assert.ok(beforeSyncTs !== null);

    // Disconnect API and poll multiple times
    online = false;
    await syncService.syncTimeframe('1M', 'manual');
    await syncService.syncTimeframe('1M', 'manual');
    await syncService.syncTimeframe('1M', 'manual');

    const state = syncService.getDashboardState('1M');
    const afterCharts = getDbChart30(db);
    const diag = syncService.getDiagnostics('1M');

    assert.equal(state.connectionState, 'DISCONNECTED');
    assert.equal(state.lastSuccessfulSyncMs, beforeSyncTs, 'Failed sync must NOT update lastSuccessfulSyncMs');
    assert.equal(diag.apiRequestStatus, 'HTTP 403');
    assert.equal(diag.connectionState, 'DISCONNECTED');
    assert.equal(state.totalStoredRecords, 20, 'Zero fabricated records may be added during disconnect');
    assert.deepEqual(
      afterCharts.sequence.map((p) => `${p.issueNumber}:${p.number}`),
      beforeCharts.sequence.map((p) => `${p.issueNumber}:${p.number}`),
      'Live Chart must stay frozen on exact verified points while disconnected',
    );
  } finally {
    syncService.stop();
    db.close();
  }
});

test('Scenario 3: API returning empty data marks STALE / EMPTY_RESPONSE and never generates fake records', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();

  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchAuthoritativeSchedule: async () => ({
        schedule: makeSchedule(5, now),
        metrics: { latencyMs: 10, httpStatus: 200, serverDateMs: now },
      }),
      fetchOfficialHistory: async () => ({
        records: [],
        serviceTimeMs: now,
        receivedCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        duplicateCount: 0,
        latestReceivedPeriodId: null,
        metrics: { latencyMs: 11, httpStatus: 200, serverDateMs: now },
      }),
    }),
  });

  try {
    await syncService.syncTimeframe('1M', 'manual');
    const state = syncService.getDashboardState('1M');
    const diag = syncService.getDiagnostics('1M');
    const charts = getDbChart30(db);

    assert.equal(state.connectionState, 'STALE');
    assert.equal(diag.apiRequestStatus, 'EMPTY_RESPONSE');
    assert.equal(state.totalStoredRecords, 0);
    assert.equal(charts.sampleSize, 0);
    assert.equal(charts.sequence.length, 0);
  } finally {
    syncService.stop();
    db.close();
  }
});

test('Scenario 4: API returning malformed data rejects corrupt rows and keeps DB/chart clean', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 20 * 60_000;

  const mixedPayload = {
    code: 0,
    msg: 'Succeed',
    serviceTime: now,
    data: {
      list: [
        makeRawHistoryItem(1, 7, baseTs),
        // Invalid digit > 9
        { ...makeRawHistoryItem(2, 3, baseTs), number: '99' },
        // Invalid blockNumber
        { ...makeRawHistoryItem(3, 5, baseTs), blockNumber: 0 },
        // Corrupt issueNumber
        { ...makeRawHistoryItem(4, 2, baseTs), issueNumber: 'BAD-ID' },
        // Valid item
        makeRawHistoryItem(5, 1, baseTs),
      ],
    },
  };
  const parsedMixed = parseHistoryResponse(mixedPayload, '1M', 'OFFICIAL_SETTLED');
  assert.equal(parsedMixed.receivedCount, 5);
  assert.equal(parsedMixed.acceptedCount, 2);
  assert.equal(parsedMixed.rejectedCount, 3);

  let mode: 'mixed' | 'corrupt_html' = 'mixed';
  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchAuthoritativeSchedule: async () => {
        if (mode === 'corrupt_html') {
          throw new UpstreamMalformedError('Malformed non-JSON response (<html>...)', 200, 14);
        }
        return {
          schedule: makeSchedule(6, now),
          metrics: { latencyMs: 11, httpStatus: 200, serverDateMs: now },
        };
      },
      fetchOfficialHistory: async () => {
        if (mode === 'corrupt_html') {
          throw new UpstreamMalformedError('Malformed non-JSON response (<html>...)', 200, 15);
        }
        return {
          records: parsedMixed.records,
          serviceTimeMs: parsedMixed.serviceTimeMs,
          receivedCount: parsedMixed.receivedCount,
          acceptedCount: parsedMixed.acceptedCount,
          rejectedCount: parsedMixed.rejectedCount,
          duplicateCount: parsedMixed.duplicateCount,
          latestReceivedPeriodId: parsedMixed.latestReceivedPeriodId,
          metrics: { latencyMs: 12, httpStatus: 200, serverDateMs: now },
        };
      },
    }),
  });

  try {
    await syncService.syncTimeframe('1M', 'manual');
    const diagAfterMixed = syncService.getDiagnostics('1M');
    const charts = getDbChart30(db);

    assert.equal(diagAfterMixed.acceptedRecordsCount, 2);
    assert.equal(diagAfterMixed.rejectedRecordsCount, 3);
    assert.equal(charts.sampleSize, 2);
    assert.deepEqual(
      charts.sequence.map((p) => p.issueNumber),
      [makeIssue(1), makeIssue(5)],
    );

    // Return totally corrupt non-JSON HTML payload
    mode = 'corrupt_html';
    await syncService.syncTimeframe('1M', 'manual');
    const stateCorrupt = syncService.getDashboardState('1M');
    const diagCorrupt = syncService.getDiagnostics('1M');
    assert.equal(stateCorrupt.connectionState, 'DISCONNECTED');
    assert.equal(diagCorrupt.apiRequestStatus, 'MALFORMED_RESPONSE');
    assert.equal(getDbChart30(db).sampleSize, 2, 'Corrupt payload must not pollute chart');
  } finally {
    syncService.stop();
    db.close();
  }
});

test('Scenario 5: Duplicate API records within a payload and across repeated polls are deduplicated', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 30 * 60_000;

  const rawWithDups = {
    code: 0,
    msg: 'Succeed',
    serviceTime: now,
    data: {
      list: [
        makeRawHistoryItem(10, 6, baseTs),
        makeRawHistoryItem(10, 6, baseTs), // exact duplicate in payload
        makeRawHistoryItem(11, 2, baseTs),
        makeRawHistoryItem(11, 2, baseTs), // exact duplicate in payload
        makeRawHistoryItem(12, 8, baseTs),
      ],
    },
  };
  const parsed = parseHistoryResponse(rawWithDups, '1M', 'OFFICIAL_SETTLED');
  assert.equal(parsed.acceptedCount, 3);
  assert.equal(parsed.duplicateCount, 2);

  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchAuthoritativeSchedule: async () => ({
        schedule: makeSchedule(13, now),
        metrics: { latencyMs: 10, httpStatus: 200, serverDateMs: now },
      }),
      fetchOfficialHistory: async () => ({
        records: parsed.records,
        serviceTimeMs: now,
        receivedCount: parsed.receivedCount,
        acceptedCount: parsed.acceptedCount,
        rejectedCount: parsed.rejectedCount,
        duplicateCount: parsed.duplicateCount,
        latestReceivedPeriodId: parsed.latestReceivedPeriodId,
        metrics: { latencyMs: 12, httpStatus: 200, serverDateMs: now },
      }),
    }),
  });

  try {
    // Poll 3 times with identical overlapping payload
    await syncService.syncTimeframe('1M', 'manual');
    await syncService.syncTimeframe('1M', 'manual');
    await syncService.syncTimeframe('1M', 'manual');

    const charts = getDbChart30(db);
    const diag = syncService.getDiagnostics('1M');

    assert.equal(db.getTotalResultCount('1M'), 3);
    assert.equal(charts.sampleSize, 3);
    assert.deepEqual(
      charts.sequence.map((p) => p.issueNumber),
      [makeIssue(10), makeIssue(11), makeIssue(12)],
    );
    assert.ok(diag.duplicateRecordsCount >= 8, `Expected cumulative duplicates >= 8, got ${diag.duplicateRecordsCount}`);
  } finally {
    syncService.stop();
    db.close();
  }
});

test('Scenario 6: Old or out-of-order records never break chronology or overwrite newer schedules', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 30 * 60_000;
  let scheduleSeq = 25;

  const scrambledRaw = {
    code: 0,
    msg: 'Succeed',
    serviceTime: now,
    data: {
      list: [
        makeRawHistoryItem(23, 9, baseTs),
        makeRawHistoryItem(20, 1, baseTs),
        makeRawHistoryItem(24, 4, baseTs),
        makeRawHistoryItem(21, 7, baseTs),
        makeRawHistoryItem(22, 0, baseTs),
      ],
    },
  };
  const parsedScrambled = parseHistoryResponse(scrambledRaw, '1M', 'OFFICIAL_SETTLED');

  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchAuthoritativeSchedule: async () => ({
        schedule: makeSchedule(scheduleSeq, now),
        metrics: { latencyMs: 10, httpStatus: 200, serverDateMs: now },
      }),
      fetchOfficialHistory: async () => ({
        records: parsedScrambled.records,
        serviceTimeMs: now,
        receivedCount: parsedScrambled.receivedCount,
        acceptedCount: parsedScrambled.acceptedCount,
        rejectedCount: 0,
        duplicateCount: 0,
        latestReceivedPeriodId: parsedScrambled.latestReceivedPeriodId,
        metrics: { latencyMs: 10, httpStatus: 200, serverDateMs: now },
      }),
    }),
  });

  try {
    await syncService.syncTimeframe('1M', 'manual');
    const charts = getDbChart30(db);
    // Must be strictly ascending chronological order
    assert.deepEqual(
      charts.sequence.map((p) => p.issueNumber),
      [makeIssue(20), makeIssue(21), makeIssue(22), makeIssue(23), makeIssue(24)],
    );

    // Attempt to send an OLDER schedule (seq 18 < 25) -> must NOT overwrite current schedule 25!
    scheduleSeq = 18;
    await syncService.syncTimeframe('1M', 'manual');
    const state = syncService.getDashboardState('1M');
    assert.equal(state.schedule?.current.issueNumber, makeIssue(25));
  } finally {
    syncService.stop();
    db.close();
  }
});

test('Scenario 7: API reconnection transitions DISCONNECTED -> LIVE and appends new validated records', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 30 * 60_000;
  let online = false;

  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchAuthoritativeSchedule: async () => {
        if (!online) throw new UpstreamHttpError('HTTP 503 Service Unavailable', 503, 19);
        return {
          schedule: makeSchedule(16, now),
          metrics: { latencyMs: 14, httpStatus: 200, serverDateMs: now },
        };
      },
      fetchOfficialHistory: async () => {
        if (!online) throw new UpstreamHttpError('HTTP 503 Service Unavailable', 503, 21);
        return {
          records: makeOfficialRecords(1, 15, baseTs),
          serviceTimeMs: now,
          receivedCount: 15,
          acceptedCount: 15,
          rejectedCount: 0,
          duplicateCount: 0,
          latestReceivedPeriodId: makeIssue(15),
          metrics: { latencyMs: 16, httpStatus: 200, serverDateMs: now },
        };
      },
    }),
  });

  try {
    await syncService.syncTimeframe('1M', 'manual');
    assert.equal(syncService.getDashboardState('1M').connectionState, 'DISCONNECTED');
    assert.equal(syncService.getDiagnostics('1M').lastSuccessfulApiResponseMs, null);

    // Reconnect API
    online = true;
    await syncService.syncTimeframe('1M', 'manual');

    const state = syncService.getDashboardState('1M');
    const diag = syncService.getDiagnostics('1M');
    assert.equal(state.connectionState, 'LIVE');
    assert.equal(diag.apiRequestStatus, 'HTTP 200 OK');
    assert.ok(diag.lastSuccessfulApiResponseMs !== null);
    assert.equal(state.totalStoredRecords, 15);
    assert.equal(getDbChart30(db).sampleSize, 15);
  } finally {
    syncService.stop();
    db.close();
  }
});

test('Scenario 8: Missing records gap detection and official recovery without duplicates', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 30 * 60_000;

  // Seed DB with a gap: issues 1..5 and 9..10 (missing 6, 7, 8)
  const fullTen = makeOfficialRecords(1, 10, baseTs);
  const gapped = fullTen.filter((r) => !['0006', '0007', '0008'].includes(r.issueNumber.slice(-4)));
  db.upsertSettledResults(gapped, now - 60_000, 'OFFICIAL_WINGO_AND_TRON');
  assert.equal(db.getTotalResultCount('1M'), 7);

  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchOfficialHistory: async () => ({
        records: fullTen,
        serviceTimeMs: now,
        receivedCount: 10,
        acceptedCount: 10,
        rejectedCount: 0,
        duplicateCount: 0,
        latestReceivedPeriodId: makeIssue(10),
        metrics: { latencyMs: 15, httpStatus: 200, serverDateMs: now },
      }),
    }),
  });

  try {
    const recoveryResult = await syncService.runRecovery('1M');
    assert.equal(recoveryResult.missingDetected, 3);
    assert.equal(recoveryResult.recovered, 3);
    assert.equal(db.getTotalResultCount('1M'), 10);

    const charts = getDbChart30(db);
    assert.equal(charts.sampleSize, 10);
    assert.deepEqual(
      charts.sequence.map((p) => p.issueNumber),
      [...fullTen].reverse().map((r) => r.issueNumber),
    );
  } finally {
    syncService.stop();
    db.close();
  }
});

test('Scenario 9: Page refresh preserves validated DB records, purges legacy fallback rows, and supports /api/ingest/official', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trx-refresh-test-'));
  const dbPath = path.join(tmpDir, 'trx.db');
  const now = Date.now();
  const baseTs = now - 40 * 60_000;

  try {
    // Session 1: ingest genuine official records via POST /api/ingest/official + inject 2 legacy fallback rows
    const db1 = new TrxDatabase(dbPath);
    const legacyRows = makeOfficialRecords(1, 2, baseTs).map((r) => ({
      ...r,
      verificationStatus: 'TRON_MAINNET_VERIFIED' as const,
    }));
    db1.upsertSettledResults(legacyRows, now - 120_000, 'TRON_MAINNET_DIRECT');

    const sync1 = new TrxSyncService(db1, { transport: makeTransport({}) });
    const app1 = createApiApp(db1, sync1);
    const server1 = await new Promise<ReturnType<typeof app1.listen>>((resolve) => {
      const srv = app1.listen(0, '127.0.0.1', () => resolve(srv));
    });

    try {
      const { port } = server1.address() as AddressInfo;
      const rawHistory = {
        code: 0,
        msg: 'Succeed',
        serviceTime: now,
        data: {
          list: Array.from({ length: 12 }, (_, idx) =>
            makeRawHistoryItem(10 + idx, (idx * 3 + 1) % 10, baseTs),
          ),
        },
      };
      const ingestRes = await fetch(`http://127.0.0.1:${port}/api/ingest/official`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          timeframe: '1M',
          schedule: makeRawSchedule(22, now),
          history: rawHistory,
        }),
      });
      assert.equal(ingestRes.status, 200);
      const ingestedState = (await ingestRes.json()) as DashboardStatePayload;
      assert.equal(ingestedState.connectionState, 'LIVE');
      assert.equal(ingestedState.totalStoredRecords, 14);
      assert.equal(ingestedState.diagnostics.acceptedRecordsCount, 14);
    } finally {
      sync1.stop();
      await new Promise<void>((resolve) => server1.close(() => resolve()));
      db1.close();
    }

    // Session 2 (Simulated server restart + page refresh): purge legacy rows, verify official rows remain intact
    const db2 = new TrxDatabase(dbPath);
    const purged = db2.purgeNonOfficialFallbackResults();
    assert.equal(purged, 2, 'Legacy TRON_MAINNET_VERIFIED fallback rows must be purged cleanly');

    const sync2 = new TrxSyncService(db2, { transport: makeTransport({}) });
    const app2 = createApiApp(db2, sync2);
    const server2 = await new Promise<ReturnType<typeof app2.listen>>((resolve) => {
      const srv = app2.listen(0, '127.0.0.1', () => resolve(srv));
    });

    try {
      const { port } = server2.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      const [histRes, chartRes, diagRes] = await Promise.all([
        fetch(`${base}/api/history?timeframe=1M&page=1&pageSize=30`),
        fetch(`${base}/api/charts?timeframe=1M&window=30`),
        fetch(`${base}/api/diagnostics?timeframe=1M`),
      ]);
      const hist = (await histRes.json()) as HistoryPageResponse;
      const chart = (await chartRes.json()) as ChartAnalytics;
      const diag = (await diagRes.json()) as SyncDiagnostics;

      assert.equal(hist.totalCount, 12);
      assert.equal(chart.sampleSize, 12);
      assert.equal(diag.latestDatabasePeriodId, makeIssue(21));
      assert.equal(diag.chartPointCount, 12);
      assert.deepEqual(
        chart.sequence.map((p) => `${p.issueNumber}:${p.number}:${p.classification}`),
        [...hist.records].reverse().map((r) => `${r.issueNumber}:${r.number}:${r.classification}`),
      );
    } finally {
      sync2.stop();
      await new Promise<void>((resolve) => server2.close(() => resolve()));
      db2.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('1M API client supports authorized 1M env overrides without affecting 3M/5M/10M and classifies Cloudflare 403', async () => {
  const http = await import('node:http');
  const now = Date.now();
  const baseTs = now - 35 * 60_000;
  let return403 = false;
  let capturedAuth: string | undefined;

  const mockUpstream = http.createServer((req, res) => {
    capturedAuth = req.headers.authorization;
    if (return403) {
      res.writeHead(403, {
        'content-type': 'text/html',
        server: 'cloudflare',
        'cf-ray': 'test123-TPE',
      });
      res.end('<html><title>403 Forbidden</title></html>');
      return;
    }
    if (req.url?.startsWith('/schedule')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(makeRawSchedule(31, now)));
      return;
    }
    if (req.url?.startsWith('/history')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 0,
          msg: 'Succeed',
          serviceTime: now,
          data: {
            list: Array.from({ length: 30 }, (_, idx) =>
              makeRawHistoryItem(idx + 1, (idx * 3 + 2) % 10, baseTs),
            ),
          },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockUpstream.listen(0, '127.0.0.1', () => resolve()));
  const prevSched = process.env.TRX_WINGO_1M_SCHEDULE_URL;
  const prevHist = process.env.TRX_WINGO_1M_HISTORY_URL;
  const prevAuth = process.env.TRX_WINGO_1M_AUTH_HEADER;

  try {
    const { port } = mockUpstream.address() as AddressInfo;
    process.env.TRX_WINGO_1M_SCHEDULE_URL = `http://127.0.0.1:${port}/schedule`;
    process.env.TRX_WINGO_1M_HISTORY_URL = `http://127.0.0.1:${port}/history`;
    process.env.TRX_WINGO_1M_AUTH_HEADER = 'Bearer test-authorized-token';

    // 3M, 5M, 10M must stay completely untouched
    assert.ok(resolveTimeframeEndpoints('3M').scheduleUrl.includes('TrxWinGo_3M.json'));
    assert.ok(resolveTimeframeEndpoints('5M').scheduleUrl.includes('TrxWinGo_5M.json'));
    assert.ok(resolveTimeframeEndpoints('10M').scheduleUrl.includes('TrxWinGo_10M.json'));
    assert.equal(resolveTimeframeEndpoints('3M').authHeader, null);

    // 1M fetches and validates real JSON with optional Authorization header
    const schedRes = await fetchAuthoritativeSchedule('1M');
    const histRes = await fetchOfficialHistory('1M');
    assert.equal(capturedAuth, 'Bearer test-authorized-token');
    assert.equal(schedRes.schedule.current.issueNumber, makeIssue(31));
    assert.equal(histRes.records.length, 30);

    // When Cloudflare returns HTTP 403, UpstreamHttpError reports exact edge restriction
    return403 = true;
    await assert.rejects(
      () => fetchAuthoritativeSchedule('1M'),
      (err: unknown) =>
        err instanceof UpstreamHttpError &&
        err.httpStatus === 403 &&
        err.message.includes('Cloudflare edge IP/region restriction'),
    );
  } finally {
    if (prevSched === undefined) delete process.env.TRX_WINGO_1M_SCHEDULE_URL;
    else process.env.TRX_WINGO_1M_SCHEDULE_URL = prevSched;
    if (prevHist === undefined) delete process.env.TRX_WINGO_1M_HISTORY_URL;
    else process.env.TRX_WINGO_1M_HISTORY_URL = prevHist;
    if (prevAuth === undefined) delete process.env.TRX_WINGO_1M_AUTH_HEADER;
    else process.env.TRX_WINGO_1M_AUTH_HEADER = prevAuth;
    await new Promise<void>((resolve) => mockUpstream.close(() => resolve()));
  }
});

test('Rule 8: Current and next pending periods are NEVER stored as completed results or plotted on Live Chart', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 20 * 60_000;
  const syncService = new TrxSyncService(db, { transport: makeTransport({}) });

  try {
    // Schedule current = seq 6; history erroneously includes seq 6 (current) and seq 7 (next)
    const rawSchedule = makeRawSchedule(6, now);
    const rawHistory = {
      code: 0,
      msg: 'Succeed',
      serviceTime: now,
      data: {
        list: [
          makeRawHistoryItem(7, 9, baseTs), // NEXT pending period -> MUST reject
          makeRawHistoryItem(6, 8, baseTs), // CURRENT active period -> MUST reject
          makeRawHistoryItem(5, 4, baseTs),
          makeRawHistoryItem(4, 2, baseTs),
          makeRawHistoryItem(3, 7, baseTs),
        ],
      },
    };

    const state = await syncService.ingestOfficialPayload('1M', rawSchedule, rawHistory);
    const charts = getDbChart30(db);
    const diag = syncService.getDiagnostics('1M');

    assert.equal(state.connectionState, 'LIVE');
    assert.equal(state.totalStoredRecords, 3);
    assert.equal(diag.latestDatabasePeriodId, makeIssue(5));
    assert.equal(diag.rejectedRecordsCount, 2);
    assert.deepEqual(
      charts.sequence.map((p) => p.issueNumber),
      [makeIssue(3), makeIssue(4), makeIssue(5)],
    );

    // Payload with ONLY current/next pending periods must store 0 new rows and mark STALE
    const pendingOnlyHistory = {
      code: 0,
      msg: 'Succeed',
      serviceTime: now,
      data: {
        list: [makeRawHistoryItem(6, 8, baseTs), makeRawHistoryItem(7, 9, baseTs)],
      },
    };
    const staleState = await syncService.ingestOfficialPayload('1M', rawSchedule, pendingOnlyHistory);
    assert.equal(staleState.connectionState, 'STALE');
    assert.equal(staleState.totalStoredRecords, 3);
  } finally {
    syncService.stop();
    db.close();
  }
});

test('POST /api/ingest/official enforces optional TRX_WINGO_INGEST_TOKEN and protects active 1M ingest from background 403 polls', async () => {
  const db = new TrxDatabase(':memory:');
  const now = Date.now();
  const baseTs = now - 20 * 60_000;
  let serverPollAttempts = 0;

  const syncService = new TrxSyncService(db, {
    transport: makeTransport({
      fetchAuthoritativeSchedule: async () => {
        serverPollAttempts++;
        throw new UpstreamHttpError('HTTP 403 Forbidden from draw.ar-lottery01.com', 403, 12);
      },
    }),
  });
  const app = createApiApp(db, syncService);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const prevToken = process.env.TRX_WINGO_INGEST_TOKEN;
  process.env.TRX_WINGO_INGEST_TOKEN = 'test-ingest-secret-token-123';

  try {
    const { port } = server.address() as AddressInfo;
    const endpoint = `http://127.0.0.1:${port}/api/ingest/official`;
    const body = JSON.stringify({
      timeframe: '1M',
      schedule: makeRawSchedule(10, now),
      history: {
        code: 0,
        msg: 'Succeed',
        serviceTime: now,
        data: {
          list: [makeRawHistoryItem(9, 6, baseTs), makeRawHistoryItem(8, 2, baseTs)],
        },
      },
    });

    // Missing token -> 401
    const noTokenRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(noTokenRes.status, 401);

    // Wrong token -> 401
    const wrongTokenRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ingest-token': 'wrong-token' },
      body,
    });
    assert.equal(wrongTokenRes.status, 401);

    // Valid x-ingest-token -> 200
    const okHeaderRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ingest-token': 'test-ingest-secret-token-123' },
      body,
    });
    assert.equal(okHeaderRes.status, 200);
    const state1 = (await okHeaderRes.json()) as DashboardStatePayload;
    assert.equal(state1.connectionState, 'LIVE');
    assert.equal(state1.totalStoredRecords, 2);

    // Background poll immediately after fresh 1M ingest must NOT stomp LIVE with Cloud Run 403
    await syncService.syncTimeframe('1M', 'poll');
    assert.equal(serverPollAttempts, 0);
    assert.equal(syncService.getDashboardState('1M').connectionState, 'LIVE');

    // Valid Authorization: Bearer -> 200
    const okBearerRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-ingest-secret-token-123',
      },
      body,
    });
    assert.equal(okBearerRes.status, 200);
  } finally {
    if (prevToken === undefined) delete process.env.TRX_WINGO_INGEST_TOKEN;
    else process.env.TRX_WINGO_INGEST_TOKEN = prevToken;
    syncService.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('Browser 1M read-only validator accepts valid completed JSON and rejects 403 HTML, CORS errors, and current-only payloads', async () => {
  const now = Date.now();
  const baseTs = now - 20 * 60_000;

  // 1. Valid HTTP 200 JSON
  const validFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('GetHistoryIssuePage')) {
      return new Response(
        JSON.stringify({
          code: 0,
          msg: 'Succeed',
          serviceTime: now,
          data: {
            list: [
              makeRawHistoryItem(10, 5, baseTs), // current period -> filtered out
              makeRawHistoryItem(9, 7, baseTs),
              makeRawHistoryItem(8, 1, baseTs),
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify(makeRawSchedule(10, now)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const okProbe = await fetchAndValidateBrowser1MPayload(validFetch);
  assert.equal(okProbe.ok, true);
  if (okProbe.ok) {
    assert.equal(okProbe.completedCount, 2);
    assert.equal(okProbe.currentIssueNumber, makeIssue(10));
  }

  // 2. Cloudflare HTTP 403 HTML response
  const cf403Fetch: typeof fetch = async () =>
    new Response('<html><title>403 Forbidden</title></html>', {
      status: 403,
      headers: { 'content-type': 'text/html' },
    });
  const cfProbe = await fetchAndValidateBrowser1MPayload(cf403Fetch);
  assert.equal(cfProbe.ok, false);
  if (!cfProbe.ok) {
    assert.equal(cfProbe.reason, 'HTTP_ERROR');
    assert.equal(cfProbe.httpStatus, 403);
  }

  // 3. HTTP 200 HTML non-JSON response
  const html200Fetch: typeof fetch = async () =>
    new Response('<!doctype html><html><body>Challenge</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  const htmlProbe = await fetchAndValidateBrowser1MPayload(html200Fetch);
  assert.equal(htmlProbe.ok, false);
  if (!htmlProbe.ok) {
    assert.equal(htmlProbe.reason, 'NON_JSON');
  }

  // 4. CORS / network TypeError
  const corsFetch: typeof fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  const corsProbe = await fetchAndValidateBrowser1MPayload(corsFetch);
  assert.equal(corsProbe.ok, false);
  if (!corsProbe.ok) {
    assert.equal(corsProbe.reason, 'CORS_OR_NETWORK');
    assert.equal(corsProbe.httpStatus, null);
  }

  // 5. Valid JSON containing ONLY current/future pending period -> rejected
  const currentOnlyFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('GetHistoryIssuePage')) {
      return new Response(
        JSON.stringify({
          code: 0,
          msg: 'Succeed',
          serviceTime: now,
          data: { list: [makeRawHistoryItem(10, 5, baseTs)] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify(makeRawSchedule(10, now)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const currentOnlyProbe = await fetchAndValidateBrowser1MPayload(currentOnlyFetch);
  assert.equal(currentOnlyProbe.ok, false);
  if (!currentOnlyProbe.ok) {
    assert.equal(currentOnlyProbe.reason, 'VALIDATION_ERROR');
  }
});

