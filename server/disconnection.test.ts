import test from 'node:test';
import assert from 'node:assert/strict';
import { TrxDatabase } from './db.ts';
import { TrxSyncService, type SyncTransport } from './syncService.ts';
import { UpstreamHttpError } from './apiClient.ts';
import { buildTronDirectSchedule, classifyDigit, deriveWinGoColor } from '../shared/wingo.ts';
import type { AuthoritativeSchedule, SettledResultRecord } from '../shared/types.ts';
import type { TronMainnetBlockData } from './tronClient.ts';

const BASE_MS = Date.UTC(2026, 11, 7, 5, 0, 0);

function makeRecord(
  issueNumber: string,
  digit: number,
  blockNumber: number,
  ts: number,
  verificationStatus: SettledResultRecord['verificationStatus'] = 'OFFICIAL_SETTLED',
): SettledResultRecord {
  return {
    timeframe: '1M',
    gameCode: 'TrxWinGo_1M',
    issueNumber,
    number: digit,
    classification: classifyDigit(digit),
    color: deriveWinGoColor(digit),
    premium: String(digit),
    sumValue: digit,
    blockNumber,
    blockId: `${String(blockNumber).padStart(63, '0')}${digit}`,
    blockTimestamp: ts,
    verificationStatus,
    settledAtMs: ts,
  };
}

function makeTronBlock(blockNumber: number, ts: number, digit: number): TronMainnetBlockData {
  return {
    blockNumber,
    fullBlockId: `${String(blockNumber).padStart(63, '0')}${digit}`,
    blockTimestamp: ts,
    txCount: 42,
    txIds: [`${String(blockNumber).padStart(64, 'a')}`],
    latencyMs: 35,
  };
}

function seedHistory(db: TrxDatabase, count: number, startMs: number): SettledResultRecord[] {
  const recs: SettledResultRecord[] = [];
  for (let i = 0; i < count; i++) {
    const slotStart = startMs - (count - i) * 60_000;
    const sched = buildTronDirectSchedule('1M', slotStart + 5_000);
    const digit = (i * 3 + 2) % 10;
    recs.push(makeRecord(sched.current.issueNumber, digit, 88700000 + i * 20, slotStart + 60_000));
  }
  db.upsertSettledResults(recs, startMs, 'OFFICIAL_WINGO_AND_TRON');
  return recs;
}

function makeScheduleAt(nowMs: number): AuthoritativeSchedule {
  const sched = buildTronDirectSchedule('1M', nowMs);
  return { ...sched, sourceMode: 'OFFICIAL_WINGO_AND_TRON' };
}

function createNoopTronTransport(nowRef: { value: number }): Pick<
  SyncTransport,
  'fetchLatestTronBlock' | 'fetchTronBlockByNumber' | 'fetchTronBlockRange' | 'correlatePeriodToTronBlock'
> {
  return {
    fetchLatestTronBlock: async () => makeTronBlock(88710000, nowRef.value - 2000, 7),
    fetchTronBlockByNumber: async (num) => makeTronBlock(num, nowRef.value - 2000, 7),
    fetchTronBlockRange: async () => ({ blocks: [], missingBlockNumbers: [] }),
    correlatePeriodToTronBlock: async () => null,
  };
}

