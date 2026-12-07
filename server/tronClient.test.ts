import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRawTronBlock,
  verifyBlockAssociation,
  type TronMainnetBlockData,
} from './tronClient.ts';
import { pickBlockByTimestamp } from './engines/trxBlockEngine.ts';

test('parseRawTronBlock validates blockID, header number, timestamp, and 64-char hex txIDs', () => {
  const validTx = 'e4eda6ae12d3598d6b668f14f832bfc53c9a458509d5ed047bbab5161f93f7f7';
  const raw = {
    blockID: '000000000548a968b015c92a542c0227107c6fa1c9745ef3c85416d6fa28f0c4',
    block_header: {
      raw_data: {
        number: 88648040,
        timestamp: 1796618637000,
      },
    },
    transactions: [
      { txID: validTx },
      { txID: 'invalid-short-tx' },
    ],
  };

  const parsed = parseRawTronBlock(raw, 120);
  assert.ok(parsed !== null);
  assert.equal(parsed.blockNumber, 88648040);
  assert.equal(parsed.txCount, 2);
  assert.deepEqual(parsed.txIds, [validTx]);

  assert.equal(parseRawTronBlock({}), null);
  assert.equal(parseRawTronBlock({ blockID: 'short' }), null);
});

test('verifyBlockAssociation accurately resolves VERIFIED, MISMATCH, and PENDING states', () => {
  const fullHash = '000000000548a968b015c92a542c0227107c6fa1c9745ef3c85416d6fa28f0c4';
  const tronBlock = {
    blockNumber: 88648040,
    fullBlockId: fullHash,
    blockTimestamp: 1796618637000,
  };

  assert.equal(
    verifyBlockAssociation(88648040, fullHash, tronBlock, 1796618640000).state,
    'VERIFIED',
  );
  assert.equal(
    verifyBlockAssociation(88648040, 'fa28f0c4', tronBlock, 1796618640000).state,
    'VERIFIED',
  );
  assert.equal(
    verifyBlockAssociation(88648040, 'deadbeef', tronBlock, 1796618640000).state,
    'MISMATCH',
  );
  assert.equal(
    verifyBlockAssociation(88648040, fullHash, null).state,
    'PENDING',
  );
});

test('pickBlockByTimestamp correlates dynamically using actual timestamps even when witness slots are skipped', () => {
  const blocks: TronMainnetBlockData[] = [
    { blockNumber: 100, fullBlockId: '0'.repeat(63) + '1', blockTimestamp: 1000000, txCount: 10, txIds: [], latencyMs: 50 },
    // Notice 6-second gap (skipped witness slot) — fixed 20-block math would drift, timestamp correlation succeeds!
    { blockNumber: 101, fullBlockId: '0'.repeat(63) + '6', blockTimestamp: 1006000, txCount: 12, txIds: [], latencyMs: 50 },
    { blockNumber: 102, fullBlockId: '0'.repeat(63) + '9', blockTimestamp: 1009000, txCount: 15, txIds: [], latencyMs: 50 },
  ];

  const match = pickBlockByTimestamp(blocks, 1007500);
  assert.ok(match !== null);
  assert.equal(match.block.blockNumber, 101);
  assert.equal(match.deltaMs, 1500);
});
