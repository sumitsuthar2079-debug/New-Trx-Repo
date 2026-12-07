export type PrimaryClassification = 'BIG' | 'SMALL';

export type TimeframeKey = '1M' | '3M' | '5M' | '10M';

export type GameModeCode = 'TrxWinGo_1M' | 'TrxWinGo_3M' | 'TrxWinGo_5M' | 'TrxWinGo_10M';

export type ConnectionState =
  | 'LIVE'
  | 'STALE'
  | 'DISCONNECTED'
  | 'RECOVERING'
  | 'CONNECTING';

export type DataSourceMode =
  | 'OFFICIAL_WINGO_AND_TRON'
  | 'TRON_MAINNET_DIRECT'
  | 'UNAVAILABLE';

export type RecordVerificationStatus = 'OFFICIAL_SETTLED' | 'TRON_MAINNET_VERIFIED';

export type TronVerificationState =
  | 'VERIFIED'
  | 'PENDING'
  | 'MISMATCH'
  | 'UNAVAILABLE'
  | 'FAILED';

export type EvaluationStatus = 'WIN' | 'LOSS' | 'PENDING' | 'UNTRACKED';

export interface TimeframeSpec {
  key: TimeframeKey;
  gameCode: GameModeCode;
  label: string;
  intervalMinute: number;
  intervalMs: number;
  scheduleEndpoint: string;
  historyEndpoint: string;
  issuePrefixCode: string;
}

export interface ScheduleSlot {
  issueNumber: string;
  startTime: number;
  endTime: number;
}

export interface AuthoritativeSchedule {
  timeframe: TimeframeKey;
  gameCode: GameModeCode;
  intervalMinute: number;
  state: number;
  previous: ScheduleSlot;
  current: ScheduleSlot;
  next: ScheduleSlot;
  fetchedAtMs: number;
  sourceMode: DataSourceMode;
}

export interface SettledResultRecord {
  timeframe: TimeframeKey;
  gameCode: GameModeCode;
  issueNumber: string;
  number: number;
  classification: PrimaryClassification;
  color: string;
  premium: string;
  sumValue: number;
  blockNumber: number;
  blockId: string;
  blockTimestamp: number;
  verificationStatus: RecordVerificationStatus;
  settledAtMs: number;
}

export interface HistoryRecordWithAudit extends SettledResultRecord {
  predictedOutput: PrimaryClassification | null;
  predictedConfidence: number | null;
  predictedBigScore: number | null;
  predictedSmallScore: number | null;
  evaluationStatus: EvaluationStatus;
  tronVerificationState: TronVerificationState;
  tronFullBlockId: string | null;
  tronTxCount: number;
  tronPrimaryTxId: string | null;
  tronVerifiedAtMs: number | null;
}

export interface TronBlockRecord {
  blockNumber: number;
  fullBlockId: string;
  hashTail: string;
  blockTimestamp: number;
  txCount: number;
  sampleTxIds: string[];
  associatedPeriodId: string | null;
  timeframe: TimeframeKey | null;
  verificationState: TronVerificationState;
  correlationDeltaMs: number | null;
  lastVerifiedAtMs: number;
  source: 'TRON_MAINNET_RPC';
}

export interface LiveTronHeadStatus {
  network: 'TRON Mainnet';
  verificationState: TronVerificationState;
  latestBlockNumber: number | null;
  latestBlockHash: string | null;
  latestBlockTimestamp: number | null;
  latestTxCount: number;
  latestSampleTxIds: string[];
  lastSuccessfulVerificationMs: number | null;
  lastError: string | null;
  missingBlocksDetected: number;
}

export interface WeightedFactorDetail {
  id: string;
  name: string;
  weight: number;
  bigScore: number;
  smallScore: number;
  weightedBigContribution: number;
  weightedSmallContribution: number;
  evidenceSummary: string;
}

export interface PatternObservation {
  patternId: string;
  patternName: string;
  sequenceLabel: string;
  length: number;
  occurrenceCount: number;
  followingBigCount: number;
  followingSmallCount: number;
  followingBigPct: number;
  followingSmallPct: number;
  sampleSize: number;
  currentlyActive: boolean;
  dominantNext: PrimaryClassification | 'EVEN';
}