test('Scenario 1: API disconnects after two valid results -> stops generating results & halts predictions/evaluations', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  let callCount = 0;

  const sched1 = makeScheduleAt(BASE_MS + 10_000);
  const sched2 = makeScheduleAt(BASE_MS + 70_000);
  const rec1 = makeRecord(sched1.previous.issueNumber, 7, 88710100, sched1.previous.endTime);
  const rec2 = makeRecord(sched2.previous.issueNumber, 2, 88710120, sched2.previous.endTime);

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => {
        callCount++;
        if (callCount === 1) return { schedule: sched1, metrics: { latencyMs: 20, httpStatus: 200, serverDateMs: null } };
        if (callCount === 2) return { schedule: sched2, metrics: { latencyMs: 20, httpStatus: 200, serverDateMs: null } };
        throw new Error('ECONNREFUSED: upstream API disconnected');
      },
      fetchOfficialHistory: async () => {
        if (callCount === 1) return { records: [rec1], serviceTimeMs: nowRef.value, metrics: { latencyMs: 20, httpStatus: 200, serverDateMs: null } };
        if (callCount === 2) return { records: [rec2, rec1], serviceTimeMs: nowRef.value, metrics: { latencyMs: 20, httpStatus: 200, serverDateMs: null } };
        throw new Error('ECONNREFUSED: upstream API disconnected');
      },
    },
  });

  // Sync 1 & Sync 2: valid results arrive
  await service.syncTimeframe('1M');
  assert.equal(db.getTotalResultCount('1M'), 1);
  assert.equal(service.getDashboardState('1M').connectionState, 'LIVE');

  nowRef.value = BASE_MS + 70_000;
  await service.syncTimeframe('1M');
  assert.equal(db.getTotalResultCount('1M'), 2);
  assert.equal(service.getDashboardState('1M').connectionState, 'LIVE');
  assert.equal(service.getDashboardState('1M').lastProcessedPeriodId, rec2.issueNumber);

  // Sync 3 & Sync 4: API disconnected
  nowRef.value = BASE_MS + 130_000;
  await service.syncTimeframe('1M');
  await service.syncTimeframe('1M');

  const offlineState = service.getDashboardState('1M');
  assert.equal(offlineState.connectionState, 'DISCONNECTED');
  assert.equal(offlineState.totalStoredRecords, 2, 'Must NOT fabricate any new results after disconnect');
  assert.equal(offlineState.prediction.status, 'UNVERIFIED');
  assert.equal(offlineState.prediction.predicted, null);
  assert.equal(offlineState.prediction.predictionOutcome, null, 'Must NEVER show WIN/LOSS when disconnected');
  assert.equal(offlineState.lastProcessedPeriodId, rec2.issueNumber);
  db.close();
});

test('Scenario 2: API returns an HTTP 500 error -> marks DISCONNECTED and preserves data cleanly', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  seedHistory(db, 20, BASE_MS);

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => {
        throw new UpstreamHttpError('HTTP 500 Internal Server Error', 500, 120);
      },
      fetchOfficialHistory: async () => {
        throw new UpstreamHttpError('HTTP 500 Internal Server Error', 500, 120);
      },
    },
  });

  await service.syncTimeframe('1M');
  const state = service.getDashboardState('1M');

  assert.equal(state.connectionState, 'DISCONNECTED');
  assert.equal(state.consecutiveFailures, 1);
  assert.equal(state.totalStoredRecords, 20);
  assert.equal(state.lastFreshDataMs, null);
  assert.equal(state.prediction.status, 'UNVERIFIED');
  assert.equal(state.prediction.predicted, null);
  assert.match(state.lastError ?? '', /500/);
  db.close();
});

test('Scenario 3: API returns empty data ([]) -> treated as STALE, never LIVE, zero fabricated results', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  const sched = makeScheduleAt(nowRef.value);

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => ({
        schedule: sched,
        metrics: { latencyMs: 15, httpStatus: 200, serverDateMs: null },
      }),
      fetchOfficialHistory: async () => ({
        records: [],
        serviceTimeMs: nowRef.value,
        metrics: { latencyMs: 15, httpStatus: 200, serverDateMs: null },
      }),
    },
  });

  await service.syncTimeframe('1M');
  const state = service.getDashboardState('1M');

  assert.equal(state.connectionState, 'STALE');
  assert.equal(state.totalStoredRecords, 0);
  assert.equal(state.lastFreshDataMs, null);
  assert.equal(state.prediction.status, 'UNVERIFIED');
  assert.equal(state.prediction.predicted, null);
  assert.match(state.freshnessReason ?? '', /empty data/i);
  db.close();
});

