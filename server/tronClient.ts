import type { TronVerificationState } from '../shared/types.ts';

export const TRONGRID_GET_NOW_BLOCK_URL = 'https://api.trongrid.io/wallet/getnowblock';
export const TRONGRID_GET_BLOCK_BY_NUM_URL = 'https://api.trongrid.io/wallet/getblockbynum';
export const TRONGRID_GET_BLOCK_LIMIT_NEXT_URL = 'https://api.trongrid.io/wallet/getblockbylimitnext';

const TRON_TIMEOUT_MS = 7500;
const TRON_MAX_RETRIES = 2;
const MAX_BLOCK_CACHE_SIZE = 1500;

export interface TronMainnetBlockData {
  blockNumber: number;
  fullBlockId: string;
  blockTimestamp: number;
  txCount: number;
  txIds: string[];
  latencyMs: number;
}

const blockCache = new Map<number, TronMainnetBlockData>();

function cacheBlock(block: TronMainnetBlockData): void {
  if (blockCache.size >= MAX_BLOCK_CACHE_SIZE) {
    const oldestKey = blockCache.keys().next().value;
    if (oldestKey !== undefined) blockCache.delete(oldestKey);
  }
  blockCache.set(block.blockNumber, block);
}

export function getCachedTronBlock(blockNumber: number): TronMainnetBlockData | null {
  return blockCache.get(blockNumber) ?? null;
}

export function clearTronBlockCache(): void {
  blockCache.clear();
}

function buildTronHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const apiKey = process.env.TRONGRID_API_KEY?.trim();
  if (apiKey) {
    headers['TRON-PRO-API-KEY'] = apiKey;
  }
  return headers;
}

export function parseRawTronBlock(
  payload: unknown,
  latencyMs: number = 0,
): TronMainnetBlockData | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const fullBlockId = typeof obj.blockID === 'string' ? obj.blockID.trim() : '';
  const header = obj.block_header as
    | { raw_data?: { number?: unknown; timestamp?: unknown } }
    | undefined;
  const rawNum = Number(header?.raw_data?.number);
  const rawTs = Number(header?.raw_data?.timestamp);

  if (!fullBlockId || fullBlockId.length < 32 || !Number.isInteger(rawNum) || rawNum <= 0) {
    return null;
  }

  const txs = Array.isArray(obj.transactions) ? obj.transactions : [];
  const txIds: string[] = [];
  for (const tx of txs) {
    if (tx && typeof tx === 'object') {
      const txID = (tx as Record<string, unknown>).txID;
      if (typeof txID === 'string' && /^[0-9a-fA-F]{64}$/.test(txID.trim())) {
        txIds.push(txID.trim().toLowerCase());
      }
    }
    if (txIds.length >= 25) break;
  }

  return {
    blockNumber: rawNum,
    fullBlockId: fullBlockId.toLowerCase(),
    blockTimestamp: Number.isFinite(rawTs) && rawTs > 0 ? rawTs : 0,
    txCount: txs.length,
    txIds,
    latencyMs,
  };
}

async function postTronRpc(
  url: string,
  bodyObj: Record<string, unknown>,
  timeoutMs: number = TRON_TIMEOUT_MS,
): Promise<{ payload: unknown; latencyMs: number; httpStatus: number }> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= TRON_MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: buildTronHeaders(),
        body: JSON.stringify(bodyObj),
      });
      const latencyMs = Date.now() - startedAt;

      if (res.status === 429) {
        throw new Error('TRON Mainnet rate limit (HTTP 429)');
      }
      if (!res.ok) {
        throw new Error(`TRON Mainnet HTTP ${res.status} ${res.statusText}`);
      }
      const payload = (await res.json()) as unknown;
      return { payload, latencyMs, httpStatus: res.status };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < TRON_MAX_RETRIES) {
        const delayMs = 450 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new Error('TRON Mainnet RPC request failed');
}

