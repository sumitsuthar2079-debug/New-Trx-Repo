import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApiApp } from '../server.ts';
import { TrxDatabase } from './db.ts';
import { TrxSyncService } from './syncService.ts';
import { classifyDigit, deriveWinGoColor } from '../shared/wingo.ts';
import type { SettledResultRecord } from '../shared/types.ts';

function seed84Records(db: TrxDatabase): void {
  const baseTs = Date.UTC(2026, 11, 7, 1, 0, 0);
  const recs: SettledResultRecord[] = Array.from({ length: 84 }, (_, i) => {
    const digit = (i * 5 + 3) % 10;
    return {
      timeframe: '1M',
      gameCode: 'TrxWinGo_1M',
      issueNumber: `2026120710301${String(i + 1).padStart(4, '0')}`,
      number: digit,
      classification: classifyDigit(digit),
      color: deriveWinGoColor(digit),
      premium: String(digit),
      sumValue: digit,
      blockNumber: 88642000 + i * 20,
      blockId: `${String(88642000 + i * 20).padStart(63, '0')}${digit}`,
      blockTimestamp: baseTs + i * 60_000,
      verificationStatus: 'TRON_MAINNET_VERIFIED',
      settledAtMs: baseTs + i * 60_000,
    };
  });
  db.upsertSettledResults(recs, Date.now(), 'TRON_MAINNET_DIRECT');
}

test('Express API endpoints validate timeframes, serve 84-record analysis, 30-record history, charts, and recovery', async () => {
  const db = new TrxDatabase(':memory:');
  seed84Records(db);
  const syncService = new TrxSyncService(db);
  const app = createApiApp(db, syncService);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // Invalid timeframe must return 400
    const badRes = await fetch(`${base}/api/state?timeframe=30S`);
    assert.equal(badRes.status, 400);

    // Analysis on 84 records must be READY with active patterns > 0
    const analysisRes = await fetch(`${base}/api/analysis?timeframe=1M`);
    assert.equal(analysisRes.status, 200);
    const analysis = (await analysisRes.json()) as {
      status: string;
      sampleSize: number;
      activePatternCount: number;
      analyticalOutput: string;
      factors: unknown[];
    };
    assert.equal(analysis.status, 'READY');
    assert.equal(analysis.sampleSize, 84);
    assert.ok(analysis.activePatternCount > 0);
    assert.ok(analysis.analyticalOutput === 'BIG' || analysis.analyticalOutput === 'SMALL');
    assert.equal(analysis.factors.length, 6);

    // History default page returns 30 records out of 84
    const histRes = await fetch(`${base}/api/history?timeframe=1M`);
    assert.equal(histRes.status, 200);
    const hist = (await histRes.json()) as { records: unknown[]; totalCount: number; pageSize: number };
    assert.equal(hist.records.length, 30);
    assert.equal(hist.totalCount, 84);
    assert.equal(hist.pageSize, 30);

    // Charts endpoint returns accurate sample
    const chartsRes = await fetch(`${base}/api/charts?timeframe=1M&window=30`);
    assert.equal(chartsRes.status, 200);
    const charts = (await chartsRes.json()) as { sampleSize: number };
    assert.equal(charts.sampleSize, 30);

    // Recovery & health endpoint returns all 4 timeframe cursors
    const recRes = await fetch(`${base}/api/recovery`);
    assert.equal(recRes.status, 200);
    const rec = (await recRes.json()) as { cursors: unknown[] };
    assert.equal(rec.cursors.length, 4);

    // Invalid notification ack returns 400
    const badAck = await fetch(`${base}/api/notifications/notanumber/ack`, { method: 'POST' });
    assert.equal(badAck.status, 400);
  } finally {
    syncService.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
