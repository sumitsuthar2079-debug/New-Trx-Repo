import {
  TIMEFRAME_SPECS,
  parseHistoryResponse,
  parseScheduleResponse,
  type ParsedHistoryPayload,
} from '../shared/wingo.ts';
import type {
  AuthoritativeSchedule,
  SettledResultRecord,
  TimeframeKey,
} from '../shared/types.ts';

const REQUEST_TIMEOUT_MS = 6000;
const MAX_RETRIES = 1;

export interface FetchMetrics {
  latencyMs: number;
  httpStatus: number;
  serverDateMs: number | null;
}

export interface OfficialHistoryFetchResult {
  records: SettledResultRecord[];
  serviceTimeMs: number | null;
  receivedCount?: number;
  acceptedCount?: number;
  rejectedCount?: number;
  duplicateCount?: number;
  latestReceivedPeriodId?: string | null;
  metrics: FetchMetrics;
}

export class UpstreamHttpError extends Error {
  public readonly httpStatus: number;
  public readonly latencyMs: number;

  constructor(message: string, httpStatus: number, latencyMs: number) {
    super(message);
    this.name = 'UpstreamHttpError';
    this.httpStatus = httpStatus;
    this.latencyMs = latencyMs;
  }
}

export class UpstreamMalformedError extends Error {
  public readonly httpStatus: number;
  public readonly latencyMs: number;

  constructor(message: string, httpStatus: number, latencyMs: number) {
    super(message);
    this.name = 'UpstreamMalformedError';
    this.httpStatus = httpStatus;
    this.latencyMs = latencyMs;
  }
}

function normalizeSafeHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function resolveTimeframeEndpoints(timeframe: TimeframeKey): {
  scheduleUrl: string;
  historyUrl: string;
  authHeader: string | null;
} {
  const spec = TIMEFRAME_SPECS[timeframe];
  if (timeframe !== '1M') {
    return {
      scheduleUrl: spec.scheduleEndpoint,
      historyUrl: spec.historyEndpoint,
      authHeader: null,
    };
  }
  const scheduleUrl =
    normalizeSafeHttpUrl(process.env.TRX_WINGO_1M_SCHEDULE_URL) ?? spec.scheduleEndpoint;
  const historyUrl =
    normalizeSafeHttpUrl(process.env.TRX_WINGO_1M_HISTORY_URL) ?? spec.historyEndpoint;
  const authHeader = process.env.TRX_WINGO_1M_AUTH_HEADER?.trim() || null;
  return { scheduleUrl, historyUrl, authHeader };
}

async function fetchJsonWithRetry(
  url: string,
  options: {
    timeoutMs?: number;
    maxRetries?: number;
    authHeader?: string | null;
  } = {},
): Promise<{ payload: unknown; metrics: FetchMetrics }> {
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const separator = url.includes('?') ? '&' : '?';
      const targetUrl = `${url}${separator}ts=${Date.now()}`;
      const headers: Record<string, string> = {
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache, no-store',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      };
      if (options.authHeader) {
        headers.Authorization = options.authHeader;
      }

      const response = await fetch(targetUrl, {
        method: 'GET',
        signal: controller.signal,
        headers,
      });
      const latencyMs = Date.now() - startedAt;

      if (!response.ok) {
        const host = new URL(url).hostname;
        const cfServer = response.headers.get('server')?.toLowerCase().includes('cloudflare');
        const cfRay = response.headers.get('cf-ray');
        const detail =
          response.status === 403 && (cfServer || cfRay)
            ? `HTTP 403 Forbidden from ${host} (Cloudflare edge IP/region restriction — authorized upstream access required)`
            : `HTTP ${response.status} ${response.statusText || 'Error'} from ${host}`;
        throw new UpstreamHttpError(detail, response.status, latencyMs);
      }

      const dateHeader = response.headers.get('date');
      const parsedDate = dateHeader ? Date.parse(dateHeader) : Number.NaN;
      const serverDateMs = Number.isFinite(parsedDate) ? parsedDate : null;
      const text = await response.text();
      let payload: unknown;
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        throw new UpstreamMalformedError(
          `Malformed non-JSON response from ${new URL(url).hostname} (${text.slice(0, 48).trim()})`,
          response.status,
          latencyMs,
        );
      }

      return {
        payload,
        metrics: {
          latencyMs,
          httpStatus: response.status,
          serverDateMs,
        },
      };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (
        (err instanceof UpstreamHttpError && (err.httpStatus === 403 || err.httpStatus === 404)) ||
        err instanceof UpstreamMalformedError
      ) {
        break;
      }
      if (attempt < maxRetries) {
        const backoffMs = 350 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new Error('Upstream request failed');
}

export async function fetchAuthoritativeSchedule(timeframe: TimeframeKey): Promise<{
  schedule: AuthoritativeSchedule;
  metrics: FetchMetrics;
}> {
  const { scheduleUrl, authHeader } = resolveTimeframeEndpoints(timeframe);
  const { payload, metrics } = await fetchJsonWithRetry(scheduleUrl, { authHeader });
  try {
    const schedule = parseScheduleResponse(payload, timeframe, Date.now(), 'OFFICIAL_WINGO_AND_TRON');
    return { schedule, metrics };
  } catch (err) {
    throw new UpstreamMalformedError(
      err instanceof Error ? err.message : 'Malformed schedule payload',
      metrics.httpStatus,
      metrics.latencyMs,
    );
  }
}

export async function fetchOfficialHistory(timeframe: TimeframeKey): Promise<OfficialHistoryFetchResult> {
  const { historyUrl, authHeader } = resolveTimeframeEndpoints(timeframe);
  const { payload, metrics } = await fetchJsonWithRetry(historyUrl, { authHeader });
  let parsed: ParsedHistoryPayload;
  try {
    parsed = parseHistoryResponse(payload, timeframe, 'OFFICIAL_SETTLED');
  } catch (err) {
    throw new UpstreamMalformedError(
      err instanceof Error ? err.message : 'Malformed history payload',
      metrics.httpStatus,
      metrics.latencyMs,
    );
  }
  return {
    records: parsed.records,
    serviceTimeMs: parsed.serviceTimeMs,
    receivedCount: parsed.receivedCount,
    acceptedCount: parsed.acceptedCount,
    rejectedCount: parsed.rejectedCount,
    duplicateCount: parsed.duplicateCount,
    latestReceivedPeriodId: parsed.latestReceivedPeriodId,
    metrics,
  };
}
