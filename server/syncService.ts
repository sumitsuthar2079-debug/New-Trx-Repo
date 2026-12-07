import {
  TIMEFRAME_KEYS,
  TIMEFRAME_SPECS,
  buildTronDirectSchedule,
  buildUtcIssueNumber,
  computeCountdownSeconds,
  isNewerSchedule,
  parseHistoryResponse,
  parseScheduleResponse,
} from '../shared/wingo.ts';
import { resolvePredictionState } from '../shared/predictionState.ts';
import type {
  AuthoritativeSchedule,
  ConnectionState,
  DashboardStatePayload,
  DataSourceMode,
  HighWeightedAnalysisPayload,
  LiveTronHeadStatus,
  RecoveryAndHealthPayload,
  SettledResultRecord,
  SyncDiagnostics,
  TimeframeAvailability,
  TimeframeKey,
  TronVerificationState,
} from '../shared/types.ts';
import {
  UpstreamHttpError,
  UpstreamMalformedError,
  fetchAuthoritativeSchedule,
  fetchOfficialHistory,
  type FetchMetrics,
  type OfficialHistoryFetchResult,
} from './apiClient.ts';
import { TrxDatabase } from './db.ts';
import { evaluateHighWeightedPatternEngine } from './engines/patternEngine.ts';
import {
  buildTronVerifiedResultRecord,
  correlatePeriodToTronBlock,
  pickBlockByTimestamp,
} from './engines/trxBlockEngine.ts';
import {
  TRONGRID_GET_NOW_BLOCK_URL,
  fetchLatestTronBlock,
  fetchTronBlockByNumber,
  fetchTronBlockRange,
  verifyBlockAssociation,
  type TronMainnetBlockData,
} from './tronClient.ts';

const DEFAULT_NORMAL_POLL_MS = 4_500;
const DEFAULT_BOUNDARY_POLL_MS = 1_500;
const DEFAULT_STALE_THRESHOLD_MS = 25_000;
const DEFAULT_SCHEDULE_STALE_GRACE_MS = 12_000;
const DEFAULT_OFFICIAL_RETRY_COOLDOWN_MS = 15_000;
const DEFAULT_TRON_HEAD_CACHE_MS = 2_500;
const LIVE_CHART_DATA_SOURCE_LABEL = 'SQLite Canonical Validated DB';

export interface SyncTransport {
  fetchAuthoritativeSchedule: (timeframe: TimeframeKey) => Promise<{
    schedule: AuthoritativeSchedule;
    metrics: FetchMetrics;
  }>;
  fetchOfficialHistory: (timeframe: TimeframeKey) => Promise<OfficialHistoryFetchResult>;
  fetchLatestTronBlock: () => Promise<TronMainnetBlockData>;
  fetchTronBlockByNumber: (blockNumber: number) => Promise<TronMainnetBlockData>;
  fetchTronBlockRange: (
    startNum: number,
    endExclusive: number,
  ) => Promise<{ blocks: TronMainnetBlockData[]; missingBlockNumbers: number[] }>;
  correlatePeriodToTronBlock: typeof correlatePeriodToTronBlock;
}

export interface TrxSyncServiceOptions {
  transport?: Partial<SyncTransport>;
  now?: () => number;
  staleThresholdMs?: number;
  scheduleStaleGraceMs?: number;
  officialRetryCooldownMs?: number;
  tronHeadCacheMs?: number;
  /**
   * Strictly false by default: NEVER fabricate or approximate TRX WinGo results from
   * arbitrary TRON block timestamps when the official TRX WinGo API is unavailable.
   */
  enableTronDirectFallback?: boolean;
}

interface UpstreamEndpointHealth {
  name: string;
  url: string;
  status: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE';
  lastHttpStatus: number | null;
  lastLatencyMs: number | null;
  lastCheckedMs: number | null;
  lastError: string | null;
}

interface TimeframeRuntimeState {
  schedule: AuthoritativeSchedule | null;
  sourceMode: DataSourceMode;
  officialApiStatus: 'LIVE' | 'BLOCKED_OR_UNAVAILABLE' | 'PENDING';
  officialApiHttpStatus: number | null;
  apiRequestStatus: string;
  lastOfficialCheckMs: number;
  lastScheduleSyncMs: number | null;
  lastHistorySyncMs: number | null;
  lastSuccessfulSyncMs: number | null;
  lastFreshDataMs: number | null;
  lastExternalIngestMs: number | null;
  lastProcessedPeriodId: string | null;
  latestReceivedPeriodId: string | null;
  latestValidatedPeriodId: string | null;
  acceptedRecordsCount: number;
  rejectedRecordsCount: number;
  duplicateRecordsCount: number;
  lastError: string | null;
  freshnessReason: string | null;
  isStalePayload: boolean;
  consecutiveFailures: number;
  wasOfflineOrStale: boolean;
  cachedAnalysis: HighWeightedAnalysisPayload;
  hasCompletedInitialSeed: boolean;
  backfillPromise: Promise<void> | null;
}

const DEFAULT_TRANSPORT: SyncTransport = {
  fetchAuthoritativeSchedule,
  fetchOfficialHistory,
  fetchLatestTronBlock,
  fetchTronBlockByNumber,
  fetchTronBlockRange,
  correlatePeriodToTronBlock,
};

function isValidSettledRecord(record: SettledResultRecord): boolean {
  return (
    Boolean(record.issueNumber && /^\d{10,24}$/.test(record.issueNumber.trim())) &&
    Number.isInteger(record.number) &&
    record.number >= 0 &&
    record.number <= 9 &&
    (record.classification === 'BIG' || record.classification === 'SMALL') &&
    (record.number >= 5 ? record.classification === 'BIG' : record.classification === 'SMALL') &&
    Number.isInteger(record.blockNumber) &&
    record.blockNumber > 0 &&
    Boolean(record.blockId && record.blockId.trim().length >= 4) &&
    Number.isFinite(record.blockTimestamp) &&
    record.blockTimestamp >= 1_500_000_000_000 &&
    (record.verificationStatus === 'OFFICIAL_SETTLED' ||
      record.verificationStatus === 'TRON_MAINNET_VERIFIED')
  );
}

function classifyApiErrorStatus(err: unknown): string {
  if (err instanceof UpstreamHttpError) {
    return `HTTP ${err.httpStatus}`;
  }
  if (err instanceof UpstreamMalformedError) {
    return 'MALFORMED_RESPONSE';
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/abort|timeout|timed out/i.test(msg)) {
    return 'TIMEOUT';
  }
  return 'NETWORK_ERROR';
}

export class TrxSyncService {
  private readonly db: TrxDatabase;
  private readonly transport: SyncTransport;
  private readonly nowFn: () => number;
  private readonly staleThresholdMs: number;
  private readonly scheduleStaleGraceMs: number;
  private readonly officialRetryCooldownMs: number;
  private readonly tronHeadCacheMs: number;
  private readonly enableTronDirectFallback: boolean;

  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private activeTimeframe: TimeframeKey = '1M';
  private serverClockOffsetMs = 0;