test('Scenario 4: API returns an old period repeatedly past its endTime -> detected as STALE, no fake advancement', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  seedHistory(db, 20, BASE_MS);

  const oldSched = makeScheduleAt(BASE_MS + 10_000);
  const oldRec = makeRecord(oldSched.previous.issueNumber, 6, 88710200, oldSched.previous.endTime);

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => ({
        schedule: oldSched,
        metrics: { latencyMs: 20, httpStatus: 200, serverDateMs: null },
      }),
      fetchOfficialHistory: async () => ({
        records: [oldRec],
        serviceTimeMs: nowRef.value,
        metrics: { latencyMs: 20, httpStatus: 200, serverDateMs: null },
      }),
    },
  });

  // First sync inside valid window -> LIVE
  await service.syncTimeframe('1M');
  const liveState = service.getDashboardState('1M');
  assert.equal(liveState.connectionState, 'LIVE');
  const firstFreshMs = liveState.lastFreshDataMs;

  // Clock advances 90s past oldSched.current.endTime, yet API keeps returning oldSched
  nowRef.value = oldSched.current.endTime + 30_000;
  await service.syncTimeframe('1M');
  const staleState = service.getDashboardState('1M');

  assert.equal(staleState.connectionState, 'STALE');
  assert.equal(staleState.lastFreshDataMs, firstFreshMs, 'Must NOT refresh lastFreshDataMs on repeated old period');
  assert.equal(staleState.schedule?.current.issueNumber, oldSched.current.issueNumber);
  assert.equal(staleState.prediction.status, 'UNVERIFIED');
  assert.equal(staleState.prediction.predicted, null);
  assert.match(staleState.freshnessReason ?? '', /expired period/i);
  db.close();
});

test('Scenario 5: API returns duplicate results -> idempotent storage, single evaluation, single notification', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  seedHistory(db, 20, BASE_MS);

  const sched1 = makeScheduleAt(BASE_MS + 10_000);
  const sched2 = makeScheduleAt(BASE_MS + 70_000);
  const prevRec = makeRecord(sched1.previous.issueNumber, 4, 88710300, sched1.previous.endTime);
  const settledP1 = makeRecord(sched1.current.issueNumber, 8, 88710320, sched1.current.endTime);

  let phase = 1;
  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => ({
        schedule: phase === 1 ? sched1 : sched2,
        metrics: { latencyMs: 15, httpStatus: 200, serverDateMs: null },
      }),
      fetchOfficialHistory: async () => ({
        // Return duplicates deliberately in the same batch and across repeated calls
        records: phase === 1 ? [prevRec, prevRec] : [settledP1, settledP1, prevRec],
        serviceTimeMs: nowRef.value,
        metrics: { latencyMs: 15, httpStatus: 200, serverDateMs: null },
      }),
    },
  });

  await service.syncTimeframe('1M');
  const lockedP1 = db.getPredictionForPeriod('1M', sched1.current.issueNumber);
  assert.ok(lockedP1, 'Prediction for P1 must be locked');
  assert.equal(lockedP1.status, 'PENDING');
  const countAfterPhase1 = db.getTotalResultCount('1M');

  // Phase 2: P1 settles with duplicates returned across 3 consecutive polls
  phase = 2;
  nowRef.value = BASE_MS + 70_000;
  await service.syncTimeframe('1M');
  await service.syncTimeframe('1M');
  await service.syncTimeframe('1M');

  assert.equal(db.getTotalResultCount('1M'), countAfterPhase1 + 1, 'Duplicate results must not create duplicate rows');
  const evaluatedP1 = db.getPredictionForPeriod('1M', sched1.current.issueNumber);
  assert.ok(evaluatedP1 && (evaluatedP1.status === 'WIN' || evaluatedP1.status === 'LOSS'));
  const evalSummary = db.getEvaluationSummary('1M');
  assert.equal(evalSummary.totalEvaluated, 1, 'Prediction must be evaluated exactly once');

  const notifs = db
    .getUnacknowledgedNotifications('1M', 20)
    .filter((n) => n.periodId === sched1.current.issueNumber);
  assert.equal(notifs.length, 1, 'Notification must fire exactly once even with duplicate API responses');
  db.close();
});

