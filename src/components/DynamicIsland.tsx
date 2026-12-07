import { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { X } from 'lucide-react';
import { resolveDynamicIslandView } from '../../shared/notifications.ts';
import type { ConnectionState, NotificationRecord, TimeframeKey } from '../../shared/types.ts';

interface DynamicIslandProps {
  notification: NotificationRecord | null;
  currentIssue: string | null;
  countdownSeconds: number;
  timeframe: TimeframeKey;
  connectionState: ConnectionState;
  onDismiss: (id: number) => void;
}

function formatTimer(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function DynamicIsland({
  notification,
  currentIssue,
  countdownSeconds,
  timeframe,
  connectionState,
  onDismiss,
}: DynamicIslandProps) {
  const prefersReducedMotion = useReducedMotion();
  const view = resolveDynamicIslandView(
    notification,
    currentIssue,
    countdownSeconds,
    timeframe,
    connectionState,
  );

  useEffect(() => {
    if (!notification || view.autoDismissMs === null) return;
    const timer = setTimeout(() => {
      onDismiss(notification.id);
    }, view.autoDismissMs);
    return () => clearTimeout(timer);
  }, [notification, view.autoDismissMs, onDismiss]);

  const transition = prefersReducedMotion
    ? { duration: 0.01 }
    : { duration: 0.24, ease: [0.16, 1, 0.3, 1] as const };

  const visualTheme = (() => {
    switch (view.mode) {
      case 'EXPANDED_WIN':
        return {
          border: 'rgba(16, 185, 129, 0.55)',
          glow: '0 14px 40px rgba(16, 185, 129, 0.24), 0 18px 42px rgba(0, 0, 0, 0.78)',
          accentText: 'text-[#10B981]',
          ringStroke: '#10B981',
        };
      case 'EXPANDED_VERIFIED':
        return {
          border: 'rgba(56, 189, 248, 0.52)',
          glow: '0 14px 40px rgba(56, 189, 248, 0.22), 0 18px 42px rgba(0, 0, 0, 0.78)',
          accentText: 'text-[#38BDF8]',
          ringStroke: '#38BDF8',
        };
      case 'EXPANDED_LOSS':
        return {
          border: 'rgba(244, 63, 94, 0.52)',
          glow: '0 14px 36px rgba(244, 63, 94, 0.18), 0 18px 42px rgba(0, 0, 0, 0.78)',
          accentText: 'text-[#F43F5E]',
          ringStroke: '#F43F5E',
        };
      case 'EXPANDED_PENDING':
      case 'EXPANDED_SYNC_ALERT':
      default:
        return {
          border: 'rgba(245, 158, 11, 0.45)',
          glow: '0 12px 32px rgba(245, 158, 11, 0.14), 0 18px 42px rgba(0, 0, 0, 0.78)',
          accentText: 'text-[#F59E0B]',
          ringStroke: '#F59E0B',
        };
    }
  })();

  const compactStatusColor =
    connectionState === 'DISCONNECTED'
      ? 'text-[#F43F5E]'
      : connectionState === 'STALE'
        ? 'text-[#F59E0B]'
        : connectionState === 'RECOVERING'
          ? 'text-[#38BDF8]'
          : 'text-[#F59E0B]';

  const compactDotColor =
    connectionState === 'DISCONNECTED'
      ? 'bg-[#F43F5E]'
      : connectionState === 'LIVE'
        ? 'bg-[#10B981]'
        : connectionState === 'RECOVERING' || connectionState === 'CONNECTING'
          ? 'bg-[#38BDF8]'
          : 'bg-[#F59E0B]';

  return (
    <div
      className="pointer-events-none fixed left-0 right-0 top-[calc(env(safe-area-inset-top,0px)+56px)] z-40 flex justify-center px-3 sm:top-[calc(env(safe-area-inset-top,0px)+64px)]"
      aria-live="polite"
      data-testid="dynamic-island-container"
    >
      <AnimatePresence mode="wait" initial={false}>
        {view.isExpanded ? (
          <motion.div
            key={`expanded-${view.mode}-${notification?.id ?? view.periodLast3}`}
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: -4 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92, y: -4 }}
            transition={transition}
            style={{ borderColor: visualTheme.border, boxShadow: visualTheme.glow }}
            className="pointer-events-auto flex w-full max-w-[356px] items-center justify-between gap-3 rounded-[26px] border bg-[#06080D]/95 px-3.5 py-2 text-[#EDF1F7] backdrop-blur-md sm:rounded-[28px] sm:px-4 sm:py-2.5"
            role="status"
            data-testid="island-expanded"
            data-mode={view.mode}
          >
            <div className="flex min-w-0 items-center gap-3 sm:gap-3.5">
              {/* Circular Animated Face ID / Dynamic Island Verification Icon */}
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 bg-[#0B0E14] sm:h-11 sm:w-11"
                style={{ borderColor: visualTheme.ringStroke }}
              >
                {view.showCheckmark ? (
                  <svg
                    viewBox="0 0 28 28"
                    className="h-6 w-6"
                    fill="none"
                    aria-hidden="true"
                    data-testid="island-checkmark"
                  >
                    <motion.path
                      d="M6.5 14.5L11.5 19.5L21.5 8.5"
                      stroke={visualTheme.ringStroke}
                      strokeWidth="3.1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      initial={{ pathLength: prefersReducedMotion ? 1 : 0 }}
                      animate={{ pathLength: 1 }}
                      transition={{ duration: prefersReducedMotion ? 0.01 : 0.4, ease: 'easeOut' }}
                    />
                  </svg>
                ) : view.mode === 'EXPANDED_LOSS' ? (
                  <svg
                    viewBox="0 0 28 28"
                    className="h-5 w-5"
                    fill="none"
                    aria-hidden="true"
                    data-testid="island-loss-icon"
                  >
                    <motion.path
                      d="M8.5 8.5L19.5 19.5M19.5 8.5L8.5 19.5"
                      stroke="#F43F5E"
                      strokeWidth="3"
                      strokeLinecap="round"
                      initial={{ pathLength: prefersReducedMotion ? 1 : 0 }}
                      animate={{ pathLength: 1 }}
                      transition={{ duration: prefersReducedMotion ? 0.01 : 0.32, ease: 'easeOut' }}
                    />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 28 28"
                    className={`h-5 w-5 ${prefersReducedMotion ? '' : 'animate-spin'}`}
                    fill="none"
                    aria-hidden="true"
                    data-testid="island-pending-icon"
                  >
                    <circle
                      cx="14"
                      cy="14"
                      r="8.5"
                      stroke="rgba(245, 158, 11, 0.22)"
                      strokeWidth="2.6"
                    />
                    <path
                      d="M14 5.5A8.5 8.5 0 0 1 22.5 14"
                      stroke="#F59E0B"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                    />
                  </svg>
                )}
              </div>

              <div className="min-w-0">
                <p
                  data-testid="island-period-line"
                  className="truncate font-mono text-xs font-semibold text-[#EDF1F7] trx-tabular"
                >
                  {view.primaryLine}
                </p>
                <p
                  data-testid="island-status-line"
                  className={`mt-0.5 truncate text-xs font-bold tracking-wide ${visualTheme.accentText}`}
                >
                  {view.secondaryLine}
                </p>
                {view.detailLine && (
                  <p className="mt-0.5 truncate font-mono text-[11px] text-slate-400 trx-tabular">
                    {view.detailLine}
                  </p>
                )}
              </div>
            </div>

            {notification && (
              <button
                type="button"
                onClick={() => onDismiss(notification.id)}
                aria-label="Dismiss result notification"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </motion.div>
        ) : (
          <motion.div
            key="compact-island"
            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0.85, scale: 0.96 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
            transition={transition}
            data-testid="island-compact"
            data-mode={view.mode}
            className="pointer-events-auto inline-flex h-8.5 max-w-[calc(100vw-24px)] items-center gap-2 rounded-full border border-slate-400/20 bg-[#06080D]/95 px-3.5 font-mono text-xs text-[#EDF1F7] shadow-[0_8px_24px_rgba(0,0,0,0.72)] backdrop-blur-md trx-tabular sm:gap-2.5 sm:px-4"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${compactDotColor}`}
              aria-hidden="true"
            />
            <span className="shrink-0 font-semibold text-slate-200">{timeframe}</span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span data-testid="island-compact-period" className="truncate text-slate-300">
              Period {view.primaryLine}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span
              data-testid="island-compact-status"
              className={`shrink-0 font-medium ${compactStatusColor}`}
            >
              {view.secondaryLine}
            </span>
            {connectionState === 'LIVE' && (
              <>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span
                  className={
                    countdownSeconds <= 5
                      ? 'shrink-0 font-semibold text-[#F43F5E]'
                      : 'shrink-0 font-semibold text-[#38BDF8]'
                  }
                >
                  {formatTimer(countdownSeconds)}
                </span>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
