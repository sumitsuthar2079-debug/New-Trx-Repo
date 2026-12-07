import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  TIMEFRAME_KEYS,
  TIMEFRAME_SPECS,
  detectMissingIssueNumbers,
} from '../shared/wingo.ts';
import type {
  AuthoritativeSchedule,
  DataSourceMode,
  EvaluationStatsSummary,
  EvaluationStatus,
  HistoryPageResponse,
  HistoryRecordWithAudit,
  NotificationEventType,
  NotificationRecord,
  PrimaryClassification,
  RecordVerificationStatus,
  RecoveryLogEntry,
  SettledResultRecord,
  SyncCursorRecord,
  SyncLogEntry,
  TimeframeKey,
  TronBlockRecord,
  TronVerificationState,
} from '../shared/types.ts';
import type { PersistedPredictionSnapshot } from '../shared/predictionState.ts';

const DEFAULT_DB_DIR = path.resolve(process.cwd(), 'data');
const DEFAULT_DB_PATH = path.join(DEFAULT_DB_DIR, 'trx_analytics.db');

export interface HistoryQueryOptions {
  timeframe: TimeframeKey;
  page: number;
  pageSize: number;
  classification?: 'ALL' | PrimaryClassification;
  evaluation?: 'ALL' | 'WIN' | 'LOSS' | 'PENDING';
  search?: string;
}

export interface UpsertResultsSummary {
  inserted: number;
  duplicatesSkipped: number;
  conflictsDetected: number;
  missingDetected: string[];
}

