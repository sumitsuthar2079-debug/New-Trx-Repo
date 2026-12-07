import {
  TIMEFRAME_SPECS,
  parseHistoryResponse,
  parseScheduleResponse,
} from '../../shared/wingo.ts';
import type { DashboardStatePayload } from '../../shared/types.ts';

export type Browser1MProbeResult =
  | {
      ok: true;
      scheduleRaw: unknown;
      historyRaw: unknown;
      completedCount: number;
      currentIssueNumber: string;
    }
  | {
      ok: false;
      reason: 'CORS_OR_NETWORK' | 'HTTP_ERROR' | 'NON_JSON' | 'VALIDATION_ERROR';
      httpStatus: number | null;
      message: string;
    };

async function fetchPublicJsonStrict(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; payload: unknown } | { ok: false; reason: 'CORS_OR_NETWORK' | 'HTTP_ERROR' | 'NON_JSON'; httpStatus: number | null; message: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const separator = url.includes('?') ? '&' : '?';
    const response = await fetchFn(`${url}${separator}ts=${Date.now()}`, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      return {
        ok: false,
        reason: 'HTTP_ERROR',
        httpStatus: response.status,
        message: `HTTP ${response.status} from ${new URL(url).hostname}`,
      };
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const text = await response.text();
    if (contentType.includes('text/html') || text.trimStart().startsWith('<')) {
      return {
        ok: false,
        reason: 'NON_JSON',
        httpStatus: response.status,
        message: `Expected JSON but received HTML (${contentType || 'unknown'})`,
      };
    }
    try {
      const payload = JSON.parse(text) as unknown;
      return { ok: true, payload };
    } catch {
      return {
        ok: false,
        reason: 'NON_JSON',
        httpStatus: response.status,
        message: 'Response body is not valid JSON',
      };
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'CORS_OR_NETWORK',
      httpStatus: null,
      message: err instanceof Error ? err.message : 'Browser fetch blocked by CORS or network',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Standards-compliant read-only browser fetch for the two public 1M TRX WinGo endpoints.
 * Strictly validates HTTP 200, JSON content-type/body, authoritative 1M schedule fields,
 * and completed-only history records (< current period) before allowing backend forwarding.
 */
export async function fetchAndValidateBrowser1MPayload(
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = 4500,
): Promise<Browser1MProbeResult> {
  const spec = TIMEFRAME_SPECS['1M'];
  const [schedResult, histResult] = await Promise.all([
    fetchPublicJsonStrict(spec.scheduleEndpoint, fetchFn, timeoutMs),
    fetchPublicJsonStrict(spec.historyEndpoint, fetchFn, timeoutMs),
  ]);

  if (!schedResult.ok) return schedResult;
  if (!histResult.ok) return histResult;

  try {
    const schedule = parseScheduleResponse(
      schedResult.payload,
      '1M',
      Date.now(),
      'OFFICIAL_WINGO_AND_TRON',
    );
    const history = parseHistoryResponse(histResult.payload, '1M', 'OFFICIAL_SETTLED');
    const completed = history.records.filter(
      (r) => r.issueNumber < schedule.current.issueNumber,
    );
    if (completed.length === 0) {
      return {
        ok: false,
        reason: 'VALIDATION_ERROR',
        httpStatus: 200,
        message: 'No validated completed 1M results prior to current period',
      };
    }
    return {
      ok: true,
      scheduleRaw: schedResult.payload,
      historyRaw: histResult.payload,
      completedCount: completed.length,
      currentIssueNumber: schedule.current.issueNumber,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'VALIDATION_ERROR',
      httpStatus: 200,
      message: err instanceof Error ? err.message : '1M payload validation failed',
    };
  }
}

/**
 * Forwards strictly client-validated 1M official JSON to POST /api/ingest/official
 * where the backend performs independent schema validation, deduplication, and persistence.
 */
export async function forwardValidated1MToBackend(
  scheduleRaw: unknown,
  historyRaw: unknown,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; state: DashboardStatePayload } | { ok: false; status: number }> {
  const res = await fetchFn('/api/ingest/official', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      timeframe: '1M',
      schedule: scheduleRaw,
      history: historyRaw,
    }),
    cache: 'no-store',
  });
  if (!res.ok) {
    return { ok: false, status: res.status };
  }
  const state = (await res.json()) as DashboardStatePayload;
  return { ok: true, state };
}
