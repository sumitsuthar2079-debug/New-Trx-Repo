import 'dotenv/config';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  computeChartMetrics,
  isValidTimeframe,
  normalizeTimeframe,
} from './shared/wingo.ts';
import type { PrimaryClassification, TimeframeKey } from './shared/types.ts';
import { TrxDatabase } from './server/db.ts';
import { TrxSyncService } from './server/syncService.ts';

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const HOST = '0.0.0.0';

function parseTimeframeStrict(raw: unknown): TimeframeKey | null {
  if (raw === undefined || raw === null || raw === '') return '1M';
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return isValidTimeframe(upper) ? upper : null;
}

export function createApiApp(db: TrxDatabase, syncService: TrxSyncService): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    const state = syncService.getDashboardState('1M');
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      connectionState: state.connectionState,
      dataSourceMode: state.dataSourceMode,
      tronLatestBlock: state.tronHead.latestBlockNumber,
      serverTimeMs: state.serverTimeMs,
      database: db.getDatabaseSummary(),
    });
  });

  app.get('/api/state', (req, res) => {
    const timeframe = parseTimeframeStrict(req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    syncService.setActiveTimeframe(timeframe);
    const state = syncService.getDashboardState(timeframe);
    res.setHeader('Cache-Control', 'no-store');
    res.json(state);
  });

  app.post('/api/sync', async (req, res) => {
    const bodyTf = (req.body as { timeframe?: unknown } | undefined)?.timeframe;
    const timeframe = parseTimeframeStrict(bodyTf ?? req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    try {
      await syncService.syncTimeframe(timeframe, 'manual');
      const state = syncService.getDashboardState(timeframe);
      res.setHeader('Cache-Control', 'no-store');
      res.json(state);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Synchronization failed',
      });
    }
  });

  app.get('/api/history', (req, res) => {
    const timeframe = parseTimeframeStrict(req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    const pageRaw = Number.parseInt(String(req.query.page ?? '1'), 10);
    const pageSizeRaw = Number.parseInt(String(req.query.pageSize ?? '30'), 10);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
    const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(pageSizeRaw, 100) : 30;

    const classRaw = String(req.query.classification ?? 'ALL').toUpperCase();
    const classification: 'ALL' | PrimaryClassification =
      classRaw === 'BIG' || classRaw === 'SMALL' ? classRaw : 'ALL';

    const evalRaw = String(req.query.evaluation ?? 'ALL').toUpperCase();
    const evaluation: 'ALL' | 'WIN' | 'LOSS' | 'PENDING' =
      evalRaw === 'WIN' || evalRaw === 'LOSS' || evalRaw === 'PENDING' ? evalRaw : 'ALL';

    const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 64) : '';
    const dashState = syncService.getDashboardState(timeframe);
    const result = db.queryHistoryWithAudit(
      { timeframe, page, pageSize, classification, evaluation, search },
      dashState.lastSuccessfulSyncMs,
    );

    res.setHeader('Cache-Control', 'no-store');
    res.json(result);
  });

  app.get('/api/charts', (req, res) => {
    const timeframe = parseTimeframeStrict(req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    const windowParam = String(req.query.window ?? '30').toLowerCase();
    let limit: number | null = 30;
    if (windowParam === 'all') {
      limit = null;
    } else {
      const parsed = Number.parseInt(windowParam, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        limit = Math.min(parsed, 1000);
      }
    }
    const records = db.getRecentSettledRecords(timeframe, limit);
    const analytics = computeChartMetrics(records, timeframe);
    res.setHeader('Cache-Control', 'no-store');
    res.json(analytics);
  });

  app.get('/api/analysis', (req, res) => {
    const timeframe = parseTimeframeStrict(req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    const analysis = syncService.getAnalysisPayload(timeframe);
    res.setHeader('Cache-Control', 'no-store');
    res.json(analysis);
  });

  app.get('/api/blockchain', (req, res) => {
    const timeframe = parseTimeframeStrict(req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    const limitRaw = Number.parseInt(String(req.query.limit ?? '12'), 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 40) : 12;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      head: syncService.getLiveTronHeadStatus(),
      blocks: db.getTrackedTronBlocks(limit, timeframe),
    });
  });

  app.get('/api/diagnostics', (req, res) => {
    const timeframe = parseTimeframeStrict(req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(syncService.getDiagnostics(timeframe));
  });

  app.post('/api/ingest/official', async (req, res) => {
    const requiredToken = process.env.TRX_WINGO_INGEST_TOKEN?.trim();
    if (requiredToken) {
      const headerToken =
        (typeof req.headers['x-ingest-token'] === 'string'
          ? req.headers['x-ingest-token'].trim()
          : '') ||
        (typeof req.headers.authorization === 'string' &&
        req.headers.authorization.startsWith('Bearer ')
          ? req.headers.authorization.slice('Bearer '.length).trim()
          : '');
      const a = Buffer.from(headerToken, 'utf8');
      const b = Buffer.from(requiredToken, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'Unauthorized ingestion request.' });
        return;
      }
    }

    const body = (req.body ?? {}) as {
      timeframe?: unknown;
      schedule?: unknown;
      history?: unknown;
    };
    const timeframe = parseTimeframeStrict(body.timeframe ?? req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    if (!body.schedule || !body.history) {
      res.status(400).json({ error: 'Both official schedule and history JSON payloads are required.' });
      return;
    }
    try {
      const state = await syncService.ingestOfficialPayload(timeframe, body.schedule, body.history);
      res.setHeader('Cache-Control', 'no-store');
      res.json(state);
    } catch (err) {
      res.status(422).json({
        error: err instanceof Error ? err.message : 'Official payload validation failed',
      });
    }
  });

  app.get('/api/recovery', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(syncService.getRecoveryAndHealthPayload());
  });

  app.post('/api/recovery/run', async (req, res) => {
    const bodyTf = (req.body as { timeframe?: unknown } | undefined)?.timeframe;
    const timeframe = normalizeTimeframe(bodyTf ?? req.query.timeframe, '1M');
    try {
      const report = await syncService.runRecovery(timeframe);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        ...report,
        recovery: syncService.getRecoveryAndHealthPayload(),
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Recovery failed',
      });
    }
  });

  app.get('/api/notifications', (req, res) => {
    const timeframe = parseTimeframeStrict(req.query.timeframe);
    if (!timeframe) {
      res.status(400).json({ error: 'Invalid timeframe. Supported values: 1M, 3M, 5M, 10M.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      notifications: db.getUnacknowledgedNotifications(timeframe, 10),
    });
  });

  app.post('/api/notifications/:id/ack', (req, res) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid notification ID' });
      return;
    }
    const ok = db.acknowledgeNotification(id);
    res.json({ ok });
  });

  return app;
}

async function bootstrap(): Promise<void> {
  const db = new TrxDatabase();
  const purged = db.purgeNonOfficialFallbackResults();
  if (purged > 0) {
    console.log(`Purged ${purged} legacy non-official TRON fallback records from canonical results table.`);
  }
  const syncService = new TrxSyncService(db);
  syncService.start();

  const app = createApiApp(db, syncService);

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd || !fs.existsSync(path.join(distDir, 'index.html'))) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`TRX Analytics server listening on http://${HOST}:${PORT}`);
  });

  const shutdown = () => {
    syncService.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Only start HTTP listener when executed as the entrypoint (allows importing createApiApp in tests)
const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isEntrypoint) {
  bootstrap().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