  private readonly tfState: Record<TimeframeKey, TimeframeRuntimeState>;
  private readonly syncInFlight = new Map<TimeframeKey, Promise<void>>();

  private latestTronHead: TronMainnetBlockData | null = null;
  private lastTronSyncMs: number | null = null;
  private lastTronError: string | null = null;
  private missingBlocksDetectedTotal = 0;

  private readonly endpointHealth = new Map<string, UpstreamEndpointHealth>();

  constructor(db: TrxDatabase, options: TrxSyncServiceOptions = {}) {
    this.db = db;
    this.transport = { ...DEFAULT_TRANSPORT, ...(options.transport ?? {}) };
    this.nowFn = options.now ?? (() => Date.now());
    this.staleThresholdMs = options.staleThresholdMs ?? DEFAULT_STALE_THRESHOLD_MS;
    this.scheduleStaleGraceMs = options.scheduleStaleGraceMs ?? DEFAULT_SCHEDULE_STALE_GRACE_MS;
    this.officialRetryCooldownMs =
      options.officialRetryCooldownMs ?? DEFAULT_OFFICIAL_RETRY_COOLDOWN_MS;
    this.tronHeadCacheMs = options.tronHeadCacheMs ?? DEFAULT_TRON_HEAD_CACHE_MS;
    // CRITICAL: Never fabricate or approximate WinGo results from TRON timestamps by default
    this.enableTronDirectFallback = options.enableTronDirectFallback ?? false;

    const initTf = (tf: TimeframeKey): TimeframeRuntimeState => {
      const existing = this.db.getRecentSettledRecords(tf, 300);
      const latest = existing.length > 0 ? existing[existing.length - 1] : null;
      return {
        schedule: null,
        sourceMode: existing.length > 0 ? 'OFFICIAL_WINGO_AND_TRON' : 'UNAVAILABLE',
        officialApiStatus: 'PENDING',
        officialApiHttpStatus: null,
        apiRequestStatus: 'PENDING',
        lastOfficialCheckMs: 0,
        lastScheduleSyncMs: null,
        lastHistorySyncMs: null,
        lastSuccessfulSyncMs: null,
        lastFreshDataMs: null,
        lastExternalIngestMs: null,
        lastProcessedPeriodId: latest?.issueNumber ?? null,
        latestReceivedPeriodId: latest?.issueNumber ?? null,
        latestValidatedPeriodId: latest?.issueNumber ?? null,
        acceptedRecordsCount: existing.length,
        rejectedRecordsCount: 0,
        duplicateRecordsCount: 0,
        lastError: null,
        freshnessReason: null,
        isStalePayload: false,
        consecutiveFailures: 0,
        wasOfflineOrStale: false,
        cachedAnalysis: evaluateHighWeightedPatternEngine(tf, existing, this.nowFn()),
        hasCompletedInitialSeed: existing.length > 0,
        backfillPromise: null,
      };
    };

    this.tfState = {
      '1M': initTf('1M'),
      '3M': initTf('3M'),
      '5M': initTf('5M'),
      '10M': initTf('10M'),
    };

    for (const tf of TIMEFRAME_KEYS) {
      const spec = TIMEFRAME_SPECS[tf];
      this.endpointHealth.set(`schedule-${tf}`, {
        name: `TRX WinGo ${tf} Schedule`,
        url: spec.scheduleEndpoint,
        status: 'UNAVAILABLE',
        lastHttpStatus: null,
        lastLatencyMs: null,
        lastCheckedMs: null,
        lastError: 'Not checked yet',
      });
      this.endpointHealth.set(`history-${tf}`, {
        name: `TRX WinGo ${tf} History`,
        url: spec.historyEndpoint,
        status: 'UNAVAILABLE',
        lastHttpStatus: null,
        lastLatencyMs: null,
        lastCheckedMs: null,
        lastError: 'Not checked yet',
      });
    }

    this.endpointHealth.set('tron-head', {
      name: 'TRON Mainnet Live Block RPC',
      url: TRONGRID_GET_NOW_BLOCK_URL,
      status: 'UNAVAILABLE',
      lastHttpStatus: null,
      lastLatencyMs: null,
      lastCheckedMs: null,
      lastError: 'Not checked yet',
    });
  }

  public start(): void {
    this.stopped = false;
    void this.syncTimeframe('1M', 'startup').finally(() => {
      if (!this.stopped) {
        this.scheduleNextPoll();
      }
    });
  }

