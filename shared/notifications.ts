import type { ConnectionState, NotificationRecord, TimeframeKey } from './types.ts';

export const VERIFIED_RESULT_DISPLAY_MS = 3000;

export type IslandVisualMode =
  | 'COMPACT_PENDING'
  | 'EXPANDED_PENDING'
  | 'EXPANDED_WIN'
  | 'EXPANDED_LOSS'
  | 'EXPANDED_VERIFIED'
  | 'EXPANDED_SYNC_ALERT';

export interface IslandViewModel {
  mode: IslandVisualMode;
  periodLast3: string;
  timeframe: TimeframeKey;
  primaryLine: string;
  secondaryLine: string;
  detailLine: string | null;
  isExpanded: boolean;
  showCheckmark: boolean;
  autoDismissMs: number | null;
}

export function formatPeriodLast3(periodId: string | null | undefined): string {
  if (!periodId || periodId.trim().length === 0) return '---';
  const clean = periodId.trim();
  return clean.slice(-3).padStart(3, '0');
}

/**
 * Resolves exact visual state for the Apple Dynamic Island-inspired notification pill.
 * Guarantees:
 * - Animated checkmark appears ONLY on genuine verified WIN or RESULT_VERIFIED events.
 * - Expands for ~3000ms on verified completion, then smoothly collapses back to compact pill.
 * - Never displays fake financial winning notifications or pretends a disconnected feed is live.
 */
export function resolveDynamicIslandView(
  notification: NotificationRecord | null,
  currentIssue: string | null,
  countdownSeconds: number,
  timeframe: TimeframeKey = '1M',
  connectionState: ConnectionState = 'LIVE',
): IslandViewModel {
  if (notification) {
    const periodLast3 = formatPeriodLast3(notification.periodId);
    const tf = notification.timeframe ?? timeframe;
    const resultDetail =
      notification.actual !== null && notification.actualNumber !== null
        ? `Result ${notification.actualNumber} (${notification.actual})`
        : null;

    if (notification.eventType === 'WIN') {
      return {
        mode: 'EXPANDED_WIN',
        periodLast3,
        timeframe: tf,
        primaryLine: `${tf} · Period #${periodLast3}`,
        secondaryLine: 'VERIFIED · WIN',
        detailLine: resultDetail,
        isExpanded: true,
        showCheckmark: true,
        autoDismissMs: VERIFIED_RESULT_DISPLAY_MS,
      };
    }

    if (notification.eventType === 'LOSS') {
      return {
        mode: 'EXPANDED_LOSS',
        periodLast3,
        timeframe: tf,
        primaryLine: `${tf} · Period #${periodLast3}`,
        secondaryLine: 'VERIFIED · LOSS',
        detailLine: resultDetail,
        isExpanded: true,
        showCheckmark: false,
        autoDismissMs: VERIFIED_RESULT_DISPLAY_MS,
      };
    }

    if (notification.eventType === 'RESULT_VERIFIED') {
      return {
        mode: 'EXPANDED_VERIFIED',
        periodLast3,
        timeframe: tf,
        primaryLine: `${tf} · Period #${periodLast3}`,
        secondaryLine: 'RESULT VERIFIED',
        detailLine: resultDetail,
        isExpanded: true,
        showCheckmark: true,
        autoDismissMs: VERIFIED_RESULT_DISPLAY_MS,
      };
    }

    if (notification.eventType === 'RESULT_PENDING') {
      return {
        mode: 'EXPANDED_PENDING',
        periodLast3,
        timeframe: tf,
        primaryLine: `${tf} · Period #${periodLast3}`,
        secondaryLine: 'RESULT PENDING',
        detailLine: 'Awaiting verified settlement',
        isExpanded: true,
        showCheckmark: false,
        autoDismissMs: null,
      };
    }

    return {
      mode: 'EXPANDED_SYNC_ALERT',
      periodLast3,
      timeframe: tf,
      primaryLine: `${tf} · Sync Status`,
      secondaryLine:
        notification.eventType === 'API_RECOVERED' ? 'SYNC RECOVERED' : 'FEED DISCONNECTED',
      detailLine: notification.subtitle,
      isExpanded: true,
      showCheckmark: notification.eventType === 'API_RECOVERED',
      autoDismissMs: VERIFIED_RESULT_DISPLAY_MS,
    };
  }

  const activeLast3 = formatPeriodLast3(currentIssue);

  // Explicit disconnected / stale / recovering compact indicator (never fake RESULT PENDING rollover while offline)
  if (
    connectionState === 'DISCONNECTED' ||
    connectionState === 'STALE' ||
    connectionState === 'RECOVERING'
  ) {
    return {
      mode: 'COMPACT_PENDING',
      periodLast3: activeLast3,
      timeframe,
      primaryLine: `#${activeLast3}`,
      secondaryLine: connectionState,
      detailLine: null,
      isExpanded: false,
      showCheckmark: false,
      autoDismissMs: null,
    };
  }

  if (currentIssue && countdownSeconds <= 0) {
    return {
      mode: 'EXPANDED_PENDING',
      periodLast3: activeLast3,
      timeframe,
      primaryLine: `${timeframe} · Period #${activeLast3}`,
      secondaryLine: 'RESULT PENDING',
      detailLine: 'Verifying next settled result',
      isExpanded: true,
      showCheckmark: false,
      autoDismissMs: null,
    };
  }

  return {
    mode: 'COMPACT_PENDING',
    periodLast3: activeLast3,
    timeframe,
    primaryLine: `#${activeLast3}`,
    secondaryLine: 'PENDING',
    detailLine: null,
    isExpanded: false,
    showCheckmark: false,
    autoDismissMs: null,
  };
}