export interface HighWeightedAnalysisPayload {
  timeframe: TimeframeKey;
  status: 'READY' | 'INSUFFICIENT_DATA' | 'UNAVAILABLE';
  methodVersion: string;
  sampleSize: number;
  minRequiredSample: number;
  dataWindowLabel: string;
  analyticalOutput: PrimaryClassification | null;
  bigWeightedScore: number | null;
  smallWeightedScore: number | null;
  scoreSpread: number | null;
  confidence: number | null;
  uncertainty: number | null;
  standardErrorPct: number | null;
  regimeLabel: 'TRENDING_BIG' | 'TRENDING_SMALL' | 'ALTERNATING' | 'BALANCED' | 'INSUFFICIENT';
  trendShiftDetected: boolean;
  trendShiftSummary: string;
  activePatternCount: number;
  lastAnalyzedAtMs: number | null;
  reasoningSummary: string;
  factors: WeightedFactorDetail[];
  observations: PatternObservation[];
}

export type PredictionLifecycleStatus =
  | 'PENDING'
  | 'RESULT PENDING'
  | 'VERIFIED'
  | 'UNVERIFIED'
  | 'INSUFFICIENT DATA'
  | 'UNAVAILABLE';

export interface CurrentPredictionState {
  timeframe: TimeframeKey;
  periodId: string | null;
  nextPeriodId: string | null;
  predicted: PrimaryClassification | null;
  status: PredictionLifecycleStatus;
  highWeightedStatus: 'ACTIVE' | 'INSUFFICIENT_DATA' | 'UNAVAILABLE';
  bigWeightedScore: number | null;
  smallWeightedScore: number | null;
  confidence: number | null;
  uncertainty: number | null;
  analysisTimestampMs: number | null;
  cycleStage: 'ACTIVE_PENDING' | 'AWAITING_RESULT' | 'EVALUATED' | 'INSUFFICIENT' | 'UNAVAILABLE';
  statusReason: string;
  verifiedSampleSize: number;
  activePatternCount: number;
  actualOutcome: PrimaryClassification | null;
  actualNumber: number | null;
  predictionOutcome: 'WIN' | 'LOSS' | null;
  lockedAtMs: number | null;
}

export interface EvaluationStatsSummary {
  totalEvaluated: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  pendingCount: number;
  recentEvaluations: Array<{
    periodId: string;
    predicted: PrimaryClassification;
    actual: PrimaryClassification;
    actualNumber: number;
    outcome: 'WIN' | 'LOSS';
    confidence: number | null;
    evaluatedAtMs: number;
  }>;
}

export type NotificationEventType =
  | 'WIN'
  | 'LOSS'
  | 'RESULT_VERIFIED'
  | 'RESULT_PENDING'
  | 'API_DISCONNECTED'
  | 'API_RECOVERED';

export interface NotificationRecord {
  id: number;
  timeframe: TimeframeKey;
  periodId: string;
  eventType: NotificationEventType;
  title: string;
  subtitle: string;
  predicted: PrimaryClassification | null;
  actual: PrimaryClassification | null;
  actualNumber: number | null;
  verificationStatus: string;
  acknowledged: boolean;
  createdAtMs: number;
}

export interface TimeframeAvailability {
  timeframe: TimeframeKey;
  gameCode: GameModeCode;
  available: boolean;
  sourceMode: DataSourceMode;
  storedRecords: number;
  latestIssueNumber: string | null;
  lastSyncMs: number | null;
  officialApiStatus: 'LIVE' | 'BLOCKED_OR_UNAVAILABLE' | 'PENDING';
  officialApiHttpStatus: number | null;
  note: string;
}

export interface SyncDiagnostics {
  timeframe: TimeframeKey;
  apiRequestStatus: string;
  lastSuccessfulApiResponseMs: number | null;
  latestReceivedPeriodId: string | null;
  latestValidatedPeriodId: string | null;
  latestDatabasePeriodId: string | null;
  acceptedRecordsCount: number;
  rejectedRecordsCount: number;
  duplicateRecordsCount: number;
  connectionState: ConnectionState;
  liveChartDataSource: string;
  chartPointCount: number;
}