  public stop(): void {
    this.stopped = true;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public setActiveTimeframe(tf: TimeframeKey): void {
    this.activeTimeframe = tf;
  }

  public getServerNowMs(): number {
    return this.nowFn() + this.serverClockOffsetMs;
  }

  public async syncTimeframe(timeframe: TimeframeKey, reason: string = 'poll'): Promise<void> {
    this.activeTimeframe = timeframe;
    const existing = this.syncInFlight.get(timeframe);
    if (existing) {
      return existing;
    }
    const promise = this.performSyncCycle(timeframe, reason).finally(() => {
      this.syncInFlight.delete(timeframe);
    });
    this.syncInFlight.set(timeframe, promise);
    return promise;
  }

  /**
   * Validates and ingests raw official JSON responses (e.g., relayed from an unblocked client browser)
   * through the EXACT same strict parser, validation, freshness, and canonical DB pipeline.
   */
  public async ingestOfficialPayload(
    timeframe: TimeframeKey,
    rawSchedule: unknown,
    rawHistory: unknown,
  ): Promise<DashboardStatePayload> {
    const syncNow = this.nowFn();
    let schedule: AuthoritativeSchedule;
    let parsedHistory: ReturnType<typeof parseHistoryResponse>;

    try {
      schedule = parseScheduleResponse(rawSchedule, timeframe, syncNow, 'OFFICIAL_WINGO_AND_TRON');
      parsedHistory = parseHistoryResponse(rawHistory, timeframe, 'OFFICIAL_SETTLED');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Malformed official payload';
      const state = this.tfState[timeframe];
      state.rejectedRecordsCount += 1;
      state.apiRequestStatus = 'MALFORMED_RESPONSE';
      state.lastError = msg;
      throw new UpstreamMalformedError(msg, 422, 0);
    }

    await this.processValidatedOfficialResponse(
      timeframe,
      schedule,
      {
        records: parsedHistory.records,
        serviceTimeMs: parsedHistory.serviceTimeMs,
        receivedCount: parsedHistory.receivedCount,
        acceptedCount: parsedHistory.acceptedCount,
        rejectedCount: parsedHistory.rejectedCount,
        duplicateCount: parsedHistory.duplicateCount,
        latestReceivedPeriodId: parsedHistory.latestReceivedPeriodId,
        metrics: { latencyMs: 0, httpStatus: 200, serverDateMs: parsedHistory.serviceTimeMs },
      },
      { latencyMs: 0, httpStatus: 200, serverDateMs: parsedHistory.serviceTimeMs },
    );

    if (timeframe === '1M' && !this.tfState[timeframe].isStalePayload) {
      this.tfState[timeframe].lastExternalIngestMs = this.nowFn();
    }

    return this.getDashboardState(timeframe);
  }

  /**
   * Fetches the live TRON Mainnet head block for independent blockchain verification.
   * CRITICAL: On any RPC error, returns null — NEVER returns stale cached `this.latestTronHead`.
   */
  private async refreshTronHead(): Promise<{
    head: TronMainnetBlockData | null;
    isStaleBlock: boolean;
  }> {
    const now = this.nowFn();
    if (
      this.tronHeadCacheMs > 0 &&
      this.latestTronHead &&
      this.lastTronSyncMs !== null &&
      this.lastTronError === null &&
      now - this.lastTronSyncMs < this.tronHeadCacheMs
    ) {
      const isStaleBlock = now - this.latestTronHead.blockTimestamp > this.staleThresholdMs;
      return { head: this.latestTronHead, isStaleBlock };
    }

    try {
      const head = await this.transport.fetchLatestTronBlock();
      const fetchedAt = this.nowFn();
      const blockAgeMs = fetchedAt - head.blockTimestamp;
      const isStaleBlock = blockAgeMs > this.staleThresholdMs;

      this.latestTronHead = head;
      this.lastTronError = isStaleBlock
        ? `TRON head block #${head.blockNumber} timestamp is stale (${Math.round(blockAgeMs / 1000)}s old).`
        : null;

      if (!isStaleBlock) {
        this.lastTronSyncMs = fetchedAt;
      }

      this.endpointHealth.set('tron-head', {
        name: 'TRON Mainnet Live Block RPC',
        url: TRONGRID_GET_NOW_BLOCK_URL,
        status: isStaleBlock ? 'DEGRADED' : 'HEALTHY',
        lastHttpStatus: 200,
        lastLatencyMs: head.latencyMs,
        lastCheckedMs: fetchedAt,
        lastError: this.lastTronError,
      });

      this.db.saveTronBlockVerification({
        blockNumber: head.blockNumber,
        fullBlockId: head.fullBlockId,
        blockTimestamp: head.blockTimestamp,
        periodId: null,
        timeframe: null,
        txCount: head.txCount,
        txIds: head.txIds,
        verificationState: 'VERIFIED',
        correlationDeltaMs: 0,
      });

      this.db.recordSyncLog({
        endpoint: TRONGRID_GET_NOW_BLOCK_URL,
        timeframe: 'TRON',
        status: 'SUCCESS',
        httpStatus: 200,
        recordsSynced: 1,
        latencyMs: head.latencyMs,
        errorMessage: this.lastTronError,
      });

      return { head, isStaleBlock };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastTronError = msg;
      this.endpointHealth.set('tron-head', {
        name: 'TRON Mainnet Live Block RPC',
        url: TRONGRID_GET_NOW_BLOCK_URL,
        status: 'UNAVAILABLE',
        lastHttpStatus: null,
        lastLatencyMs: null,
        lastCheckedMs: this.nowFn(),
        lastError: msg,
      });
      this.db.recordSyncLog({
        endpoint: TRONGRID_GET_NOW_BLOCK_URL,
        timeframe: 'TRON',
        status: 'ERROR',
        httpStatus: null,
        recordsSynced: 0,
        latencyMs: 0,
        errorMessage: msg,
      });
      return { head: null, isStaleBlock: false };
    }
  }

  private async processValidatedOfficialResponse(
    timeframe: TimeframeKey,
    schedule: AuthoritativeSchedule,
    historyResult: OfficialHistoryFetchResult,
    schedMetrics: FetchMetrics,
  ): Promise<void> {
    const state = this.tfState[timeframe];
    const spec = TIMEFRAME_SPECS[timeframe];
    const syncNow = this.nowFn();

    if (schedMetrics.serverDateMs !== null) {
      this.serverClockOffsetMs = schedMetrics.serverDateMs - syncNow;
    }
    const effectiveNow = syncNow + this.serverClockOffsetMs;

    const parserRejected = historyResult.rejectedCount ?? 0;
    const parserDuplicates = historyResult.duplicateCount ?? 0;

    // Validate every record strictly and NEVER treat a current or next period as completed
    const validRecords: SettledResultRecord[] = [];
    let extraRejected = 0;
    for (const rec of historyResult.records) {
      if (isValidSettledRecord(rec) && rec.issueNumber < schedule.current.issueNumber) {
        validRecords.push(rec);
      } else {
        extraRejected++;
      }
    }

    state.rejectedRecordsCount += parserRejected + extraRejected;
    state.duplicateRecordsCount += parserDuplicates;

    const receivedLatest =
      historyResult.latestReceivedPeriodId ??
      validRecords.reduce<string | null>(
        (max, r) => (!max || r.issueNumber > max ? r.issueNumber : max),
        null,
      );
    if (receivedLatest && (!state.latestReceivedPeriodId || receivedLatest > state.latestReceivedPeriodId)) {
      state.latestReceivedPeriodId = receivedLatest;
    }

    // Rule: Empty data payload is NOT a fresh live update
    if (validRecords.length === 0) {
      state.officialApiStatus = 'LIVE';
      state.officialApiHttpStatus = historyResult.metrics.httpStatus;
      state.apiRequestStatus =
        parserRejected + extraRejected > 0 ? 'MALFORMED_RESPONSE' : 'EMPTY_RESPONSE';
      state.isStalePayload = true;
      state.wasOfflineOrStale = true;
      state.freshnessReason =
        parserRejected + extraRejected > 0
          ? `Upstream ${timeframe} history contained only malformed records (${parserRejected + extraRejected} rejected, 0 valid).`
          : `Upstream ${timeframe} history returned empty data (0 validated records).`;
      state.lastError = state.freshnessReason;

      this.endpointHealth.set(`history-${timeframe}`, {
        name: `TRX WinGo ${timeframe} History`,
        url: spec.historyEndpoint,
        status: 'DEGRADED',
        lastHttpStatus: historyResult.metrics.httpStatus,
        lastLatencyMs: historyResult.metrics.latencyMs,
        lastCheckedMs: syncNow,
        lastError: state.freshnessReason,
      });
      this.db.recordSyncLog({
        endpoint: spec.historyEndpoint,
        timeframe,
        status: 'ERROR',
        httpStatus: historyResult.metrics.httpStatus,
        recordsSynced: 0,
        latencyMs: historyResult.metrics.latencyMs,
        errorMessage: state.freshnessReason,
      });
      return;
    }

    const validatedLatest = validRecords.reduce<string | null>(
      (max, r) => (!max || r.issueNumber > max ? r.issueNumber : max),
      null,
    );
    if (
      validatedLatest &&
      (!state.latestValidatedPeriodId || validatedLatest > state.latestValidatedPeriodId)
    ) {
      state.latestValidatedPeriodId = validatedLatest;
    }

    // Upsert valid records regardless of input order (canonical DB handles dedup & conflict protection)
    const summary = this.db.upsertSettledResults(
      validRecords,
      historyResult.serviceTimeMs,
      'OFFICIAL_WINGO_AND_TRON',
    );
    state.acceptedRecordsCount += summary.inserted;
    state.duplicateRecordsCount += summary.duplicatesSkipped;

    const canonicalLatest = this.db.getLatestResult(timeframe);
    if (canonicalLatest) {
      state.lastProcessedPeriodId = canonicalLatest.issueNumber;
    }

    // Rule: Detect stale / repeated old period whose window already expired past grace threshold
    const isScheduleExpired = effectiveNow > schedule.current.endTime + this.scheduleStaleGraceMs;
    const isOlderThanKnown =
      state.schedule !== null &&
      schedule.current.issueNumber < state.schedule.current.issueNumber;

    if (isScheduleExpired || isOlderThanKnown) {
      state.officialApiStatus = 'LIVE';
      state.officialApiHttpStatus = schedMetrics.httpStatus;
      state.apiRequestStatus = 'STALE_PERIOD';
      state.isStalePayload = true;
      state.wasOfflineOrStale = true;
      state.freshnessReason = isOlderThanKnown
        ? `Upstream returned older period ${schedule.current.issueNumber} (expected >= ${state.schedule?.current.issueNumber}).`
        : `Upstream repeatedly returned expired period ${schedule.current.issueNumber} (closed ${Math.round((effectiveNow - schedule.current.endTime) / 1000)}s ago).`;
      state.lastError = state.freshnessReason;

      this.endpointHealth.set(`schedule-${timeframe}`, {
        name: `TRX WinGo ${timeframe} Schedule`,
        url: spec.scheduleEndpoint,
        status: 'DEGRADED',
        lastHttpStatus: schedMetrics.httpStatus,
        lastLatencyMs: schedMetrics.latencyMs,
        lastCheckedMs: syncNow,
        lastError: state.freshnessReason,
      });
      // Still allow settling a delayed valid result that matches an already-locked PENDING prediction
      this.evaluateSettledPredictions(timeframe, validRecords);
      return;
    }

    // Fresh, non-empty, validated official API response!
    if (isNewerSchedule(schedule, state.schedule)) {
      state.schedule = schedule;
      this.db.upsertSchedule(schedule);
    }

    const recoveredFromOffline = state.wasOfflineOrStale || state.consecutiveFailures > 0;
    state.officialApiStatus = 'LIVE';
    state.officialApiHttpStatus = 200;
    state.apiRequestStatus = 'HTTP 200 OK';
    state.sourceMode = 'OFFICIAL_WINGO_AND_TRON';
    state.lastScheduleSyncMs = syncNow;
    state.lastHistorySyncMs = syncNow;
    state.lastSuccessfulSyncMs = syncNow;
    state.lastFreshDataMs = syncNow;
    state.consecutiveFailures = 0;
    state.isStalePayload = false;
    state.wasOfflineOrStale = false;
    state.lastError = null;
    state.freshnessReason = null;

    this.endpointHealth.set(`schedule-${timeframe}`, {
      name: `TRX WinGo ${timeframe} Schedule`,
      url: spec.scheduleEndpoint,
      status: 'HEALTHY',
      lastHttpStatus: schedMetrics.httpStatus,
      lastLatencyMs: schedMetrics.latencyMs,
      lastCheckedMs: syncNow,
      lastError: null,
    });
    this.endpointHealth.set(`history-${timeframe}`, {
      name: `TRX WinGo ${timeframe} History`,
      url: spec.historyEndpoint,
      status: 'HEALTHY',
      lastHttpStatus: historyResult.metrics.httpStatus,
      lastLatencyMs: historyResult.metrics.latencyMs,
      lastCheckedMs: syncNow,
      lastError: null,
    });

    this.db.recordSyncLog({
      endpoint: spec.historyEndpoint,
      timeframe,
      status: 'SUCCESS',
      httpStatus: historyResult.metrics.httpStatus,
      recordsSynced: summary.inserted,
      latencyMs: historyResult.metrics.latencyMs,
      errorMessage: null,
    });

    if (recoveredFromOffline && state.schedule) {
      this.db.recordNotificationOnce({
        timeframe,
        periodId: state.schedule.current.issueNumber,
        eventType: 'API_RECOVERED',
        title: `${timeframe} · Feed Recovered`,
        subtitle: `Live synchronization resumed at period #${state.schedule.current.issueNumber.slice(-3)}`,
        predicted: null,
        actual: null,
        actualNumber: null,
        verificationStatus: 'OFFICIAL_SETTLED',
      });
    }

    // Independently verify TRON block hashes in background (never synthesizes WinGo results)
    await this.refreshTronHead();
    await this.enrichUnverifiedBlocksFromTron();
    this.finalizePeriodCycle(timeframe, validRecords);
  }

  private async performSyncCycle(timeframe: TimeframeKey, reason: string = 'poll'): Promise<void> {
    const state = this.tfState[timeframe];
    const spec = TIMEFRAME_SPECS[timeframe];
    const now = this.nowFn();

    // Always try official TRX WinGo API on manual sync, or after bounded backoff cooldown on 403
    let officialHandled = false;
    const isManual = reason === 'manual' || reason === 'startup';
    // If an active authorized 1M browser or external adapter ingested fresh official data recently,
    // do not overwrite LIVE state with a redundant background poll from a blocked server IP.
    if (
      timeframe === '1M' &&
      !isManual &&
      state.lastExternalIngestMs !== null &&
      now - state.lastExternalIngestMs < 20_000
    ) {
      return;
    }

    const effectiveRetryCooldownMs =
      timeframe === '1M' && state.officialApiStatus === 'BLOCKED_OR_UNAVAILABLE'
        ? Math.min(60_000, this.officialRetryCooldownMs * Math.pow(2, Math.min(2, state.consecutiveFailures)))
        : this.officialRetryCooldownMs;
    const shouldTryOfficial =
      isManual ||
      state.officialApiStatus !== 'BLOCKED_OR_UNAVAILABLE' ||
      now - state.lastOfficialCheckMs >= effectiveRetryCooldownMs;

    if (shouldTryOfficial) {
      state.lastOfficialCheckMs = now;
      try {
        const [{ schedule, metrics: schedMetrics }, historyResult] = await Promise.all([
          this.transport.fetchAuthoritativeSchedule(timeframe),
          this.transport.fetchOfficialHistory(timeframe),
        ]);

        await this.processValidatedOfficialResponse(timeframe, schedule, historyResult, schedMetrics);
        officialHandled = true;
      } catch (err) {
        const httpStatus =
          err instanceof UpstreamHttpError || err instanceof UpstreamMalformedError
            ? err.httpStatus
            : null;
        const latencyMs =
          err instanceof UpstreamHttpError || err instanceof UpstreamMalformedError
            ? err.latencyMs
            : 0;
        const message = err instanceof Error ? err.message : String(err);

        if (httpStatus === 403 || httpStatus === 404) {
          state.officialApiStatus = 'BLOCKED_OR_UNAVAILABLE';
        }
        state.officialApiHttpStatus = httpStatus;
        state.apiRequestStatus = classifyApiErrorStatus(err);

        if (err instanceof UpstreamMalformedError) {
          state.rejectedRecordsCount += 1;
        }

        this.endpointHealth.set(`schedule-${timeframe}`, {
          name: `TRX WinGo ${timeframe} Schedule`,
          url: spec.scheduleEndpoint,
          status: 'UNAVAILABLE',
          lastHttpStatus: httpStatus,
          lastLatencyMs: latencyMs,
          lastCheckedMs: this.nowFn(),
          lastError: message,
        });
        this.endpointHealth.set(`history-${timeframe}`, {
          name: `TRX WinGo ${timeframe} History`,
          url: spec.historyEndpoint,
          status: 'UNAVAILABLE',
          lastHttpStatus: httpStatus,
          lastLatencyMs: latencyMs,
          lastCheckedMs: this.nowFn(),
          lastError: message,
        });

        this.db.recordSyncLog({
          endpoint: spec.scheduleEndpoint,
          timeframe,
          status: 'ERROR',
          httpStatus,
          recordsSynced: 0,
          latencyMs,
          errorMessage: message,
        });

        if (!this.enableTronDirectFallback) {
          this.markDisconnected(timeframe, message);
          // Refresh TRON head block strictly for independent blockchain telemetry (never fabricates WinGo results)
          if (this.lastTronSyncMs === null || this.nowFn() - this.lastTronSyncMs >= 15_000) {
            await this.refreshTronHead();
          }
          return;
        }
      }
    } else if (!this.enableTronDirectFallback) {
      // Official API is within 403 retry cooldown — preserve honest DISCONNECTED status without fabricating data
      if (state.consecutiveFailures === 0) {
        this.markDisconnected(
          timeframe,
          state.lastError ?? `Official ${timeframe} API unavailable (HTTP ${state.officialApiHttpStatus ?? 'N/A'}).`,
        );
      }
      return;
    }

    // Opt-in legacy TRON Direct fallback ONLY when explicitly enabled via options (disabled in production)
    if (!officialHandled && this.enableTronDirectFallback) {
      const { head: tronHead, isStaleBlock } = await this.refreshTronHead();
      if (tronHead && !isStaleBlock) {
        await this.syncFromTronMainnetDirect(timeframe, tronHead);
      } else if (tronHead && isStaleBlock) {
        state.isStalePayload = true;
        state.wasOfflineOrStale = true;
        state.freshnessReason =
          this.lastTronError ?? `TRON Mainnet head block #${tronHead.blockNumber} is stale.`;
        state.lastError = state.freshnessReason;
      } else {
        this.markDisconnected(
          timeframe,
          this.lastTronError ??
            `Both official ${timeframe} feed and TRON Mainnet RPC are unreachable.`,
        );
      }
    }
  }

  private markDisconnected(timeframe: TimeframeKey, reason: string): void {
    const state = this.tfState[timeframe];
    state.consecutiveFailures += 1;
    state.wasOfflineOrStale = true;
    state.lastError = reason;
    state.freshnessReason = reason;
    if (state.lastFreshDataMs === null) {
      state.sourceMode = 'UNAVAILABLE';
    }
  }

  private async syncFromTronMainnetDirect(
    timeframe: TimeframeKey,
    tronHead: TronMainnetBlockData,
  ): Promise<void> {
    const state = this.tfState[timeframe];
    const now = this.nowFn();

    const schedule = buildTronDirectSchedule(timeframe, tronHead.blockTimestamp);

    if (now > schedule.current.endTime + this.scheduleStaleGraceMs) {
      state.isStalePayload = true;
      state.wasOfflineOrStale = true;
      state.freshnessReason = `TRON head block #${tronHead.blockNumber} maps to expired period ${schedule.current.issueNumber}.`;
      state.lastError = state.freshnessReason;
      return;
    }

    if (isNewerSchedule(schedule, state.schedule)) {
      state.schedule = schedule;
      this.db.upsertSchedule(schedule);
    }
    state.lastScheduleSyncMs = now;
    state.sourceMode = 'TRON_MAINNET_DIRECT';

    const storedCount = this.db.getTotalResultCount(timeframe);
    const newlySettled: SettledResultRecord[] = [];

    const prevSlot = schedule.previous;
    const existingPrev = this.db.getResultByIssueNumber(timeframe, prevSlot.issueNumber);
    if (!existingPrev && prevSlot.endTime <= tronHead.blockTimestamp) {
      try {
        const matched = await this.transport.correlatePeriodToTronBlock(prevSlot.endTime, tronHead);
        if (matched) {
          this.missingBlocksDetectedTotal += matched.missingBlocksInWindow.length;
          const record = buildTronVerifiedResultRecord(timeframe, prevSlot.issueNumber, matched.block);
          if (isValidSettledRecord(record)) {
            this.db.upsertSettledResults([record], tronHead.blockTimestamp, 'TRON_MAINNET_DIRECT');
            this.db.saveTronBlockVerification({
              blockNumber: matched.block.blockNumber,
              fullBlockId: matched.block.fullBlockId,
              blockTimestamp: matched.block.blockTimestamp,
              periodId: prevSlot.issueNumber,
              timeframe,
              txCount: matched.block.txCount,
              txIds: matched.block.txIds,
              verificationState: 'VERIFIED',
              correlationDeltaMs: matched.correlationDeltaMs,
            });
            newlySettled.push(record);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.markDisconnected(timeframe, `TRON block correlation failed: ${msg}`);
        return;
      }
    }

    const targetInitialCount = timeframe === '1M' ? 36 : 24;
    if (storedCount < targetInitialCount) {
      await this.backfillFromTronMainnet(timeframe, tronHead, targetInitialCount);
    }

    const syncDoneNow = this.nowFn();
    const canonicalLatest = this.db.getLatestResult(timeframe);
    if (canonicalLatest) {
      state.lastProcessedPeriodId = canonicalLatest.issueNumber;
    }

    const recoveredFromOffline = state.wasOfflineOrStale || state.consecutiveFailures > 0;
    state.lastHistorySyncMs = syncDoneNow;
    state.lastSuccessfulSyncMs = syncDoneNow;
    state.lastFreshDataMs = syncDoneNow;
    state.consecutiveFailures = 0;
    state.isStalePayload = false;
    state.wasOfflineOrStale = false;
    state.lastError = null;
    state.freshnessReason = null;

    if (recoveredFromOffline && state.schedule) {
      this.db.recordNotificationOnce({
        timeframe,
        periodId: state.schedule.current.issueNumber,
        eventType: 'API_RECOVERED',
        title: `${timeframe} · Feed Recovered`,
        subtitle: `TRON Mainnet sync resumed at block #${tronHead.blockNumber.toLocaleString()}`,
        predicted: null,
        actual: null,
        actualNumber: null,
        verificationStatus: 'TRON_MAINNET_VERIFIED',
      });
    }

    this.finalizePeriodCycle(timeframe, newlySettled);
  }

  private async backfillFromTronMainnet(
    timeframe: TimeframeKey,
    tronHead: TronMainnetBlockData,
    targetCount: number,
  ): Promise<number> {
    const state = this.tfState[timeframe];
    if (state.backfillPromise) {
      await state.backfillPromise;
      return 0;
    }

    let recoveredTotal = 0;
    state.backfillPromise = (async () => {
      const spec = TIMEFRAME_SPECS[timeframe];
      const intervalMs = spec.intervalMs;
      const currentStart = Math.floor(tronHead.blockTimestamp / intervalMs) * intervalMs;

      const recordsToInsert: SettledResultRecord[] = [];
      const blockVerifications: Array<{
        block: TronMainnetBlockData;
        periodId: string;
        deltaMs: number;
      }> = [];

      if (timeframe === '1M') {
        const allBlocks: TronMainnetBlockData[] = [];
        const batches = Math.min(8, Math.ceil((targetCount * 21) / 100));
        for (let b = 0; b < batches; b++) {
          if (this.stopped) break;
          const endExclusive = tronHead.blockNumber + 1 - b * 100;
          const startNum = Math.max(1, endExclusive - 100);
          try {
            const { blocks, missingBlockNumbers } = await this.transport.fetchTronBlockRange(
              startNum,
              endExclusive,
            );
            this.missingBlocksDetectedTotal += missingBlockNumbers.length;
            allBlocks.push(...blocks);
          } catch {
            break;
          }
          if (b < batches - 1) {
            await new Promise((r) => setTimeout(r, 150));
          }
        }

        allBlocks.sort((a, b) => a.blockNumber - b.blockNumber);
        for (let k = 1; k <= targetCount; k++) {
          const periodStart = currentStart - k * intervalMs;
          const periodEnd = periodStart + intervalMs;
          const issueNumber = buildUtcIssueNumber(timeframe, periodStart);
          if (this.db.getResultByIssueNumber(timeframe, issueNumber)) continue;

          const hit = pickBlockByTimestamp(allBlocks, periodEnd);
          if (hit) {
            recordsToInsert.push(buildTronVerifiedResultRecord(timeframe, issueNumber, hit.block));
            blockVerifications.push({
              block: hit.block,
              periodId: issueNumber,
              deltaMs: hit.deltaMs,
            });
          }
        }
      } else {
        for (let k = 1; k <= targetCount; k++) {
          if (this.stopped) break;
          const periodStart = currentStart - k * intervalMs;
          const periodEnd = periodStart + intervalMs;
          const issueNumber = buildUtcIssueNumber(timeframe, periodStart);
          if (this.db.getResultByIssueNumber(timeframe, issueNumber)) continue;

          try {
            const matched = await this.transport.correlatePeriodToTronBlock(periodEnd, tronHead);
            if (matched) {
              this.missingBlocksDetectedTotal += matched.missingBlocksInWindow.length;
              recordsToInsert.push(
                buildTronVerifiedResultRecord(timeframe, issueNumber, matched.block),
              );
              blockVerifications.push({
                block: matched.block,
                periodId: issueNumber,
                deltaMs: matched.correlationDeltaMs,
              });
            }
          } catch {
            break;
          }
          await new Promise((r) => setTimeout(r, 120));
        }
      }

      if (recordsToInsert.length > 0) {
        const summary = this.db.upsertSettledResults(
          recordsToInsert,
          tronHead.blockTimestamp,
          'TRON_MAINNET_DIRECT',
        );
        for (const bv of blockVerifications) {
          this.db.saveTronBlockVerification({
            blockNumber: bv.block.blockNumber,
            fullBlockId: bv.block.fullBlockId,
            blockTimestamp: bv.block.blockTimestamp,
            periodId: bv.periodId,
            timeframe,
            txCount: bv.block.txCount,
            txIds: bv.block.txIds,
            verificationState: 'VERIFIED',
            correlationDeltaMs: bv.deltaMs,
          });
        }
        recoveredTotal = summary.inserted;
      }
    })().finally(() => {
      state.backfillPromise = null;
    });

    await state.backfillPromise;
    return recoveredTotal;
  }

  private async enrichUnverifiedBlocksFromTron(): Promise<void> {
    const pending = this.db.getUnverifiedBlocks(3);
    for (const blk of pending) {
      try {
        const tronBlock = await this.transport.fetchTronBlockByNumber(blk.blockNumber);
        const verification = verifyBlockAssociation(blk.blockNumber, blk.blockId, tronBlock);
        this.db.saveTronBlockVerification({
          blockNumber: tronBlock.blockNumber,
          fullBlockId: tronBlock.fullBlockId,
          blockTimestamp: tronBlock.blockTimestamp,
          periodId: blk.periodId || null,
          timeframe: blk.timeframe,
          txCount: tronBlock.txCount,
          txIds: tronBlock.txIds,
          verificationState: verification.state,
          correlationDeltaMs: verification.correlationDeltaMs,
        });
        this.lastTronSyncMs = this.nowFn();
      } catch {
        this.db.markTronBlockStatus(blk.blockNumber, 'FAILED');
        break;
      }
    }
  }

  private evaluateSettledPredictions(
    timeframe: TimeframeKey,
    settledRecords: SettledResultRecord[],
  ): void {
    const state = this.tfState[timeframe];
    const validCandidates = settledRecords.filter(isValidSettledRecord);

    for (const settled of validCandidates) {
      const canonical = this.db.getResultByIssueNumber(timeframe, settled.issueNumber);
      if (!canonical || !isValidSettledRecord(canonical)) continue;

      const evaluated = this.db.settlePredictionIfPending(
        timeframe,
        canonical.issueNumber,
        canonical.classification,
        canonical.number,
      );
      if (evaluated && state.hasCompletedInitialSeed) {
        this.db.recordNotificationOnce({
          timeframe,
          periodId: canonical.issueNumber,
          eventType: evaluated.status,
          title: `${timeframe} · Period #${canonical.issueNumber.slice(-3)}`,
          subtitle: `${evaluated.status} · Actual ${canonical.number} (${canonical.classification})`,
          predicted: evaluated.predictionValue,
          actual: canonical.classification,
          actualNumber: canonical.number,
          verificationStatus: canonical.verificationStatus,
        });
      }
    }
  }

  private finalizePeriodCycle(
    timeframe: TimeframeKey,
    newlySettledRecords: SettledResultRecord[],
  ): void {
    const state = this.tfState[timeframe];

    const latestFromDb = this.db.getLatestResult(timeframe);
    const candidates =
      newlySettledRecords.length > 0 ? newlySettledRecords : latestFromDb ? [latestFromDb] : [];
    this.evaluateSettledPredictions(timeframe, candidates);

    const verifiedRecords = this.db.getRecentSettledRecords(timeframe, 300);
    const analysis = evaluateHighWeightedPatternEngine(timeframe, verifiedRecords, this.nowFn());
    state.cachedAnalysis = analysis;

    const connectionState = this.computeConnectionState(timeframe, this.nowFn());
    const currentIssue = state.schedule?.current.issueNumber ?? null;
    const prevIssue = state.schedule?.previous.issueNumber ?? null;
    const prevSettled = !prevIssue || Boolean(this.db.getResultByIssueNumber(timeframe, prevIssue));

    if (
      connectionState === 'LIVE' &&
      currentIssue &&
      prevSettled &&
      analysis.status === 'READY' &&
      analysis.analyticalOutput &&
      analysis.bigWeightedScore !== null &&
      analysis.smallWeightedScore !== null &&
      analysis.confidence !== null &&
      analysis.uncertainty !== null
    ) {
      const alreadySettled = this.db.getResultByIssueNumber(timeframe, currentIssue);
      if (!alreadySettled) {
        this.db.lockPredictionIfAbsent({
          timeframe,
          periodId: currentIssue,
          predictionValue: analysis.analyticalOutput,
          bigWeightedScore: analysis.bigWeightedScore,
          smallWeightedScore: analysis.smallWeightedScore,
          confidence: analysis.confidence,
          uncertainty: analysis.uncertainty,
          calculationVersion: analysis.methodVersion,
        });
      }
    }

    if (verifiedRecords.length > 0) {
      state.hasCompletedInitialSeed = true;
    }
  }

  public computeConnectionState(timeframe: TimeframeKey, now: number = this.nowFn()): ConnectionState {
    const state = this.tfState[timeframe];
    const serverNow = now + this.serverClockOffsetMs;

    if (
      this.syncInFlight.has(timeframe) &&
      (state.consecutiveFailures > 0 || state.isStalePayload || state.wasOfflineOrStale)
    ) {
      return 'RECOVERING';
    }

    if (state.consecutiveFailures >= 1) {
      return 'DISCONNECTED';
    }

    if (state.isStalePayload) {
      return 'STALE';
    }

    if (state.lastFreshDataMs === null) {
      return 'CONNECTING';
    }

    if (now - state.lastFreshDataMs > this.staleThresholdMs) {
      return 'STALE';
    }

    if (state.schedule && serverNow > state.schedule.current.endTime + this.scheduleStaleGraceMs) {
      return 'STALE';
    }

    return 'LIVE';
  }

  /**
   * Recovers missed historical periods strictly from the official TRX WinGo history API
   * (GetHistoryIssuePage.json). Never synthesizes or guesses results when the API fails.
   */
  public async runRecovery(timeframe: TimeframeKey): Promise<{
    timeframe: TimeframeKey;
    missingDetected: number;
    recovered: number;
    error?: string;
  }> {
    const state = this.tfState[timeframe];
    const beforeMissing = this.db.getSyncCursors().find((c) => c.timeframe === timeframe)
      ?.missingPeriodsDetected ?? 0;

    try {
      const historyResult = await this.transport.fetchOfficialHistory(timeframe);
      const validRecords = historyResult.records.filter(isValidSettledRecord);
      state.rejectedRecordsCount +=
        (historyResult.rejectedCount ?? 0) + (historyResult.records.length - validRecords.length);
      state.duplicateRecordsCount += historyResult.duplicateCount ?? 0;

      if (validRecords.length === 0) {
        const details = `Official ${timeframe} history endpoint returned 0 validated records during recovery.`;
        this.db.recordRecoveryLog({
          timeframe,
          eventType: 'RECOVERY_FAILED',
          details,
          periodRange: null,
          recordsAffected: 0,
        });
        return { timeframe, missingDetected: beforeMissing, recovered: 0, error: details };
      }

      const summary = this.db.upsertSettledResults(
        validRecords,
        historyResult.serviceTimeMs,
        'OFFICIAL_WINGO_AND_TRON',
      );
      state.acceptedRecordsCount += summary.inserted;
      state.duplicateRecordsCount += summary.duplicatesSkipped;

      const canonicalLatest = this.db.getLatestResult(timeframe);
      if (canonicalLatest) {
        state.lastProcessedPeriodId = canonicalLatest.issueNumber;
        state.latestValidatedPeriodId = canonicalLatest.issueNumber;
      }

      if (summary.inserted > 0) {
        const oldest = validRecords[validRecords.length - 1]?.issueNumber;
        const newest = validRecords[0]?.issueNumber;
        this.db.recordRecoveryLog({
          timeframe,
          eventType: 'GAP_RECOVERED',
          details: `Recovered ${summary.inserted} verified ${timeframe} record${summary.inserted === 1 ? '' : 's'} from official history API.`,
          periodRange: oldest && newest ? `${oldest} → ${newest}` : null,
          recordsAffected: summary.inserted,
        });
        this.evaluateSettledPredictions(timeframe, validRecords);
      }

      const updatedRecords = this.db.getRecentSettledRecords(timeframe, 300);
      state.cachedAnalysis = evaluateHighWeightedPatternEngine(
        timeframe,
        updatedRecords,
        this.nowFn(),
      );

      return {
        timeframe,
        missingDetected: Math.max(beforeMissing, summary.missingDetected.length),
        recovered: summary.inserted,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.recordRecoveryLog({
        timeframe,
        eventType: 'RECOVERY_FAILED',
        details: `Official ${timeframe} history recovery failed: ${msg}`,
        periodRange: null,
        recordsAffected: 0,
      });
      return {
        timeframe,
        missingDetected: beforeMissing,
        recovered: 0,
        error: msg,
      };
    }
  }

  private scheduleNextPoll(): void {
    if (this.stopped) return;
    const state = this.tfState[this.activeTimeframe];
    let delayMs = DEFAULT_NORMAL_POLL_MS;

    if (state.consecutiveFailures > 0) {
      delayMs = Math.min(20_000, 3_000 * Math.pow(2, Math.min(state.consecutiveFailures - 1, 3)));
    } else if (state.schedule) {
      const remainingMs = state.schedule.current.endTime - this.getServerNowMs();
      if (remainingMs <= 5_000) {
        delayMs = DEFAULT_BOUNDARY_POLL_MS;
      }
    }

    this.pollTimer = setTimeout(() => {
      void this.syncTimeframe(this.activeTimeframe, 'poll').finally(() => {
        if (!this.stopped) {
          this.scheduleNextPoll();
        }
      });
    }, delayMs);
  }

  public getDiagnostics(timeframe: TimeframeKey): SyncDiagnostics {
    const state = this.tfState[timeframe];
    const now = this.nowFn();
    const connectionState = this.computeConnectionState(timeframe, now);
    const latestDb = this.db.getLatestResult(timeframe);
    const chartPoints = this.db.getRecentSettledRecords(timeframe, 30).length;

    return {
      timeframe,
      apiRequestStatus: state.apiRequestStatus,
      lastSuccessfulApiResponseMs: state.lastSuccessfulSyncMs,
      latestReceivedPeriodId: state.latestReceivedPeriodId,
      latestValidatedPeriodId: state.latestValidatedPeriodId ?? latestDb?.issueNumber ?? null,
      latestDatabasePeriodId: latestDb?.issueNumber ?? null,
      acceptedRecordsCount: state.acceptedRecordsCount,
      rejectedRecordsCount: state.rejectedRecordsCount,
      duplicateRecordsCount: state.duplicateRecordsCount,
      connectionState,
      liveChartDataSource: LIVE_CHART_DATA_SOURCE_LABEL,
      chartPointCount: chartPoints,
    };
  }

  public getAnalysisPayload(timeframe: TimeframeKey): HighWeightedAnalysisPayload {
    const records = this.db.getRecentSettledRecords(timeframe, 300);
    const state = this.tfState[timeframe];
    const analysis = evaluateHighWeightedPatternEngine(
      timeframe,
      records,
      state.lastHistorySyncMs ?? this.nowFn(),
    );
    state.cachedAnalysis = analysis;
    return analysis;
  }

  public getLiveTronHeadStatus(): LiveTronHeadStatus {
    const head = this.latestTronHead;
    let verificationState: TronVerificationState = 'PENDING';
    if (head && !this.lastTronError) {
      verificationState = 'VERIFIED';
    } else if (this.lastTronError && !head) {
      verificationState = 'UNAVAILABLE';
    } else if (this.lastTronError) {
      verificationState = 'FAILED';
    }

    return {
      network: 'TRON Mainnet',
      verificationState,
      latestBlockNumber: head?.blockNumber ?? null,
      latestBlockHash: head?.fullBlockId ?? null,
      latestBlockTimestamp: head?.blockTimestamp ?? null,
      latestTxCount: head?.txCount ?? 0,
      latestSampleTxIds: head?.txIds.slice(0, 8) ?? [],
      lastSuccessfulVerificationMs: this.lastTronSyncMs,
      lastError: this.lastTronError,
      missingBlocksDetected: this.missingBlocksDetectedTotal,
    };
  }

  public getTimeframeAvailabilityList(): TimeframeAvailability[] {
    return TIMEFRAME_KEYS.map((tf) => {
      const s = this.tfState[tf];
      const storedRecords = this.db.getTotalResultCount(tf);
      const latest = this.db.getLatestResult(tf);
      const available = s.officialApiStatus === 'LIVE' || storedRecords > 0;
      const note =
        s.officialApiStatus === 'LIVE'
          ? 'Official TRX WinGo API Connected'
          : s.officialApiHttpStatus
            ? `Official API HTTP ${s.officialApiHttpStatus} (${s.apiRequestStatus})`
            : 'Awaiting official API response';

      return {
        timeframe: tf,
        gameCode: TIMEFRAME_SPECS[tf].gameCode,
        available,
        sourceMode: s.sourceMode,
        storedRecords,
        latestIssueNumber: latest?.issueNumber ?? null,
        lastSyncMs: s.lastSuccessfulSyncMs,
        officialApiStatus: s.officialApiStatus,
        officialApiHttpStatus: s.officialApiHttpStatus,
        note,
      };
    });
  }

  public getDashboardState(timeframe: TimeframeKey): DashboardStatePayload {
    const state = this.tfState[timeframe];
    const now = this.nowFn();
    const serverNowMs = this.getServerNowMs();

    const connectionState = this.computeConnectionState(timeframe, now);

    let freshnessReason = state.freshnessReason;
    if (connectionState === 'STALE' && !freshnessReason) {
      if (state.lastFreshDataMs !== null && now - state.lastFreshDataMs > this.staleThresholdMs) {
        freshnessReason = `No fresh verified update received for ${Math.round((now - state.lastFreshDataMs) / 1000)}s.`;
      } else if (
        state.schedule &&
        serverNowMs > state.schedule.current.endTime + this.scheduleStaleGraceMs
      ) {
        freshnessReason = `Period ${state.schedule.current.issueNumber} closed without a fresh live update from upstream.`;
      }
    }

    const currentIssue = state.schedule?.current.issueNumber ?? null;
    const countdownSeconds = state.schedule
      ? computeCountdownSeconds(state.schedule.current.endTime, serverNowMs)
      : 0;

    const analysis = this.getAnalysisPayload(timeframe);
    const persistedPrediction = currentIssue
      ? this.db.getPredictionForPeriod(timeframe, currentIssue)
      : null;
    const matchingSettledResult = currentIssue
      ? this.db.getResultByIssueNumber(timeframe, currentIssue)
      : null;

    const prediction = resolvePredictionState({
      timeframe,
      schedule: state.schedule,
      countdownSeconds,
      connectionState,
      analysis,
      persistedPrediction,
      matchingSettledResult,
    });

    const latestResult = this.db.getLatestResultWithAudit(timeframe);
    const lastProcessedPeriodId = state.lastProcessedPeriodId ?? latestResult?.issueNumber ?? null;

    return {
      timeframe,
      connectionState,
      dataSourceMode: state.sourceMode,
      lastError: state.lastError,
      freshnessReason,
      lastSuccessfulSyncMs: state.lastSuccessfulSyncMs,
      lastFreshDataMs: state.lastFreshDataMs,
      lastProcessedPeriodId,
      lastScheduleSyncMs: state.lastScheduleSyncMs,
      lastHistorySyncMs: state.lastHistorySyncMs,
      lastTronSyncMs: this.lastTronSyncMs,
      serverTimeMs: serverNowMs,
      consecutiveFailures: state.consecutiveFailures,
      totalStoredRecords: this.db.getTotalResultCount(timeframe),
      schedule: state.schedule,
      latestResult,
      prediction,
      evaluationSummary: this.db.getEvaluationSummary(timeframe),
      tronHead: this.getLiveTronHeadStatus(),
      timeframes: this.getTimeframeAvailabilityList(),
      diagnostics: this.getDiagnostics(timeframe),
    };
  }

  public getRecoveryAndHealthPayload(): RecoveryAndHealthPayload {
    return {
      cursors: this.db.getSyncCursors(),
      recoveryLogs: this.db.getRecentRecoveryLogs(25),
      syncLogs: this.db.getRecentSyncLogs(25),
      diagnostics: {
        '1M': this.getDiagnostics('1M'),
        '3M': this.getDiagnostics('3M'),
        '5M': this.getDiagnostics('5M'),
        '10M': this.getDiagnostics('10M'),
      },
      upstreamEndpoints: Array.from(this.endpointHealth.values()),
      databaseSummary: this.db.getDatabaseSummary(),
    };
  }
}
