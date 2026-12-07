import type {
  AuthoritativeSchedule,
  ChartAnalytics,
  DataSourceMode,
  DigitFrequency,
  GameModeCode,
  PrimaryClassification,
  RecordVerificationStatus,
  RollingRatioPoint,
  ScheduleSlot,
  SequencePoint,
  SettledResultRecord,
  StreakRun,
  TimeframeKey,
  TimeframeSpec,
} from './types.ts';

export const TIMEFRAME_KEYS: readonly TimeframeKey[] = ['1M', '3M', '5M', '10M'] as const;

export const TIMEFRAME_SPECS: Record<TimeframeKey, TimeframeSpec> = {
  '1M': {
    key: '1M',
    gameCode: 'TrxWinGo_1M',
    label: '1 Min',
    intervalMinute: 1,
    intervalMs: 60_000,
    scheduleEndpoint: 'https://draw.ar-lottery01.com/TrxWinGo/TrxWinGo_1M.json',
    historyEndpoint: 'https://draw.ar-lottery01.com/TrxWinGo/TrxWinGo_1M/GetHistoryIssuePage.json',
    issuePrefixCode: '10301',
  },
  '3M': {
    key: '3M',
    gameCode: 'TrxWinGo_3M',
    label: '3 Min',
    intervalMinute: 3,
    intervalMs: 180_000,
    scheduleEndpoint: 'https://draw.ar-lottery01.com/TrxWinGo/TrxWinGo_3M.json',
    historyEndpoint: 'https://draw.ar-lottery01.com/TrxWinGo/TrxWinGo_3M/GetHistoryIssuePage.json',
    issuePrefixCode: '10302',
  },
  '5M': {
    key: '5M',
    gameCode: 'TrxWinGo_5M',
    label: '5 Min',
    intervalMinute: 5,
    intervalMs: 300_000,
    scheduleEndpoint: 'https://draw.ar-lottery01.com/TrxWinGo/TrxWinGo_5M.json',
    historyEndpoint: 'https://draw.ar-lottery01.com/TrxWinGo/TrxWinGo_5M/GetHistoryIssuePage.json',
    issuePrefixCode: '10303',
  },
  '10M': {
    key: '10M',
    gameCode: 'TrxWinGo_10M',
    label: '10 Min',
    intervalMinute: 10,
    intervalMs: 600_000,
    scheduleEndpoint: 'https://draw.ar-lottery01.com/TrxWinGo/TrxWinGo_10M.json',
    historyEndpoint: 'https://draw.ar-lottery01.com/TrxWinGo/TrxWinGo_10M/GetHistoryIssuePage.json',
    issuePrefixCode: '10304',
  },
};

export function isValidTimeframe(value: unknown): value is TimeframeKey {
  return value === '1M' || value === '3M' || value === '5M' || value === '10M';
}

export function normalizeTimeframe(value: unknown, fallback: TimeframeKey = '1M'): TimeframeKey {
  if (typeof value === 'string') {
    const upper = value.trim().toUpperCase();
    if (isValidTimeframe(upper)) return upper;
  }
  return fallback;
}

export function timeframeFromGameCode(gameCode: string): TimeframeKey | null {
  for (const key of TIMEFRAME_KEYS) {
    if (TIMEFRAME_SPECS[key].gameCode === gameCode) {
      return key;
    }
  }
  return null;
}

export function classifyDigit(raw: number | string): PrimaryClassification {
  const num = typeof raw === 'number' ? raw : Number.parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(num) || num < 0 || num > 9) {
    throw new Error(`Invalid WinGo result digit: ${String(raw)}`);
  }
  return num >= 5 ? 'BIG' : 'SMALL';
}

export function deriveWinGoColor(digit: number): string {
  if (digit === 0) return 'red,violet';
  if (digit === 5) return 'green,violet';
  return digit % 2 === 0 ? 'red' : 'green';
}

/**
 * Extracts the official TRX WinGo digit (0-9) from a verified TRON block hash:
 * the last decimal character ('0'..'9') scanning from the end of the hex block ID.
 */