export interface DashboardStatePayload {
  timeframe: TimeframeKey;
  connectionState: ConnectionState;
  dataSourceMode: DataSourceMode;
  lastError: string | null;
  freshnessReason: string | null;
  lastSuccessfulSyncMs: number | null;
  lastFreshDataMs: number | null;
  lastProcessedPeriodId: string | null;
  lastScheduleSyncMs: number | null;
  lastHistorySyncMs: number | null;
  lastTronSyncMs: number | null;
  serverTimeMs: number;
  consecutiveFailures: number;
  totalStoredRecords: number;
  schedule: AuthoritativeSchedule | null;
  latestResult: HistoryRecordWithAudit | null;
  prediction: CurrentPredictionState;
  evaluationSummary: EvaluationStatsSummary;
  tronHead: LiveTronHeadStatus;
  timeframes: TimeframeAvailability[];
  diagnostics: SyncDiagnostics;
}

export interface HistoryPageResponse {
  timeframe: TimeframeKey;
  records: HistoryRecordWithAudit[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  lastSuccessfulSyncMs: number | null;
}

export interface SequencePoint {
  issueNumber: string;
  shortPeriod: string;
  number: number;
  classification: PrimaryClassification;
  color: string;
  blockNumber: number;
  blockTimestamp: number;
  verificationStatus: RecordVerificationStatus;
}

export interface RollingRatioPoint {
  issueNumber: string;
  shortPeriod: string;
  rolling5BigPct: number;
  rolling10BigPct: number;
  rolling20BigPct: number;
}

export interface StreakRun {
  classification: PrimaryClassification;
  length: number;
  startIssue: string;
  endIssue: string;
}

export interface DigitFrequency {
  digit: number;
  classification: PrimaryClassification;
  count: number;
  percentage: number;
}

export interface ChartAnalytics {
  timeframe: TimeframeKey;
  dataSource: 'CANONICAL_DB_VALIDATED';
  sampleSize: number;
  latestPeriodId: string | null;
  latestResultTimestampMs: number | null;
  bigCount: number;
  smallCount: number;
  bigPercentage: number;
  smallPercentage: number;
  currentStreak: {
    classification: PrimaryClassification | null;
    length: number;
  };
  longestBigStreak: number;
  longestSmallStreak: number;
  alternationCount: number;
  alternationRatePct: number;
  continuityCount: number;
  continuityRatePct: number;
  sequence: SequencePoint[];
  rollingTrend: RollingRatioPoint[];
  streakDistribution: Array<{ length: number; bigRuns: number; smallRuns: number }>;
  digitDistribution: DigitFrequency[];
}

export interface SyncCursorRecord {
  timeframe: TimeframeKey;
  gameCode: GameModeCode;
  lastIssueNumber: string | null;
  lastBlockNumber: number | null;
  lastSyncMs: number | null;
  totalSynced: number;
  missingPeriodsDetected: number;
  missingPeriodsRecovered: number;
  conflictsDetected: number;
  sourceMode: DataSourceMode;
}

export interface RecoveryLogEntry {
  id: number;
  timeframe: TimeframeKey;
  eventType: 'GAP_DETECTED' | 'GAP_RECOVERED' | 'CONFLICT_DETECTED' | 'BACKFILL_COMPLETED' | 'RECOVERY_FAILED';
  details: string;
  periodRange: string | null;
  recordsAffected: number;
  createdAtMs: number;
}

export interface SyncLogEntry {
  id: number;
  endpoint: string;
  timeframe: TimeframeKey | 'TRON';
  status: 'SUCCESS' | 'ERROR';
  httpStatus: number | null;
  recordsSynced: number;
  latencyMs: number;
  errorMessage: string | null;
  createdAtMs: number;
}

export interface RecoveryAndHealthPayload {
  cursors: SyncCursorRecord[];
  recoveryLogs: RecoveryLogEntry[];
  syncLogs: SyncLogEntry[];
  diagnostics: Record<TimeframeKey, SyncDiagnostics>;
  upstreamEndpoints: Array<{
    name: string;
    url: string;
    status: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE';
    lastHttpStatus: number | null;
    lastLatencyMs: number | null;
    lastCheckedMs: number | null;
    lastError: string | null;
  }>;
  databaseSummary: {
    totalResultsAllTimeframes: number;
    totalBlocksStored: number;
    totalTransactionsStored: number;
    totalPredictionsStored: number;
    walModeEnabled: boolean;
  };
}