test('Scenario 6: API returns out-of-order history -> canonical ordering, accurate latest period, exact evaluation', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 185_000 };

  const s1 = makeScheduleAt(BASE_MS + 5_000);
  const s2 = makeScheduleAt(BASE_MS + 65_000);
  const s3 = makeScheduleAt(BASE_MS + 125_000);
  const s4 = makeScheduleAt(BASE_MS + 185_000);

  const r1 = makeRecord(s1.current.issueNumber, 1, 88710400, s1.current.endTime);
  const r2 = makeRecord(s2.current.issueNumber, 6, 88710420, s2.current.endTime);
  const r3 = makeRecord(s3.current.issueNumber, 9, 88710440, s3.current.endTime);

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => ({
        schedule: s4,
        metrics: { latencyMs: 15, httpStatus: 200, serverDateMs: null },
      }),
      // Deliberately scrambled order: [r2, r3, r1]
      fetchOfficialHistory: async () => ({
        records: [r2, r3, r1],
        serviceTimeMs: nowRef.value,
        metrics: { latencyMs: 15, httpStatus: 200, serverDateMs: null },
      }),
    },
  });

  await service.syncTimeframe('1M');
  const state = service.getDashboardState('1M');

  assert.equal(state.totalStoredRecords, 3);
  assert.equal(state.lastProcessedPeriodId, r3.issueNumber, 'lastProcessedPeriodId must be highest canonical issueNumber');
  assert.equal(state.latestResult?.issueNumber, r3.issueNumber);

  const chronological = db.getRecentSettledRecords('1M', 10);
  assert.deepEqual(
    chronological.map((r) => r.issueNumber),
    [r1.issueNumber, r2.issueNumber, r3.issueNumber],
    'DB records must always be chronologically ordered',
  );
  db.close();
});

test('Scenario 7: Cached data remains after disconnection -> preserved read-only, never masquerades as live', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  seedHistory(db, 25, BASE_MS);

  const sched = makeScheduleAt(nowRef.value);
  const prevRec = makeRecord(sched.previous.issueNumber, 7, 88710500, sched.previous.endTime);
  let online = true;

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => {
        if (!online) throw new Error('Network unreachable');
        return { schedule: sched, metrics: { latencyMs: 12, httpStatus: 200, serverDateMs: null } };
      },
      fetchOfficialHistory: async () => {
        if (!online) throw new Error('Network unreachable');
        return { records: [prevRec], serviceTimeMs: nowRef.value, metrics: { latencyMs: 12, httpStatus: 200, serverDateMs: null } };
      },
    },
  });

  await service.syncTimeframe('1M');
  const beforeDisconnect = service.getDashboardState('1M');
  assert.equal(beforeDisconnect.connectionState, 'LIVE');
  assert.ok(beforeDisconnect.prediction.predicted === 'BIG' || beforeDisconnect.prediction.predicted === 'SMALL');
  const savedSyncMs = beforeDisconnect.lastSuccessfulSyncMs;
  const savedCount = beforeDisconnect.totalStoredRecords;

  // Disconnect upstream
  online = false;
  nowRef.value += 5_000;
  await service.syncTimeframe('1M');
  const afterDisconnect = service.getDashboardState('1M');

  assert.equal(afterDisconnect.connectionState, 'DISCONNECTED');
  assert.equal(afterDisconnect.totalStoredRecords, savedCount, 'Cached verified records remain preserved');
  assert.equal(afterDisconnect.latestResult?.issueNumber, prevRec.issueNumber, 'Last verified result preserved');
  assert.equal(afterDisconnect.lastSuccessfulSyncMs, savedSyncMs, 'Last successful sync timestamp stays frozen');
  assert.equal(afterDisconnect.prediction.status, 'UNVERIFIED');
  assert.equal(afterDisconnect.prediction.predicted, null, 'Cached prediction must NOT masquerade as live');
  assert.equal(afterDisconnect.prediction.predictionOutcome, null);
  db.close();
});