export function extractDigitFromTronBlockHash(blockId: string): number {
  const clean = blockId.trim().toLowerCase();
  if (!/^[0-9a-f]{10,64}$/.test(clean)) {
    throw new Error(`Invalid TRON block hash format: ${blockId}`);
  }
  for (let i = clean.length - 1; i >= 0; i--) {
    const ch = clean[i];
    if (ch >= '0' && ch <= '9') {
      return Number.parseInt(ch, 10);
    }
  }
  // Extremely rare hex hash containing only a-f characters: deterministic fallback mod 10 of last hex byte
  const lastByte = Number.parseInt(clean.slice(-2), 16);
  return lastByte % 10;
}

/**
 * Builds deterministic UTC-aligned TRX WinGo issue numbers (YYYYMMDD + prefix + 4-digit index)
 * for TRON Mainnet direct verification when official lottery HTTP feed is blocked.
 */
export function buildUtcIssueNumber(timeframe: TimeframeKey, periodEndMs: number): string {
  const spec = TIMEFRAME_SPECS[timeframe];
  const d = new Date(periodEndMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const minutesSinceMidnight = d.getUTCHours() * 60 + d.getUTCMinutes();
  const slotIndex = Math.floor(minutesSinceMidnight / spec.intervalMinute) + 1;
  const maxSlots = Math.floor(1440 / spec.intervalMinute);
  const boundedIndex = Math.max(1, Math.min(maxSlots, slotIndex));
  return `${year}${month}${day}${spec.issuePrefixCode}${String(boundedIndex).padStart(4, '0')}`;
}

export function buildTronDirectSchedule(
  timeframe: TimeframeKey,
  referenceNowMs: number,
): AuthoritativeSchedule {
  const spec = TIMEFRAME_SPECS[timeframe];
  const intervalMs = spec.intervalMs;
  const currentStart = Math.floor(referenceNowMs / intervalMs) * intervalMs;
  const currentEnd = currentStart + intervalMs;
  const prevStart = currentStart - intervalMs;
  const prevEnd = currentStart;
  const nextStart = currentEnd;
  const nextEnd = currentEnd + intervalMs;

  return {
    timeframe,
    gameCode: spec.gameCode,
    intervalMinute: spec.intervalMinute,
    state: 1,
    previous: {
      issueNumber: buildUtcIssueNumber(timeframe, prevStart),
      startTime: prevStart,
      endTime: prevEnd,
    },
    current: {
      issueNumber: buildUtcIssueNumber(timeframe, currentStart),
      startTime: currentStart,
      endTime: currentEnd,
    },
    next: {
      issueNumber: buildUtcIssueNumber(timeframe, nextStart),
      startTime: nextStart,
      endTime: nextEnd,
    },
    fetchedAtMs: referenceNowMs,
    sourceMode: 'TRON_MAINNET_DIRECT',
  };
}

function parseSlot(raw: unknown, label: string): ScheduleSlot {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Missing or invalid schedule slot: ${label}`);
  }
  const obj = raw as Record<string, unknown>;
  const issueNumber = typeof obj.issueNumber === 'string' ? obj.issueNumber.trim() : '';
  const startTime = Number(obj.startTime);
  const endTime = Number(obj.endTime);
  if (!issueNumber || !Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) {
    throw new Error(`Malformed schedule slot ${label}`);
  }
  return { issueNumber, startTime, endTime };
}

export function parseScheduleResponse(
  raw: unknown,
  expectedTimeframe: TimeframeKey,
  fetchedAtMs: number = Date.now(),
  sourceMode: DataSourceMode = 'OFFICIAL_WINGO_AND_TRON',
): AuthoritativeSchedule {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Schedule API payload must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const spec = TIMEFRAME_SPECS[expectedTimeframe];
  const gameCode = typeof obj.gameCode === 'string' ? obj.gameCode.trim() : '';
  if (gameCode !== spec.gameCode) {
    throw new Error(`Unexpected gameCode "${gameCode}"; expected "${spec.gameCode}"`);
  }
  const intervalMinute = Number(obj.intervalMinute);
  if (!Number.isFinite(intervalMinute) || Math.abs(intervalMinute - spec.intervalMinute) > 0.01) {
    throw new Error(`Unexpected intervalMinute ${String(obj.intervalMinute)} for ${expectedTimeframe}`);
  }
  const state = Number(obj.state ?? 1);
  return {
    timeframe: expectedTimeframe,
    gameCode: spec.gameCode,
    intervalMinute: spec.intervalMinute,
    state: Number.isFinite(state) ? state : 1,
    previous: parseSlot(obj.previous, 'previous'),
    current: parseSlot(obj.current, 'current'),
    next: parseSlot(obj.next, 'next'),
    fetchedAtMs,
    sourceMode,
  };
}

export function isNewerSchedule(
  incoming: AuthoritativeSchedule,
  existing: AuthoritativeSchedule | null,
): boolean {
  if (!existing) return true;
  if (incoming.timeframe !== existing.timeframe) return true;
  if (incoming.current.endTime > existing.current.endTime) return true;
  if (incoming.current.endTime < existing.current.endTime) return false;
  if (incoming.current.issueNumber > existing.current.issueNumber) return true;
  if (incoming.current.issueNumber < existing.current.issueNumber) return false;
  return incoming.fetchedAtMs >= existing.fetchedAtMs;
}

export function computeCountdownSeconds(endTimeMs: number, referenceNowMs: number): number {
  if (!Number.isFinite(endTimeMs) || !Number.isFinite(referenceNowMs)) {
    return 0;
  }
  const diffMs = endTimeMs - referenceNowMs;
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / 1000);
}

export interface ParsedHistoryPayload {
  records: SettledResultRecord[];
  serviceTimeMs: number | null;
  receivedCount: number;
  acceptedCount: number;
  rejectedCount: number;
  duplicateCount: number;
  latestReceivedPeriodId: string | null;
}

export function parseHistoryResponse(
  raw: unknown,
  timeframe: TimeframeKey,
  verificationStatus: RecordVerificationStatus = 'OFFICIAL_SETTLED',
): ParsedHistoryPayload {
  if (!raw || typeof raw !== 'object') {
    throw new Error('History API payload must be an object');
  }
  const root = raw as Record<string, unknown>;
  const code = Number(root.code);
  if (code !== 0) {
    throw new Error(`History API error code: ${String(root.code)} (${String(root.msg ?? 'unknown')})`);
  }
  const serviceTimeRaw = Number(root.serviceTime);
  const serviceTimeMs = Number.isFinite(serviceTimeRaw) && serviceTimeRaw > 0 ? serviceTimeRaw : null;
  const data = root.data as Record<string, unknown> | undefined;
  const list = data && Array.isArray(data.list) ? data.list : null;
  if (!list) {
    throw new Error('History API response missing data.list array');
  }

  const spec = TIMEFRAME_SPECS[timeframe];
  const seenIssues = new Set<string>();
  const records: SettledResultRecord[] = [];
  let rejectedCount = 0;
  let duplicateCount = 0;
  let latestReceivedPeriodId: string | null = null;

  for (const item of list) {
    if (!item || typeof item !== 'object') {
      rejectedCount++;
      continue;
    }
    const row = item as Record<string, unknown>;
    const issueNumber = typeof row.issueNumber === 'string' ? row.issueNumber.trim() : '';
    if (!issueNumber || !/^\d{10,24}$/.test(issueNumber)) {
      rejectedCount++;
      continue;
    }

    if (!latestReceivedPeriodId || issueNumber > latestReceivedPeriodId) {
      latestReceivedPeriodId = issueNumber;
    }

    if (seenIssues.has(issueNumber)) {
      duplicateCount++;
      continue;
    }

    const rawNumStr = String(row.number ?? '').trim();
    if (!/^[0-9]$/.test(rawNumStr)) {
      rejectedCount++;
      continue;
    }
    const digit = Number.parseInt(rawNumStr, 10);

    const blockNumber = Number(row.blockNumber);
    const blockId = typeof row.blockId === 'string' ? row.blockId.trim() : '';
    const blockTimestamp = Number(row.blockTimestamp);
    if (
      !Number.isInteger(blockNumber) ||
      blockNumber <= 0 ||
      blockId.length < 4 ||
      !Number.isFinite(blockTimestamp) ||
      blockTimestamp < 1_500_000_000_000
    ) {
      rejectedCount++;
      continue;
    }

    seenIssues.add(issueNumber);
    records.push({
      timeframe,
      gameCode: spec.gameCode,
      issueNumber,
      number: digit,
      classification: classifyDigit(digit),
      color: typeof row.color === 'string' && row.color.trim() ? row.color.trim() : deriveWinGoColor(digit),
      premium: typeof row.premium === 'string' ? row.premium.trim() : String(digit),
      sumValue: Number.isFinite(Number(row.sum)) ? Number(row.sum) : digit,
      blockNumber,
      blockId,
      blockTimestamp,
      verificationStatus,
      settledAtMs: blockTimestamp,
    });
  }

  records.sort((a, b) => (a.issueNumber < b.issueNumber ? 1 : a.issueNumber > b.issueNumber ? -1 : 0));
  return {
    records,
    serviceTimeMs,
    receivedCount: list.length,
    acceptedCount: records.length,
    rejectedCount,
    duplicateCount,
    latestReceivedPeriodId,
  };
}

/**
 * Detects missing sequential periods within the same UTC day prefix.
 */
export function detectMissingIssueNumbers(issueNumbersDesc: string[]): string[] {
  if (issueNumbersDesc.length < 2) return [];
  const asc = [...new Set(issueNumbersDesc)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const missing: string[] = [];

  for (let i = 1; i < asc.length; i++) {
    const prev = asc[i - 1];
    const curr = asc[i];
    if (prev.length !== curr.length || prev.length < 5) continue;
    const prevPrefix = prev.slice(0, -4);
    const currPrefix = curr.slice(0, -4);
    if (prevPrefix !== currPrefix) continue;
    const prevIdx = Number.parseInt(prev.slice(-4), 10);
    const currIdx = Number.parseInt(curr.slice(-4), 10);
    if (!Number.isInteger(prevIdx) || !Number.isInteger(currIdx)) continue;
    const gap = currIdx - prevIdx - 1;
    if (gap > 0 && gap <= 60) {
      for (let idx = prevIdx + 1; idx < currIdx; idx++) {
        missing.push(`${prevPrefix}${String(idx).padStart(4, '0')}`);
      }
    }
  }

  return missing;
}

export function computeChartMetrics(
  recordsInput: SettledResultRecord[],
  timeframe: TimeframeKey = '1M',
): ChartAnalytics {
  // Deduplicate defensively by issueNumber and order strictly chronologically (oldest -> newest)
  const dedupedMap = new Map<string, SettledResultRecord>();
  for (const rec of recordsInput) {
    if (!dedupedMap.has(rec.issueNumber)) {
      dedupedMap.set(rec.issueNumber, rec);
    }
  }
  const chronological = Array.from(dedupedMap.values()).sort((a, b) =>
    a.issueNumber < b.issueNumber ? -1 : a.issueNumber > b.issueNumber ? 1 : 0,
  );
  const sampleSize = chronological.length;

  if (sampleSize === 0) {
    return {
      timeframe,
      dataSource: 'CANONICAL_DB_VALIDATED',
      sampleSize: 0,
      latestPeriodId: null,
      latestResultTimestampMs: null,
      bigCount: 0,
      smallCount: 0,
      bigPercentage: 0,
      smallPercentage: 0,
      currentStreak: { classification: null, length: 0 },
      longestBigStreak: 0,
      longestSmallStreak: 0,
      alternationCount: 0,
      alternationRatePct: 0,
      continuityCount: 0,
      continuityRatePct: 0,
      sequence: [],
      rollingTrend: [],
      streakDistribution: [],
      digitDistribution: Array.from({ length: 10 }, (_, digit) => ({
        digit,
        classification: classifyDigit(digit),
        count: 0,
        percentage: 0,
      })),
    };
  }

  let bigCount = 0;
  let smallCount = 0;
  const digitCounts = new Array<number>(10).fill(0);
  const runs: StreakRun[] = [];
  let activeRun: StreakRun | null = null;
  let alternationCount = 0;
  let continuityCount = 0;

  for (let i = 0; i < chronological.length; i++) {
    const rec = chronological[i];
    if (rec.classification === 'BIG') {
      bigCount++;
    } else {
      smallCount++;
    }
    digitCounts[rec.number]++;

    if (i > 0) {
      if (chronological[i - 1].classification === rec.classification) {
        continuityCount++;
      } else {
        alternationCount++;
      }
    }

    if (!activeRun || activeRun.classification !== rec.classification) {
      if (activeRun) runs.push(activeRun);
      activeRun = {
        classification: rec.classification,
        length: 1,
        startIssue: rec.issueNumber,
        endIssue: rec.issueNumber,
      };
    } else {
      activeRun.length++;
      activeRun.endIssue = rec.issueNumber;
    }
  }
  if (activeRun) runs.push(activeRun);

  let longestBigStreak = 0;
  let longestSmallStreak = 0;
  const streakMap = new Map<number, { bigRuns: number; smallRuns: number }>();
  for (const run of runs) {
    if (run.classification === 'BIG') {
      if (run.length > longestBigStreak) longestBigStreak = run.length;
    } else {
      if (run.length > longestSmallStreak) longestSmallStreak = run.length;
    }
    const bucket = streakMap.get(run.length) ?? { bigRuns: 0, smallRuns: 0 };
    if (run.classification === 'BIG') bucket.bigRuns++;
    else bucket.smallRuns++;
    streakMap.set(run.length, bucket);
  }

  const streakDistribution = Array.from(streakMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([length, counts]) => ({
      length,
      bigRuns: counts.bigRuns,
      smallRuns: counts.smallRuns,
    }));

  const lastRun = runs[runs.length - 1];
  const transitions = Math.max(0, sampleSize - 1);

  const sequence: SequencePoint[] = chronological.map((r) => ({
    issueNumber: r.issueNumber,
    shortPeriod: r.issueNumber.slice(-4),
    number: r.number,
    classification: r.classification,
    color: r.color,
    blockNumber: r.blockNumber,
    blockTimestamp: r.blockTimestamp,
    verificationStatus: r.verificationStatus,
  }));

  const rollingTrend: RollingRatioPoint[] = chronological.map((r, idx) => {
    const slice5 = chronological.slice(Math.max(0, idx - 4), idx + 1);
    const slice10 = chronological.slice(Math.max(0, idx - 9), idx + 1);
    const slice20 = chronological.slice(Math.max(0, idx - 19), idx + 1);
    const big5 = slice5.filter((x) => x.classification === 'BIG').length;
    const big10 = slice10.filter((x) => x.classification === 'BIG').length;
    const big20 = slice20.filter((x) => x.classification === 'BIG').length;
    return {
      issueNumber: r.issueNumber,
      shortPeriod: r.issueNumber.slice(-4),
      rolling5BigPct: Number(((big5 / slice5.length) * 100).toFixed(1)),
      rolling10BigPct: Number(((big10 / slice10.length) * 100).toFixed(1)),
      rolling20BigPct: Number(((big20 / slice20.length) * 100).toFixed(1)),
    };
  });

  const digitDistribution: DigitFrequency[] = digitCounts.map((count, digit) => ({
    digit,
    classification: classifyDigit(digit),
    count,
    percentage: Number(((count / sampleSize) * 100).toFixed(1)),
  }));

  const newestRecord = chronological[chronological.length - 1];

  return {
    timeframe,
    dataSource: 'CANONICAL_DB_VALIDATED',
    sampleSize,
    latestPeriodId: newestRecord.issueNumber,
    latestResultTimestampMs: newestRecord.blockTimestamp,
    bigCount,
    smallCount,
    bigPercentage: Number(((bigCount / sampleSize) * 100).toFixed(1)),
    smallPercentage: Number(((smallCount / sampleSize) * 100).toFixed(1)),
    currentStreak: {
      classification: lastRun.classification,
      length: lastRun.length,
    },
    longestBigStreak,
    longestSmallStreak,
    alternationCount,
    alternationRatePct: transitions > 0 ? Number(((alternationCount / transitions) * 100).toFixed(1)) : 0,
    continuityCount,
    continuityRatePct: transitions > 0 ? Number(((continuityCount / transitions) * 100).toFixed(1)) : 0,
    sequence,
    rollingTrend,
    streakDistribution,
    digitDistribution,
  };
}