export class TrxDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath: string = DEFAULT_DB_PATH) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initializeSchema();
  }

  private initializeSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS periods (
        game_code TEXT NOT NULL,
        issue_number TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        interval_minute REAL NOT NULL,
        start_time INTEGER NOT NULL,
        end_time INTEGER NOT NULL,
        state INTEGER NOT NULL,
        slot_role TEXT NOT NULL,
        source_mode TEXT NOT NULL DEFAULT 'OFFICIAL_WINGO_AND_TRON',
        discovered_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (game_code, issue_number)
      );
      CREATE INDEX IF NOT EXISTS idx_periods_tf_end ON periods(timeframe, end_time DESC);

      CREATE TABLE IF NOT EXISTS results (
        game_code TEXT NOT NULL DEFAULT 'TrxWinGo_1M',
        issue_number TEXT NOT NULL,
        timeframe TEXT NOT NULL DEFAULT '1M',
        number INTEGER NOT NULL CHECK(number >= 0 AND number <= 9),
        classification TEXT NOT NULL CHECK(classification IN ('BIG', 'SMALL')),
        color TEXT NOT NULL,
        premium TEXT NOT NULL,
        sum_value INTEGER NOT NULL,
        block_number INTEGER NOT NULL,
        block_id TEXT NOT NULL,
        block_timestamp INTEGER NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'OFFICIAL_SETTLED',
        source_service_time INTEGER,
        settled_at INTEGER NOT NULL,
        PRIMARY KEY (game_code, issue_number)
      );
      CREATE INDEX IF NOT EXISTS idx_results_tf_issue_desc ON results(timeframe, issue_number DESC);
      CREATE INDEX IF NOT EXISTS idx_results_tf_class ON results(timeframe, classification, issue_number DESC);
      CREATE INDEX IF NOT EXISTS idx_results_block_number ON results(block_number DESC);

      CREATE TABLE IF NOT EXISTS blockchain_blocks (
        block_number INTEGER PRIMARY KEY,
        block_id TEXT NOT NULL,
        block_timestamp INTEGER NOT NULL,
        period_id TEXT,
        timeframe TEXT,
        tx_count INTEGER NOT NULL DEFAULT 0,
        verification_status TEXT NOT NULL DEFAULT 'PENDING',
        correlation_delta_ms INTEGER,
        last_sync_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_blocks_period_id ON blockchain_blocks(period_id);
      CREATE INDEX IF NOT EXISTS idx_blocks_tf_num ON blockchain_blocks(timeframe, block_number DESC);

      CREATE TABLE IF NOT EXISTS blockchain_transactions (
        tx_id TEXT PRIMARY KEY,
        block_number INTEGER NOT NULL,
        period_id TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (block_number) REFERENCES blockchain_blocks(block_number) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_tx_block_number ON blockchain_transactions(block_number);

      CREATE TABLE IF NOT EXISTS predictions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_mode TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        period_id TEXT NOT NULL,
        prediction_value TEXT NOT NULL CHECK(prediction_value IN ('BIG', 'SMALL')),
        big_weighted_score REAL,
        small_weighted_score REAL,
        confidence REAL,
        uncertainty REAL,
        calculation_version TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('PENDING', 'WIN', 'LOSS')),
        actual_outcome TEXT CHECK(actual_outcome IN ('BIG', 'SMALL') OR actual_outcome IS NULL),
        actual_number INTEGER,
        created_at INTEGER NOT NULL,
        locked_at INTEGER,
        evaluated_at INTEGER,
        UNIQUE(game_mode, period_id)
      );
      CREATE INDEX IF NOT EXISTS idx_predictions_tf_period ON predictions(timeframe, period_id DESC);

      CREATE TABLE IF NOT EXISTS sync_cursors (
        game_code TEXT PRIMARY KEY,
        timeframe TEXT NOT NULL,
        last_issue_number TEXT,
        last_block_number INTEGER,
        last_sync_ms INTEGER,
        total_synced INTEGER NOT NULL DEFAULT 0,
        missing_detected INTEGER NOT NULL DEFAULT 0,
        missing_recovered INTEGER NOT NULL DEFAULT 0,
        conflicts_detected INTEGER NOT NULL DEFAULT 0,
        source_mode TEXT NOT NULL DEFAULT 'UNAVAILABLE',
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recovery_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timeframe TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK(event_type IN (
          'GAP_DETECTED', 'GAP_RECOVERED', 'CONFLICT_DETECTED', 'BACKFILL_COMPLETED', 'RECOVERY_FAILED'
        )),
        details TEXT NOT NULL,
        period_range TEXT,
        records_affected INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_recovery_logs_created ON recovery_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS sync_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        endpoint TEXT NOT NULL,
        timeframe TEXT NOT NULL DEFAULT '1M',
        status TEXT NOT NULL CHECK(status IN ('SUCCESS', 'ERROR')),
        http_status INTEGER,
        records_synced INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sync_logs_created ON sync_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS notification_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timeframe TEXT NOT NULL DEFAULT '1M',
        period_id TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK(event_type IN (
          'WIN', 'LOSS', 'RESULT_VERIFIED', 'RESULT_PENDING', 'API_DISCONNECTED', 'API_RECOVERED'
        )),
        payload_json TEXT NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE(timeframe, period_id, event_type)
      );
    `);

    this.runSafeMigrations();
    this.ensureSyncCursorsSeeded();
  }

  private runSafeMigrations(): void {
    // Safe additive migrations if upgrading an existing single-timeframe database
    const resultCols = this.db.prepare(`PRAGMA table_info(results)`).all() as Array<{ name: string }>;
    if (!resultCols.some((c) => c.name === 'game_code')) {
      this.db.exec(`ALTER TABLE results ADD COLUMN game_code TEXT NOT NULL DEFAULT 'TrxWinGo_1M';`);
    }
    if (!resultCols.some((c) => c.name === 'timeframe')) {
      this.db.exec(`ALTER TABLE results ADD COLUMN timeframe TEXT NOT NULL DEFAULT '1M';`);
    }

    const blockCols = this.db.prepare(`PRAGMA table_info(blockchain_blocks)`).all() as Array<{ name: string }>;
    if (!blockCols.some((c) => c.name === 'timeframe')) {
      this.db.exec(`ALTER TABLE blockchain_blocks ADD COLUMN timeframe TEXT;`);
    }
    if (!blockCols.some((c) => c.name === 'correlation_delta_ms')) {
      this.db.exec(`ALTER TABLE blockchain_blocks ADD COLUMN correlation_delta_ms INTEGER;`);
    }
    if (!blockCols.some((c) => c.name === 'last_sync_ms')) {
      this.db.exec(`ALTER TABLE blockchain_blocks ADD COLUMN last_sync_ms INTEGER NOT NULL DEFAULT 0;`);
    }
  }

  private ensureSyncCursorsSeeded(): void {
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO sync_cursors (
        game_code, timeframe, last_issue_number, last_block_number,
        last_sync_ms, total_synced, missing_detected, missing_recovered,
        conflicts_detected, source_mode, updated_at
      ) VALUES (?, ?, NULL, NULL, NULL, 0, 0, 0, 0, 'UNAVAILABLE', ?)
    `);
    for (const tf of TIMEFRAME_KEYS) {
      stmt.run(TIMEFRAME_SPECS[tf].gameCode, tf, now);
    }
  }

  public upsertSchedule(schedule: AuthoritativeSchedule): void {
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO periods (
        game_code, issue_number, timeframe, interval_minute,
        start_time, end_time, state, slot_role, source_mode, discovered_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(game_code, issue_number) DO UPDATE SET
        start_time = excluded.start_time,
        end_time = excluded.end_time,
        state = excluded.state,
        slot_role = excluded.slot_role,
        source_mode = excluded.source_mode,
        updated_at = excluded.updated_at
    `);

    const slots: Array<{ role: string; slot: AuthoritativeSchedule['current'] }> = [
      { role: 'previous', slot: schedule.previous },
      { role: 'current', slot: schedule.current },
      { role: 'next', slot: schedule.next },
    ];

    this.db.exec('BEGIN');
    try {
      for (const { role, slot } of slots) {
        stmt.run(
          schedule.gameCode,
          slot.issueNumber,
          schedule.timeframe,
          schedule.intervalMinute,
          slot.startTime,
          slot.endTime,
          schedule.state,
          role,
          schedule.sourceMode,
          now,
          now,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Inserts settled records without duplicating or silently overwriting historical rows.
   * Any conflicting digit/block for an existing (game_code, issue_number) is preserved
   * untouched and logged to recovery_logs.
   */
  public upsertSettledResults(
    records: SettledResultRecord[],
    sourceServiceTime: number | null,
    sourceMode: DataSourceMode = 'OFFICIAL_WINGO_AND_TRON',
  ): UpsertResultsSummary {
    if (records.length === 0) {
      return { inserted: 0, duplicatesSkipped: 0, conflictsDetected: 0, missingDetected: [] };
    }

    const now = Date.now();
    const timeframe = records[0].timeframe;
    const gameCode = records[0].gameCode;

    const findExisting = this.db.prepare(`
      SELECT number, block_number, block_id, verification_status
      FROM results
      WHERE game_code = ? AND issue_number = ?
    `);

    const insertResult = this.db.prepare(`
      INSERT INTO results (
        game_code, issue_number, timeframe, number, classification, color,
        premium, sum_value, block_number, block_id, block_timestamp,
        verification_status, source_service_time, settled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertBlockPlaceholder = this.db.prepare(`
      INSERT OR IGNORE INTO blockchain_blocks (
        block_number, block_id, block_timestamp, period_id, timeframe,
        tx_count, verification_status, correlation_delta_ms, last_sync_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, NULL, 0, ?)
    `);

    let inserted = 0;
    let duplicatesSkipped = 0;
    let conflictsDetected = 0;

    this.db.exec('BEGIN');
    try {
      for (const r of records) {
        const existing = findExisting.get(r.gameCode, r.issueNumber) as
          | { number: number; block_number: number; block_id: string; verification_status: string }
          | undefined;

        if (existing) {
          const blockConflict =
            existing.block_number !== r.blockNumber ||
            (existing.block_id.length === r.blockId.length &&
              existing.block_id.toLowerCase() !== r.blockId.toLowerCase());
          const numberConflict = existing.number !== r.number;

          if (numberConflict || blockConflict) {
            conflictsDetected++;
            this.db
              .prepare(`
                INSERT INTO recovery_logs (timeframe, event_type, details, period_range, records_affected, created_at)
                VALUES (?, 'CONFLICT_DETECTED', ?, ?, 1, ?)
              `)
              .run(
                r.timeframe,
                `Preserved existing record for ${r.issueNumber} (stored digit ${existing.number} / blk #${existing.block_number} vs incoming digit ${r.number} / blk #${r.blockNumber}).`,
                r.issueNumber,
                now,
              );
          } else {
            duplicatesSkipped++;
          }
          continue;
        }

        insertResult.run(
          r.gameCode,
          r.issueNumber,
          r.timeframe,
          r.number,
          r.classification,
          r.color,
          r.premium,
          r.sumValue,
          r.blockNumber,
          r.blockId,
          r.blockTimestamp,
          r.verificationStatus,
          sourceServiceTime,
          r.settledAtMs,
        );
        inserted++;

        const initialBlockStatus: TronVerificationState =
          r.verificationStatus === 'TRON_MAINNET_VERIFIED' ? 'VERIFIED' : 'PENDING';
        insertBlockPlaceholder.run(
          r.blockNumber,
          r.blockId,
          r.blockTimestamp,
          r.issueNumber,
          r.timeframe,
          initialBlockStatus,
          now,
        );
      }

      // Update sync cursor
      const latest = this.getLatestResult(timeframe);
      const totalCount = this.getTotalResultCount(timeframe);
      this.db
        .prepare(`
          UPDATE sync_cursors
          SET last_issue_number = ?,
              last_block_number = ?,
              last_sync_ms = ?,
              total_synced = ?,
              conflicts_detected = conflicts_detected + ?,
              source_mode = ?,
              updated_at = ?
          WHERE game_code = ?
        `)
        .run(
          latest?.issueNumber ?? null,
          latest?.blockNumber ?? null,
          now,
          totalCount,
          conflictsDetected,
          sourceMode,
          now,
          gameCode,
        );

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    // Detect missing periods on recent 120 stored issues
    const recentIssues = this.getRecentSettledRecords(timeframe, 120).map((r) => r.issueNumber);
    const missingDetected = detectMissingIssueNumbers(recentIssues);
    this.db
      .prepare(`UPDATE sync_cursors SET missing_detected = ?, updated_at = ? WHERE game_code = ?`)
      .run(missingDetected.length, Date.now(), gameCode);

    return { inserted, duplicatesSkipped, conflictsDetected, missingDetected };
  }

  public recordRecoveryLog(params: {
    timeframe: TimeframeKey;
    eventType: RecoveryLogEntry['eventType'];
    details: string;
    periodRange?: string | null;
    recordsAffected?: number;
  }): void {
    const now = Date.now();
    this.db
      .prepare(`
        INSERT INTO recovery_logs (timeframe, event_type, details, period_range, records_affected, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        params.timeframe,
        params.eventType,
        params.details,
        params.periodRange ?? null,
        params.recordsAffected ?? 0,
        now,
      );

    if (params.eventType === 'GAP_RECOVERED' && (params.recordsAffected ?? 0) > 0) {
      this.db
        .prepare(`
          UPDATE sync_cursors
          SET missing_recovered = missing_recovered + ?, updated_at = ?
          WHERE timeframe = ?
        `)
        .run(params.recordsAffected ?? 0, now, params.timeframe);
    }
  }

  public getTotalResultCount(timeframe?: TimeframeKey): number {
    if (timeframe) {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM results WHERE timeframe = ?`)
        .get(timeframe) as { cnt: number };
      return Number(row?.cnt ?? 0);
    }
    const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM results`).get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  public getLatestResult(timeframe: TimeframeKey): SettledResultRecord | null {
    const row = this.db
      .prepare(`
        SELECT * FROM results
        WHERE timeframe = ?
        ORDER BY issue_number DESC
        LIMIT 1
      `)
      .get(timeframe) as Record<string, unknown> | undefined;
    return row ? this.mapResultRow(row) : null;
  }

  public getLatestResultWithAudit(timeframe: TimeframeKey): HistoryRecordWithAudit | null {
    const res = this.queryHistoryWithAudit({ timeframe, page: 1, pageSize: 1 });
    return res.records[0] ?? null;
  }

  public getResultByIssueNumber(
    timeframe: TimeframeKey,
    issueNumber: string,
  ): SettledResultRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM results WHERE timeframe = ? AND issue_number = ?`)
      .get(timeframe, issueNumber) as Record<string, unknown> | undefined;
    return row ? this.mapResultRow(row) : null;
  }

  /**
   * Returns verified settled records ordered chronologically (oldest -> newest).
   */
  public getRecentSettledRecords(
    timeframe: TimeframeKey,
    limit: number | null,
  ): SettledResultRecord[] {
    let rows: Array<Record<string, unknown>>;
    if (limit === null) {
      rows = this.db
        .prepare(`SELECT * FROM results WHERE timeframe = ? ORDER BY issue_number ASC`)
        .all(timeframe) as Array<Record<string, unknown>>;
    } else {
      const safeLimit = Math.max(1, Math.min(limit, 5000));
      rows = this.db
        .prepare(`
          SELECT * FROM (
            SELECT * FROM results WHERE timeframe = ? ORDER BY issue_number DESC LIMIT ?
          ) sub
          ORDER BY issue_number ASC
        `)
        .all(timeframe, safeLimit) as Array<Record<string, unknown>>;
    }
    return rows.map((r) => this.mapResultRow(r));
  }

  public queryHistoryWithAudit(
    options: HistoryQueryOptions,
    lastSuccessfulSyncMs: number | null = null,
  ): HistoryPageResponse {
    const page = Math.max(1, Math.floor(options.page || 1));
    const pageSize = Math.max(1, Math.min(100, Math.floor(options.pageSize || 30)));
    const conditions: string[] = ['r.timeframe = ?'];
    const params: Array<string | number> = [options.timeframe];

    if (options.classification === 'BIG' || options.classification === 'SMALL') {
      conditions.push('r.classification = ?');
      params.push(options.classification);
    }

    if (options.evaluation === 'WIN' || options.evaluation === 'LOSS') {
      conditions.push('p.status = ?');
      params.push(options.evaluation);
    } else if (options.evaluation === 'PENDING') {
      conditions.push("p.status = 'PENDING'");
    }

    const trimmedSearch = (options.search ?? '').trim().slice(0, 64);
    if (trimmedSearch.length > 0) {
      conditions.push(
        `(r.issue_number LIKE ? OR CAST(r.block_number AS TEXT) LIKE ? OR r.block_id LIKE ? OR COALESCE(b.block_id, '') LIKE ?)`,
      );
      const pattern = `%${trimmedSearch}%`;
      params.push(pattern, pattern, pattern, pattern);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countRow = this.db
      .prepare(`
        SELECT COUNT(*) AS cnt
        FROM results r
        LEFT JOIN predictions p ON p.game_mode = r.game_code AND p.period_id = r.issue_number
        LEFT JOIN blockchain_blocks b ON b.block_number = r.block_number
        ${whereClause}
      `)
      .get(...params) as { cnt: number };

    const totalCount = Number(countRow?.cnt ?? 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const rows = this.db
      .prepare(`
        SELECT
          r.*,
          p.prediction_value AS pred_value,
          p.confidence AS pred_confidence,
          p.big_weighted_score AS pred_big_score,
          p.small_weighted_score AS pred_small_score,
          p.status AS pred_status,
          b.verification_status AS tron_status,
          b.block_id AS tron_full_block_id,
          b.tx_count AS tron_tx_count,
          b.last_sync_ms AS tron_verified_at,
          (SELECT tx_id FROM blockchain_transactions t WHERE t.block_number = r.block_number ORDER BY rowid ASC LIMIT 1) AS tron_primary_tx_id
        FROM results r
        LEFT JOIN predictions p ON p.game_mode = r.game_code AND p.period_id = r.issue_number
        LEFT JOIN blockchain_blocks b ON b.block_number = r.block_number
        ${whereClause}
        ORDER BY r.issue_number DESC
        LIMIT ? OFFSET ?
      `)
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    const records: HistoryRecordWithAudit[] = rows.map((row) => {
      const base = this.mapResultRow(row);
      const predValue =
        row.pred_value === 'BIG' || row.pred_value === 'SMALL' ? row.pred_value : null;
      let evaluationStatus: EvaluationStatus = 'UNTRACKED';
      if (row.pred_status === 'WIN' || row.pred_status === 'LOSS' || row.pred_status === 'PENDING') {
        evaluationStatus = row.pred_status;
      }

      const rawTronStatus = String(row.tron_status ?? 'PENDING');
      const tronVerificationState = this.normalizeTronState(rawTronStatus);

      return {
        ...base,
        predictedOutput: predValue,
        predictedConfidence: row.pred_confidence !== null && row.pred_confidence !== undefined ? Number(row.pred_confidence) : null,
        predictedBigScore: row.pred_big_score !== null && row.pred_big_score !== undefined ? Number(row.pred_big_score) : null,
        predictedSmallScore: row.pred_small_score !== null && row.pred_small_score !== undefined ? Number(row.pred_small_score) : null,
        evaluationStatus,
        tronVerificationState,
        tronFullBlockId: row.tron_full_block_id ? String(row.tron_full_block_id) : null,
        tronTxCount: Number(row.tron_tx_count ?? 0),
        tronPrimaryTxId: row.tron_primary_tx_id ? String(row.tron_primary_tx_id) : null,
        tronVerifiedAtMs:
          row.tron_verified_at && Number(row.tron_verified_at) > 0
            ? Number(row.tron_verified_at)
            : null,
      };
    });

    return {
      timeframe: options.timeframe,
      records,
      page: safePage,
      pageSize,
      totalCount,
      totalPages,
      lastSuccessfulSyncMs,
    };
  }

  /**
   * Locks an immutable PENDING analytical prediction for a period if none exists yet.
   * Never overwrites an already-locked prediction for the same (game_mode, period_id).
   */
  public lockPredictionIfAbsent(params: {
    timeframe: TimeframeKey;
    periodId: string;
    predictionValue: PrimaryClassification;
    bigWeightedScore: number;
    smallWeightedScore: number;
    confidence: number;
    uncertainty: number;
    calculationVersion: string;
  }): PersistedPredictionSnapshot {
    const gameMode = TIMEFRAME_SPECS[params.timeframe].gameCode;
    const now = Date.now();

    this.db
      .prepare(`
        INSERT OR IGNORE INTO predictions (
          game_mode, timeframe, period_id, prediction_value,
          big_weighted_score, small_weighted_score, confidence, uncertainty,
          calculation_version, status, actual_outcome, actual_number,
          created_at, locked_at, evaluated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL, NULL, ?, ?, NULL)
      `)
      .run(
        gameMode,
        params.timeframe,
        params.periodId,
        params.predictionValue,
        params.bigWeightedScore,
        params.smallWeightedScore,
        params.confidence,
        params.uncertainty,
        params.calculationVersion,
        now,
        now,
      );

    return this.getPredictionForPeriod(params.timeframe, params.periodId)!;
  }

  public getPredictionForPeriod(
    timeframe: TimeframeKey,
    periodId: string,
  ): PersistedPredictionSnapshot | null {
    const gameMode = TIMEFRAME_SPECS[timeframe].gameCode;
    const row = this.db
      .prepare(`
        SELECT * FROM predictions
        WHERE game_mode = ? AND period_id = ?
      `)
      .get(gameMode, periodId) as Record<string, unknown> | undefined;

    if (!row) return null;
    return this.mapPredictionRow(row);
  }

  /**
   * Evaluates a PENDING prediction ONLY after the actual verified settled result arrives.
   * Guarantees single evaluation (idempotent — returns null if already evaluated).
   */
  public settlePredictionIfPending(
    timeframe: TimeframeKey,
    periodId: string,
    actualClassification: PrimaryClassification,
    actualNumber: number,
  ): (PersistedPredictionSnapshot & { status: 'WIN' | 'LOSS' }) | null {
    const gameMode = TIMEFRAME_SPECS[timeframe].gameCode;
    const existing = this.getPredictionForPeriod(timeframe, periodId);
    if (!existing || existing.status !== 'PENDING') {
      return null;
    }

    const outcome: 'WIN' | 'LOSS' =
      existing.predictionValue === actualClassification ? 'WIN' : 'LOSS';
    const now = Date.now();

    const res = this.db
      .prepare(`
        UPDATE predictions
        SET status = ?, actual_outcome = ?, actual_number = ?, evaluated_at = ?
        WHERE game_mode = ? AND period_id = ? AND status = 'PENDING'
      `)
      .run(outcome, actualClassification, actualNumber, now, gameMode, periodId);

    if (Number(res.changes) === 0) {
      return null;
    }

    return {
      ...existing,
      status: outcome,
      actualOutcome: actualClassification,
      actualNumber,
      evaluatedAt: now,
    };
  }

  public getEvaluationSummary(timeframe: TimeframeKey): EvaluationStatsSummary {
    const counts = this.db
      .prepare(`
        SELECT
          SUM(CASE WHEN status = 'WIN' THEN 1 ELSE 0 END) AS wins,
          SUM(CASE WHEN status = 'LOSS' THEN 1 ELSE 0 END) AS losses,
          SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_cnt
        FROM predictions
        WHERE timeframe = ?
      `)
      .get(timeframe) as { wins: number | null; losses: number | null; pending_cnt: number | null };

    const wins = Number(counts?.wins ?? 0);
    const losses = Number(counts?.losses ?? 0);
    const pendingCount = Number(counts?.pending_cnt ?? 0);
    const totalEvaluated = wins + losses;
    const winRatePct =
      totalEvaluated > 0 ? Number(((wins / totalEvaluated) * 100).toFixed(1)) : null;

    const recentRows = this.db
      .prepare(`
        SELECT period_id, prediction_value, actual_outcome, actual_number, status, confidence, evaluated_at
        FROM predictions
        WHERE timeframe = ? AND status IN ('WIN', 'LOSS')
        ORDER BY evaluated_at DESC, period_id DESC
        LIMIT 8
      `)
      .all(timeframe) as Array<Record<string, unknown>>;

    return {
      totalEvaluated,
      wins,
      losses,
      winRatePct,
      pendingCount,
      recentEvaluations: recentRows.map((r) => ({
        periodId: String(r.period_id),
        predicted: r.prediction_value === 'BIG' ? 'BIG' : 'SMALL',
        actual: r.actual_outcome === 'BIG' ? 'BIG' : 'SMALL',
        actualNumber: Number(r.actual_number ?? 0),
        outcome: r.status === 'WIN' ? 'WIN' : 'LOSS',
        confidence: r.confidence !== null && r.confidence !== undefined ? Number(r.confidence) : null,
        evaluatedAtMs: Number(r.evaluated_at ?? 0),
      })),
    };
  }

  public getUnverifiedBlocks(limit: number = 4): Array<{
    blockNumber: number;
    blockId: string;
    periodId: string;
    timeframe: TimeframeKey;
  }> {
    const safeLimit = Math.max(1, Math.min(limit, 20));
    const rows = this.db
      .prepare(`
        SELECT block_number, block_id, period_id, timeframe
        FROM blockchain_blocks
        WHERE verification_status IN ('PENDING', 'FAILED')
           OR length(block_id) < 64
           OR tx_count = 0
        ORDER BY block_number DESC
        LIMIT ?
      `)
      .all(safeLimit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      blockNumber: Number(r.block_number),
      blockId: String(r.block_id),
      periodId: String(r.period_id ?? ''),
      timeframe: (r.timeframe === '3M' || r.timeframe === '5M' || r.timeframe === '10M'
        ? r.timeframe
        : '1M') as TimeframeKey,
    }));
  }

  public saveTronBlockVerification(params: {
    blockNumber: number;
    fullBlockId: string;
    blockTimestamp: number;
    periodId: string | null;
    timeframe: TimeframeKey | null;
    txCount: number;
    txIds: string[];
    verificationState: TronVerificationState;
    correlationDeltaMs: number | null;
  }): void {
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(`
          INSERT INTO blockchain_blocks (
            block_number, block_id, block_timestamp, period_id, timeframe,
            tx_count, verification_status, correlation_delta_ms, last_sync_ms, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(block_number) DO UPDATE SET
            block_id = excluded.block_id,
            block_timestamp = CASE WHEN excluded.block_timestamp > 0 THEN excluded.block_timestamp ELSE blockchain_blocks.block_timestamp END,
            period_id = COALESCE(excluded.period_id, blockchain_blocks.period_id),
            timeframe = COALESCE(excluded.timeframe, blockchain_blocks.timeframe),
            tx_count = excluded.tx_count,
            verification_status = excluded.verification_status,
            correlation_delta_ms = COALESCE(excluded.correlation_delta_ms, blockchain_blocks.correlation_delta_ms),
            last_sync_ms = excluded.last_sync_ms
        `)
        .run(
          params.blockNumber,
          params.fullBlockId,
          params.blockTimestamp,
          params.periodId,
          params.timeframe,
          params.txCount,
          params.verificationState,
          params.correlationDeltaMs,
          now,
          now,
        );

      const insertTx = this.db.prepare(`
        INSERT OR IGNORE INTO blockchain_transactions (tx_id, block_number, period_id, created_at)
        VALUES (?, ?, ?, ?)
      `);
      for (const txId of params.txIds.slice(0, 20)) {
        insertTx.run(txId, params.blockNumber, params.periodId, now);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public markTronBlockStatus(
    blockNumber: number,
    verificationState: TronVerificationState,
  ): void {
    this.db
      .prepare(`UPDATE blockchain_blocks SET verification_status = ?, last_sync_ms = ? WHERE block_number = ?`)
      .run(verificationState, Date.now(), blockNumber);
  }

  public getTrackedTronBlocks(limit: number = 12, timeframe?: TimeframeKey): TronBlockRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 50));
    const rows = timeframe
      ? (this.db
          .prepare(`
            SELECT * FROM blockchain_blocks
            WHERE timeframe = ? AND period_id IS NOT NULL
            ORDER BY block_number DESC
            LIMIT ?
          `)
          .all(timeframe, safeLimit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`
            SELECT * FROM blockchain_blocks
            WHERE period_id IS NOT NULL
            ORDER BY block_number DESC
            LIMIT ?
          `)
          .all(safeLimit) as Array<Record<string, unknown>>);

    const txStmt = this.db.prepare(`
      SELECT tx_id FROM blockchain_transactions
      WHERE block_number = ?
      ORDER BY rowid ASC
      LIMIT 10
    `);

    return rows.map((r) => {
      const blockNumber = Number(r.block_number);
      const fullBlockId = String(r.block_id);
      const txRows = txStmt.all(blockNumber) as Array<{ tx_id: string }>;
      return {
        blockNumber,
        fullBlockId,
        hashTail: fullBlockId.slice(-12),
        blockTimestamp: Number(r.block_timestamp),
        txCount: Number(r.tx_count ?? 0),
        sampleTxIds: txRows.map((t) => String(t.tx_id)),
        associatedPeriodId: r.period_id ? String(r.period_id) : null,
        timeframe:
          r.timeframe === '1M' || r.timeframe === '3M' || r.timeframe === '5M' || r.timeframe === '10M'
            ? r.timeframe
            : null,
        verificationState: this.normalizeTronState(String(r.verification_status ?? 'PENDING')),
        correlationDeltaMs:
          r.correlation_delta_ms !== null && r.correlation_delta_ms !== undefined
            ? Number(r.correlation_delta_ms)
            : null,
        lastVerifiedAtMs:
          Number(r.last_sync_ms) > 0 ? Number(r.last_sync_ms) : Number(r.created_at),
        source: 'TRON_MAINNET_RPC',
      };
    });
  }

  public recordNotificationOnce(params: {
    timeframe: TimeframeKey;
    periodId: string;
    eventType: NotificationEventType;
    title: string;
    subtitle: string;
    predicted: PrimaryClassification | null;
    actual: PrimaryClassification | null;
    actualNumber: number | null;
    verificationStatus: string;
  }): NotificationRecord | null {
    const now = Date.now();
    const payloadJson = JSON.stringify({
      title: params.title,
      subtitle: params.subtitle,
      predicted: params.predicted,
      actual: params.actual,
      actualNumber: params.actualNumber,
      verificationStatus: params.verificationStatus,
    });

    const res = this.db
      .prepare(`
        INSERT OR IGNORE INTO notification_logs (
          timeframe, period_id, event_type, payload_json, acknowledged, created_at
        ) VALUES (?, ?, ?, ?, 0, ?)
      `)
      .run(params.timeframe, params.periodId, params.eventType, payloadJson, now);

    if (Number(res.changes) === 0) {
      return null;
    }

    return {
      id: Number(res.lastInsertRowid),
      timeframe: params.timeframe,
      periodId: params.periodId,
      eventType: params.eventType,
      title: params.title,
      subtitle: params.subtitle,
      predicted: params.predicted,
      actual: params.actual,
      actualNumber: params.actualNumber,
      verificationStatus: params.verificationStatus,
      acknowledged: false,
      createdAtMs: now,
    };
  }

  public getUnacknowledgedNotifications(
    timeframe?: TimeframeKey,
    limit: number = 10,
  ): NotificationRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 50));
    const rows = timeframe
      ? (this.db
          .prepare(`
            SELECT * FROM notification_logs
            WHERE acknowledged = 0 AND timeframe = ?
            ORDER BY id DESC
            LIMIT ?
          `)
          .all(timeframe, safeLimit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`
            SELECT * FROM notification_logs
            WHERE acknowledged = 0
            ORDER BY id DESC
            LIMIT ?
          `)
          .all(safeLimit) as Array<Record<string, unknown>>);

    return rows.map((r) => {
      const parsed = JSON.parse(String(r.payload_json)) as {
        title: string;
        subtitle: string;
        predicted: PrimaryClassification | null;
        actual: PrimaryClassification | null;
        actualNumber: number | null;
        verificationStatus: string;
      };
      return {
        id: Number(r.id),
        timeframe: (r.timeframe === '3M' || r.timeframe === '5M' || r.timeframe === '10M'
          ? r.timeframe
          : '1M') as TimeframeKey,
        periodId: String(r.period_id),
        eventType: String(r.event_type) as NotificationEventType,
        title: parsed.title,
        subtitle: parsed.subtitle,
        predicted: parsed.predicted,
        actual: parsed.actual,
        actualNumber: parsed.actualNumber,
        verificationStatus: parsed.verificationStatus,
        acknowledged: Number(r.acknowledged) === 1,
        createdAtMs: Number(r.created_at),
      };
    });
  }

  public acknowledgeNotification(id: number): boolean {
    if (!Number.isInteger(id) || id <= 0) return false;
    const res = this.db
      .prepare(`UPDATE notification_logs SET acknowledged = 1 WHERE id = ?`)
      .run(id);
    return Number(res.changes) > 0;
  }

  public recordSyncLog(entry: {
    endpoint: string;
    timeframe: TimeframeKey | 'TRON';
    status: 'SUCCESS' | 'ERROR';
    httpStatus: number | null;
    recordsSynced: number;
    latencyMs: number;
    errorMessage: string | null;
  }): void {
    this.db
      .prepare(`
        INSERT INTO sync_logs (
          endpoint, timeframe, status, http_status, records_synced, latency_ms, error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        entry.endpoint,
        entry.timeframe,
        entry.status,
        entry.httpStatus,
        entry.recordsSynced,
        entry.latencyMs,
        entry.errorMessage,
        Date.now(),
      );

    // Keep sync_logs bounded to latest 300 entries
    this.db.exec(`
      DELETE FROM sync_logs
      WHERE id NOT IN (SELECT id FROM sync_logs ORDER BY id DESC LIMIT 300)
    `);
  }

  public getRecentSyncLogs(limit: number = 20): SyncLogEntry[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .prepare(`SELECT * FROM sync_logs ORDER BY id DESC LIMIT ?`)
      .all(safeLimit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      endpoint: String(r.endpoint),
      timeframe: String(r.timeframe) as TimeframeKey | 'TRON',
      status: r.status === 'SUCCESS' ? 'SUCCESS' : 'ERROR',
      httpStatus: r.http_status !== null && r.http_status !== undefined ? Number(r.http_status) : null,
      recordsSynced: Number(r.records_synced ?? 0),
      latencyMs: Number(r.latency_ms ?? 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAtMs: Number(r.created_at),
    }));
  }

  public getSyncCursors(): SyncCursorRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM sync_cursors ORDER BY timeframe ASC`)
      .all() as Array<Record<string, unknown>>;

    const order: Record<TimeframeKey, number> = { '1M': 0, '3M': 1, '5M': 2, '10M': 3 };
    return rows
      .map((r) => ({
        timeframe: String(r.timeframe) as TimeframeKey,
        gameCode: String(r.game_code) as SyncCursorRecord['gameCode'],
        lastIssueNumber: r.last_issue_number ? String(r.last_issue_number) : null,
        lastBlockNumber:
          r.last_block_number !== null && r.last_block_number !== undefined
            ? Number(r.last_block_number)
            : null,
        lastSyncMs:
          r.last_sync_ms !== null && r.last_sync_ms !== undefined ? Number(r.last_sync_ms) : null,
        totalSynced: Number(r.total_synced ?? 0),
        missingPeriodsDetected: Number(r.missing_detected ?? 0),
        missingPeriodsRecovered: Number(r.missing_recovered ?? 0),
        conflictsDetected: Number(r.conflicts_detected ?? 0),
        sourceMode: String(r.source_mode ?? 'UNAVAILABLE') as DataSourceMode,
      }))
      .sort((a, b) => (order[a.timeframe] ?? 9) - (order[b.timeframe] ?? 9));
  }

  public getRecentRecoveryLogs(limit: number = 25): RecoveryLogEntry[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .prepare(`SELECT * FROM recovery_logs ORDER BY id DESC LIMIT ?`)
      .all(safeLimit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      timeframe: String(r.timeframe) as TimeframeKey,
      eventType: String(r.event_type) as RecoveryLogEntry['eventType'],
      details: String(r.details),
      periodRange: r.period_range ? String(r.period_range) : null,
      recordsAffected: Number(r.records_affected ?? 0),
      createdAtMs: Number(r.created_at),
    }));
  }

  public getDatabaseSummary(): {
    totalResultsAllTimeframes: number;
    totalBlocksStored: number;
    totalTransactionsStored: number;
    totalPredictionsStored: number;
    walModeEnabled: boolean;
  } {
    const resCnt = (this.db.prepare(`SELECT COUNT(*) AS c FROM results`).get() as { c: number }).c;
    const blkCnt = (this.db.prepare(`SELECT COUNT(*) AS c FROM blockchain_blocks`).get() as { c: number }).c;
    const txCnt = (this.db.prepare(`SELECT COUNT(*) AS c FROM blockchain_transactions`).get() as { c: number }).c;
    const predCnt = (this.db.prepare(`SELECT COUNT(*) AS c FROM predictions`).get() as { c: number }).c;
    const journal = this.db.prepare(`PRAGMA journal_mode`).get() as { journal_mode?: string };
    return {
      totalResultsAllTimeframes: Number(resCnt),
      totalBlocksStored: Number(blkCnt),
      totalTransactionsStored: Number(txCnt),
      totalPredictionsStored: Number(predCnt),
      walModeEnabled: String(journal?.journal_mode ?? '').toLowerCase() === 'wal',
    };
  }

  /**
   * Removes legacy non-official fallback rows (TRON_MAINNET_VERIFIED) so canonical
   * history, charts, and analytics strictly reflect validated official API results.
   */
  public purgeNonOfficialFallbackResults(): number {
    this.db
      .prepare(`DELETE FROM recovery_logs WHERE details LIKE '%TRON Mainnet correlated%'`)
      .run();
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM results WHERE verification_status != 'OFFICIAL_SETTLED'`)
      .get() as { cnt: number };
    const toRemove = Number(row?.cnt ?? 0);
    if (toRemove === 0) return 0;

    this.db.exec('BEGIN');
    try {
      this.db.exec(`
        DELETE FROM predictions
        WHERE period_id IN (
          SELECT issue_number FROM results WHERE verification_status != 'OFFICIAL_SETTLED'
        )
           OR (
             status = 'PENDING'
             AND NOT EXISTS (SELECT 1 FROM results WHERE verification_status = 'OFFICIAL_SETTLED')
           );
      `);
      this.db.exec(`
        DELETE FROM notification_logs
        WHERE period_id IN (
          SELECT issue_number FROM results WHERE verification_status != 'OFFICIAL_SETTLED'
        );
      `);
      this.db.exec(`
        DELETE FROM blockchain_blocks
        WHERE period_id IN (
          SELECT issue_number FROM results WHERE verification_status != 'OFFICIAL_SETTLED'
        );
      `);
      this.db.exec(`DELETE FROM results WHERE verification_status != 'OFFICIAL_SETTLED';`);
      this.db.exec(`DELETE FROM periods WHERE source_mode != 'OFFICIAL_WINGO_AND_TRON';`);

      for (const tf of TIMEFRAME_KEYS) {
        const gameCode = TIMEFRAME_SPECS[tf].gameCode;
        const latest = this.getLatestResult(tf);
        const total = this.getTotalResultCount(tf);
        this.db
          .prepare(`
            UPDATE sync_cursors
            SET last_issue_number = ?,
                last_block_number = ?,
                total_synced = ?,
                missing_detected = 0,
                source_mode = CASE WHEN ? > 0 THEN 'OFFICIAL_WINGO_AND_TRON' ELSE 'UNAVAILABLE' END,
                updated_at = ?
            WHERE game_code = ?
          `)
          .run(latest?.issueNumber ?? null, latest?.blockNumber ?? null, total, total, Date.now(), gameCode);
      }

      this.db.exec('COMMIT');
      return toRemove;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public close(): void {
    this.db.close();
  }

  private normalizeTronState(raw: string): TronVerificationState {
    if (
      raw === 'VERIFIED' ||
      raw === 'EXACT_FULL_MATCH' ||
      raw === 'PARTIAL_SUFFIX_MATCH'
    ) {
      return 'VERIFIED';
    }
    if (raw === 'MISMATCH' || raw === 'UNAVAILABLE' || raw === 'FAILED') {
      return raw;
    }
    return 'PENDING';
  }

  private mapResultRow(row: Record<string, unknown>): SettledResultRecord {
    const tf =
      row.timeframe === '3M' || row.timeframe === '5M' || row.timeframe === '10M'
        ? row.timeframe
        : '1M';
    return {
      timeframe: tf,
      gameCode: TIMEFRAME_SPECS[tf].gameCode,
      issueNumber: String(row.issue_number),
      number: Number(row.number),
      classification: row.classification === 'BIG' ? 'BIG' : 'SMALL',
      color: String(row.color),
      premium: String(row.premium),
      sumValue: Number(row.sum_value),
      blockNumber: Number(row.block_number),
      blockId: String(row.block_id),
      blockTimestamp: Number(row.block_timestamp),
      verificationStatus:
        row.verification_status === 'TRON_MAINNET_VERIFIED'
          ? 'TRON_MAINNET_VERIFIED'
          : ('OFFICIAL_SETTLED' as RecordVerificationStatus),
      settledAtMs: Number(row.settled_at),
    };
  }

  private mapPredictionRow(row: Record<string, unknown>): PersistedPredictionSnapshot {
    const tf =
      row.timeframe === '3M' || row.timeframe === '5M' || row.timeframe === '10M'
        ? row.timeframe
        : '1M';
    return {
      timeframe: tf,
      periodId: String(row.period_id),
      predictionValue: row.prediction_value === 'BIG' ? 'BIG' : 'SMALL',
      bigWeightedScore:
        row.big_weighted_score !== null && row.big_weighted_score !== undefined
          ? Number(row.big_weighted_score)
          : null,
      smallWeightedScore:
        row.small_weighted_score !== null && row.small_weighted_score !== undefined
          ? Number(row.small_weighted_score)
          : null,
      confidence:
        row.confidence !== null && row.confidence !== undefined ? Number(row.confidence) : null,
      uncertainty:
        row.uncertainty !== null && row.uncertainty !== undefined ? Number(row.uncertainty) : null,
      calculationVersion: String(row.calculation_version),
      status:
        row.status === 'WIN' || row.status === 'LOSS' ? row.status : 'PENDING',
      actualOutcome:
        row.actual_outcome === 'BIG' || row.actual_outcome === 'SMALL'
          ? row.actual_outcome
          : null,
      actualNumber:
        row.actual_number !== null && row.actual_number !== undefined
          ? Number(row.actual_number)
          : null,
      createdAt: Number(row.created_at),
      lockedAt: row.locked_at !== null && row.locked_at !== undefined ? Number(row.locked_at) : null,
      evaluatedAt:
        row.evaluated_at !== null && row.evaluated_at !== undefined
          ? Number(row.evaluated_at)
          : null,
    };
  }
}