test('Scenario 8: API reconnects after failure -> transitions DISCONNECTED -> RECOVERING -> LIVE only on fresh response', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  seedHistory(db, 20, BASE_MS);

  const sched = makeScheduleAt(nowRef.value);
  const prevRec = makeRecord(sched.previous.issueNumber, 5, 88710600, sched.previous.endTime);

  let mode: 'fail' | 'hang_then_recover' = 'fail';
  let releaseRecovery!: () => void;

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => {
        if (mode === 'fail') throw new Error('Connection reset');
        await new Promise<void>((resolve) => {
          releaseRecovery = resolve;
        });
        return { schedule: sched, metrics: { latencyMs: 18, httpStatus: 200, serverDateMs: null } };
      },
      fetchOfficialHistory: async () => {
        if (mode === 'fail') throw new Error('Connection reset');
        return { records: [prevRec], serviceTimeMs: nowRef.value, metrics: { latencyMs: 18, httpStatus: 200, serverDateMs: null } };
      },
    },
  });

  // Initial failure -> DISCONNECTED
  await service.syncTimeframe('1M');
  assert.equal(service.getDashboardState('1M').connectionState, 'DISCONNECTED');

  // Reconnection attempt starts -> must report RECOVERING while in flight
  mode = 'hang_then_recover';
  nowRef.value += 4_000;
  const recoveryPromise = service.syncTimeframe('1M');
  await new Promise((r) => setTimeout(r, 10));

  const midRecovery = service.getDashboardState('1M');
  assert.equal(midRecovery.connectionState, 'RECOVERING');
  assert.equal(midRecovery.prediction.status, 'UNVERIFIED');
  assert.equal(midRecovery.prediction.predicted, null);

  // Fresh validated response resolves -> transitions cleanly to LIVE
  releaseRecovery();
  await recoveryPromise;

  const liveAfterRecovery = service.getDashboardState('1M');
  assert.equal(liveAfterRecovery.connectionState, 'LIVE');
  assert.equal(liveAfterRecovery.consecutiveFailures, 0);
  assert.equal(liveAfterRecovery.lastError, null);
  assert.ok(liveAfterRecovery.prediction.predicted === 'BIG' || liveAfterRecovery.prediction.predicted === 'SMALL');
  db.close();
});

test('Scenario 9: New period starts while API is disconnected -> does NOT locally advance period or lock prediction', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  seedHistory(db, 20, BASE_MS);

  const sched1 = makeScheduleAt(BASE_MS + 10_000);
  const prevRec = makeRecord(sched1.previous.issueNumber, 3, 88710700, sched1.previous.endTime);
  let online = true;

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => {
        if (!online) throw new Error('Offline');
        return { schedule: sched1, metrics: { latencyMs: 10, httpStatus: 200, serverDateMs: null } };
      },
      fetchOfficialHistory: async () => {
        if (!online) throw new Error('Offline');
        return { records: [prevRec], serviceTimeMs: nowRef.value, metrics: { latencyMs: 10, httpStatus: 200, serverDateMs: null } };
      },
    },
  });

  await service.syncTimeframe('1M');
  assert.equal(service.getDashboardState('1M').connectionState, 'LIVE');
  const countBeforeOffline = db.getTotalResultCount('1M');

  // Disconnect and advance virtual wall clock by +120s (2 full new periods pass while offline!)
  online = false;
  nowRef.value = BASE_MS + 130_000;
  await service.syncTimeframe('1M');

  const stateDuringNewPeriodOffline = service.getDashboardState('1M');
  assert.equal(stateDuringNewPeriodOffline.connectionState, 'DISCONNECTED');
  assert.equal(
    stateDuringNewPeriodOffline.schedule?.current.issueNumber,
    sched1.current.issueNumber,
    'Schedule must NEVER advance locally via wall clock while disconnected',
  );
  assert.equal(stateDuringNewPeriodOffline.totalStoredRecords, countBeforeOffline);
  assert.equal(stateDuringNewPeriodOffline.prediction.status, 'UNVERIFIED');
  assert.equal(stateDuringNewPeriodOffline.prediction.predicted, null);
  assert.equal(stateDuringNewPeriodOffline.prediction.predictionOutcome, null);

  // Confirm NO prediction was locked for the unverified new period
  const futureSched = makeScheduleAt(BASE_MS + 130_000);
  assert.equal(db.getPredictionForPeriod('1M', futureSched.current.issueNumber), null);
  db.close();
});

