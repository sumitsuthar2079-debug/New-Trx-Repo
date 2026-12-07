import {
  classifyDigit,
  deriveWinGoColor,
  extractDigitFromTronBlockHash,
} from '../../shared/wingo.ts';
import {
  fetchTronBlockRange,
  getCachedTronBlock,
  type TronMainnetBlockData,
} from '../tronClient.ts';
import type { SettledResultRecord, TimeframeKey, TronVerificationState } from '../../shared/types.ts';
import { TIMEFRAME_SPECS } from '../../shared/wingo.ts';

export interface CorrelatedBlockMatch {
  block: TronMainnetBlockData;
  correlationDeltaMs: number;
  verificationState: TronVerificationState;
  missingBlocksInWindow: number[];
}

/**
 * Selects the exact TRON Mainnet block whose timestamp is closest to (and <=) targetTimestampMs
 * from a sorted array of real blocks. Does NOT rely on any fixed 20-block assumption.
 */
export function pickBlockByTimestamp(
  blocks: TronMainnetBlockData[],
  targetTimestampMs: number,
  maxAllowedLagMs: number = 15_000,
): { block: TronMainnetBlockData; deltaMs: number } | null {
  if (blocks.length === 0) return null;

  let best: TronMainnetBlockData | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;

  for (const blk of blocks) {
    if (blk.blockTimestamp <= 0) continue;
    if (blk.blockTimestamp <= targetTimestampMs) {
      const delta = targetTimestampMs - blk.blockTimestamp;
      if (delta < bestDelta) {
        bestDelta = delta;
        best = blk;
      }
    }
  }

  // If all returned blocks are slightly after targetTimestampMs (within 3s clock skew), pick earliest
  if (!best) {
    const earliest = blocks[0];
    const skew = Math.abs(earliest.blockTimestamp - targetTimestampMs);
    if (skew <= 4000) {
      return { block: earliest, deltaMs: skew };
    }
    return null;
  }

  if (bestDelta > maxAllowedLagMs) {
    return null;
  }

  return { block: best, deltaMs: bestDelta };
}

/**
 * Dynamically correlates a WinGo period's exact close timestamp to a real TRON Mainnet block
 * using observed block timestamps and adaptive block-number estimation (never fixed 20-block jumps).
 */
export async function correlatePeriodToTronBlock(
  targetTimestampMs: number,
  headBlock: TronMainnetBlockData,
): Promise<CorrelatedBlockMatch | null> {
  if (targetTimestampMs > headBlock.blockTimestamp + 2_000) {
    return null;
  }

  const secondsAgo = Math.max(0, (headBlock.blockTimestamp - targetTimestampMs) / 1000);
  let estimatedBlockNum = Math.max(1, headBlock.blockNumber - Math.round(secondsAgo / 3));

  // Check local cache window first to minimize RPC calls
  const cachedWindow: TronMainnetBlockData[] = [];
  for (let n = estimatedBlockNum - 3; n <= estimatedBlockNum + 3; n++) {
    const c = getCachedTronBlock(n);
    if (c) cachedWindow.push(c);
  }
  if (cachedWindow.length >= 3) {
    const hit = pickBlockByTimestamp(cachedWindow, targetTimestampMs);
    if (hit) {
      return {
        block: hit.block,
        correlationDeltaMs: hit.deltaMs,
        verificationState: 'VERIFIED',
        missingBlocksInWindow: [],
      };
    }
  }

  // Adaptive search: up to 2 RPC hops using actual observed timestamp delta
  let missingBlocksInWindow: number[] = [];
  for (let hop = 0; hop < 2; hop++) {
    const startNum = Math.max(1, estimatedBlockNum - 3);
    const endExclusive = Math.min(headBlock.blockNumber + 1, estimatedBlockNum + 5);
    const { blocks, missingBlockNumbers } = await fetchTronBlockRange(startNum, endExclusive);
    missingBlocksInWindow = missingBlockNumbers;

    if (blocks.length === 0) return null;

    const hit = pickBlockByTimestamp(blocks, targetTimestampMs);
    if (hit) {
      return {
        block: hit.block,
        correlationDeltaMs: hit.deltaMs,
        verificationState: 'VERIFIED',
        missingBlocksInWindow,
      };
    }

    // Refine estimate based on observed block timestamp
    const midBlock = blocks[Math.floor(blocks.length / 2)];
    const diffSec = (targetTimestampMs - midBlock.blockTimestamp) / 1000;
    const adjustBlocks = Math.round(diffSec / 3);
    if (adjustBlocks === 0) break;
    estimatedBlockNum = Math.max(1, midBlock.blockNumber + adjustBlocks);
  }

  return null;
}

/**
 * Builds a verified SettledResultRecord from a real TRON Mainnet block correlated to a WinGo period.
 */
export function buildTronVerifiedResultRecord(
  timeframe: TimeframeKey,
  issueNumber: string,
  block: TronMainnetBlockData,
): SettledResultRecord {
  const digit = extractDigitFromTronBlockHash(block.fullBlockId);
  const spec = TIMEFRAME_SPECS[timeframe];
  return {
    timeframe,
    gameCode: spec.gameCode,
    issueNumber,
    number: digit,
    classification: classifyDigit(digit),
    color: deriveWinGoColor(digit),
    premium: String(digit),
    sumValue: digit,
    blockNumber: block.blockNumber,
    blockId: block.fullBlockId,
    blockTimestamp: block.blockTimestamp,
    verificationStatus: 'TRON_MAINNET_VERIFIED',
    settledAtMs: block.blockTimestamp,
  };
}