export async function fetchLatestTronBlock(): Promise<TronMainnetBlockData> {
  const { payload, latencyMs } = await postTronRpc(TRONGRID_GET_NOW_BLOCK_URL, {});
  const parsed = parseRawTronBlock(payload, latencyMs);
  if (!parsed) {
    throw new Error('TRON Mainnet getnowblock returned malformed block payload');
  }
  cacheBlock(parsed);
  return parsed;
}

export async function fetchTronBlockByNumber(blockNumber: number): Promise<TronMainnetBlockData> {
  if (!Number.isInteger(blockNumber) || blockNumber <= 0) {
    throw new Error(`Invalid TRON block number: ${blockNumber}`);
  }
  const cached = getCachedTronBlock(blockNumber);
  if (cached) return cached;

  const { payload, latencyMs } = await postTronRpc(TRONGRID_GET_BLOCK_BY_NUM_URL, {
    num: blockNumber,
  });
  const parsed = parseRawTronBlock(payload, latencyMs);
  if (!parsed || parsed.blockNumber !== blockNumber) {
    throw new Error(`TRON Mainnet returned incomplete or mismatched block for #${blockNumber}`);
  }
  cacheBlock(parsed);
  return parsed;
}

/**
 * Fetches a contiguous range of TRON Mainnet blocks [startNum, endNum) in a single RPC call
 * and caches every returned block. Also returns count of missing blocks in the range.
 */
export async function fetchTronBlockRange(
  startNum: number,
  endNumExclusive: number,
): Promise<{ blocks: TronMainnetBlockData[]; missingBlockNumbers: number[]; latencyMs: number }> {
  const safeStart = Math.max(1, Math.floor(startNum));
  const safeEnd = Math.max(safeStart + 1, Math.min(safeStart + 100, Math.floor(endNumExclusive)));

  const { payload, latencyMs } = await postTronRpc(TRONGRID_GET_BLOCK_LIMIT_NEXT_URL, {
    startNum: safeStart,
    endNum: safeEnd,
  });

  const obj = payload as { block?: unknown[] } | null;
  const rawList = Array.isArray(obj?.block) ? obj.block : [];
  const blocks: TronMainnetBlockData[] = [];
  const foundNums = new Set<number>();

  for (const item of rawList) {
    const parsed = parseRawTronBlock(item, latencyMs);
    if (parsed) {
      cacheBlock(parsed);
      blocks.push(parsed);
      foundNums.add(parsed.blockNumber);
    }
  }

  blocks.sort((a, b) => a.blockNumber - b.blockNumber);

  const missingBlockNumbers: number[] = [];
  for (let n = safeStart; n < safeEnd; n++) {
    if (!foundNums.has(n)) {
      missingBlockNumbers.push(n);
    }
  }

  return { blocks, missingBlockNumbers, latencyMs };
}

/**
 * Verifies official settled block metadata against TRON Mainnet RPC data.
 * Never fabricates matches; returns strict documented states.
 */
export function verifyBlockAssociation(
  officialBlockNumber: number,
  officialBlockId: string,
  tronBlock: Pick<TronMainnetBlockData, 'blockNumber' | 'fullBlockId' | 'blockTimestamp'> | null,
  expectedTimestampMs?: number | null,
): {
  state: TronVerificationState;
  correlationDeltaMs: number | null;
} {
  if (!tronBlock) {
    return { state: 'PENDING', correlationDeltaMs: null };
  }

  const cleanOfficial = officialBlockId.trim().toLowerCase();
  const cleanTron = tronBlock.fullBlockId.trim().toLowerCase();
  const correlationDeltaMs =
    expectedTimestampMs && tronBlock.blockTimestamp > 0
      ? Math.abs(tronBlock.blockTimestamp - expectedTimestampMs)
      : null;

  const exactMatch =
    tronBlock.blockNumber === officialBlockNumber && cleanOfficial === cleanTron;
  const suffixMatch =
    tronBlock.blockNumber === officialBlockNumber &&
    cleanOfficial.length >= 6 &&
    cleanOfficial.length < cleanTron.length &&
    cleanTron.endsWith(cleanOfficial);

  if (exactMatch || suffixMatch) {
    return { state: 'VERIFIED', correlationDeltaMs };
  }

  return { state: 'MISMATCH', correlationDeltaMs };
}