test('Scenario 10: Valid result arrives after delayed response -> evaluates exact locked period ONCE and resumes LIVE', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  seedHistory(db, 20, BASE_MS);

  const sched1 = makeScheduleAt(BASE_MS + 10_000);
  const sched2 = makeScheduleAt(BASE_MS + 70_000);
  const prevRec = makeRecord(sched1.previous.issueNumber, 2, 88710800, sched1.previous.endTime);

  let mode: 'p1_open' | 'delayed_outage' | 'p1_delayed_settled' = 'p1_open';
  let lockedPredictionValue: 'BIG' | 'SMALL' = 'BIG';

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    enableTronDirectFallback: false,
    transport: {
      ...createNoopTronTransport(nowRef),
      fetchAuthoritativeSchedule: async () => {
        if (mode === 'p1_open') {
          return { schedule: sched1, metrics: { latencyMs: 10, httpStatus: 200, serverDateMs: null } };
        }
        if (mode === 'delayed_outage') {
          throw new Error('Request timed out');
        }
        return { schedule: sched2, metrics: { latencyMs: 25, httpStatus: 200, serverDateMs: null } };
      },
      fetchOfficialHistory: async () => {
        if (mode === 'p1_open') {
          return { records: [prevRec], serviceTimeMs: nowRef.value, metrics: { latencyMs: 10, httpStatus: 200, serverDateMs: null } };
        }
        if (mode === 'delayed_outage') {
          throw new Error('Request timed out');
        }
        // Choose actual digit matching lockedPredictionValue to deterministically verify exact WIN
        const winningDigit = lockedPredictionValue === 'BIG' ? 8 : 2;
        const settledP1 = makeRecord(
          sched1.current.issueNumber,
          winningDigit,
          88710820,
          sched1.current.endTime,
        );
        return {
          records: [settledP1, prevRec],
          serviceTimeMs: nowRef.value,
          metrics: { latencyMs: 25, httpStatus: 200, serverDateMs: null },
        };
      },
    },
  });

  // 1. Period 1 opens and locks prediction
  await service.syncTimeframe('1M');
  const locked = db.getPredictionForPeriod('1M', sched1.current.issueNumber);
  assert.ok(locked && locked.status === 'PENDING');
  lockedPredictionValue = locked.predictionValue;

  // 2. Period 1 closes, API times out / delays for 25s -> must NOT prematurely evaluate
  mode = 'delayed_outage';
  nowRef.value = sched1.current.endTime + 25_000;
  await service.syncTimeframe('1M');

  assert.equal(service.getDashboardState('1M').connectionState, 'DISCONNECTED');
  assert.equal(db.getPredictionForPeriod('1M', sched1.current.issueNumber)?.status, 'PENDING');
  assert.equal(db.getEvaluationSummary('1M').totalEvaluated, 0);

  // 3. Delayed valid response arrives with P1 settled and P2 active -> evaluates P1 ONCE & resumes LIVE
  mode = 'p1_delayed_settled';
  nowRef.value = BASE_MS + 75_000;
  await service.syncTimeframe('1M');

  const recoveredState = service.getDashboardState('1M');
  assert.equal(recoveredState.connectionState, 'LIVE');
  assert.equal(recoveredState.schedule?.current.issueNumber, sched2.current.issueNumber);
  assert.equal(recoveredState.lastProcessedPeriodId, sched1.current.issueNumber);

  const evaluatedP1 = db.getPredictionForPeriod('1M', sched1.current.issueNumber);
  assert.equal(evaluatedP1?.status, 'WIN');
  assert.equal(db.getEvaluationSummary('1M').wins, 1);
  assert.equal(db.getEvaluationSummary('1M').totalEvaluated, 1);
  db.close();
});

test('TRON Mainnet Direct mode: RPC failure NEVER falls back to stale cached block and stale block marks STALE', async () => {
  const db = new TrxDatabase(':memory:');
  const nowRef = { value: BASE_MS + 10_000 };
  seedHistory(db, 36, BASE_MS);

  const freshHead = makeTronBlock(88720000, BASE_MS + 8_000, 6);
  const sched1 = buildTronDirectSchedule('1M', freshHead.blockTimestamp);
  const prevRec = makeRecord(
    sched1.previous.issueNumber,
    4,
    88719980,
    sched1.previous.endTime,
    'TRON_MAINNET_VERIFIED',
  );
  db.upsertSettledResults([prevRec], freshHead.blockTimestamp, 'TRON_MAINNET_DIRECT');

  let tronMode: 'fresh' | 'stale' | 'error' = 'fresh';

  const service = new TrxSyncService(db, {
    now: () => nowRef.value,
    tronHeadCacheMs: 0,
    enableTronDirectFallback: true,
    transport: {
      fetchAuthoritativeSchedule: async () => {
        throw new UpstreamHttpError('HTTP 403 Forbidden', 403, 50);
      },
      fetchOfficialHistory: async () => {
        throw new UpstreamHttpError('HTTP 403 Forbidden', 403, 50);
      },
      fetchLatestTronBlock: async () => {
        if (tronMode === 'error') throw new Error('TronGrid RPC timeout');
        if (tronMode === 'stale') return freshHead; // Same old block timestamp after clock advances 40s
        return freshHead;
      },
      fetchTronBlockByNumber: async () => freshHead,
      fetchTronBlockRange: async () => ({ blocks: [freshHead], missingBlockNumbers: [] }),
      correlatePeriodToTronBlock: async () => ({
        block: freshHead,
        correlationDeltaMs: 1000,
        verificationState: 'VERIFIED',
        missingBlocksInWindow: [],
      }),
    },
  });

  // 1. Fresh TRON head -> LIVE
  await service.syncTimeframe('1M');
  assert.equal(service.getDashboardState('1M').connectionState, 'LIVE');

  // 2. Clock moves +40s, TronGrid returns same stale block -> must be STALE (not LIVE!)
  tronMode = 'stale';
  nowRef.value = BASE_MS + 50_000;
  await service.syncTimeframe('1M');
  assert.equal(service.getDashboardState('1M').connectionState, 'STALE');
  assert.equal(service.getDashboardState('1M').prediction.status, 'UNVERIFIED');

  // 3. TronGrid throws error -> must be DISCONNECTED (NEVER reuse cached latestTronHead!)
  tronMode = 'error';
  nowRef.value = BASE_MS + 140_000;
  await service.syncTimeframe('1M');
  const disconnected = service.getDashboardState('1M');
  assert.equal(disconnected.connectionState, 'DISCONNECTED');
  assert.equal(disconnected.schedule?.current.issueNumber, sched1.current.issueNumber);
  assert.equal(disconnected.prediction.predicted, null);
  db.close();
});
