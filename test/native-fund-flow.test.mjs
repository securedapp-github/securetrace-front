import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptFundTrace } from '../src/components/fund-flow/adapter.js';
import { create, linkLabel } from '../src/components/fund-flow/graph-model.js';

const address = suffix => '0x' + suffix.padStart(40, '0');
const [a, b, c, d, token] = ['a', 'b', 'c', 'd', 'f'].map(address);
const hash = '0x' + '1234'.padStart(64, '0');
const move = { from: a, to: b, idx: 1, amount: '1.0 BNB', asset: 'BNB' };
const primary = {
  txHash: hash, status: 'SUCCESS', chainId: 1, sender: a, receiver: b, movementMap: [move],
  initialDestinations: [{ asset: 'BNB (native)', addr: b, humanAmount: '1.0', logIndex: 'N/A (tx-level)' }],
};

test('frames the actual primary transfer before advanced evidence arrives', () => {
  const trace = adaptFundTrace(primary);
  assert.equal(trace.seed.transfer.record, move);
  assert.equal(trace.seed.transfer.asset, 'ETH');
  assert.equal(trace.seed.transfer.amount, '1.0');
  assert.equal(trace.seed.from, a);
  assert.equal(trace.seed.to, b);
  assert.equal(trace.nodes.find(node => node.id === b).depth, null);
  const model = create(trace);
  assert.deepEqual(model.primary.map(link => [link.from, link.to]), [[a, b]]);
});

test('keeps every transfer record, direction and display identity through an update', () => {
  const original = adaptFundTrace(primary);
  const parallel = { from: a, to: b, txHash: hash, tokenAddress: token, amount: '2', asset: 'USDC', rawAmount: '2000000' };
  const reverse = { from: b, to: a, txHash: hash, tokenAddress: token, amount: '2', asset: 'USDC' };
  const unknown = { from: d, to: c };
  const records = [reverse, parallel, { ...parallel }, unknown, { from: 'invalid', to: c }];
  const trace = adaptFundTrace(primary, { nodes: [{ address: b, depth: 5, role: 'Reported', type: 'EXCHANGE' }], edges: records });
  assert.equal(trace.seed.transfer.id, original.seed.transfer.id);
  assert.deepEqual(trace.edges.map(edge => edge.record), [move, ...records.slice(0, 4)]);
  assert.equal(new Set(trace.edges.map(edge => edge.id)).size, 5);
  assert.equal(trace.excludedRecords, 1);
  assert.equal(trace.nodes.find(node => node.id === b).depth, 5);
  assert.equal(trace.nodes.find(node => node.id === d).depth, null);
  const model = create(trace);
  assert.deepEqual(model.links.filter(link => link.seed).map(link => [link.from, link.to]), [[a, b]]);
  assert.equal(model.links.find(link => link.from === a).txs.length, 3);
  assert.match(linkLabel(model.links.find(link => link.from === d)), /amount unavailable/);
  const before = create(original);
  const positions = new Map();
  before.place(before.present({ mode: 'full' }), positions);
  const position = { x: 20, y: 50 };
  positions.set(b, position);
  model.place(model.present({ mode: 'full' }), positions);
  assert.equal(positions.get(b), position);
});

test('keeps ambiguous and unavailable seed evidence explicit even with an advanced hash match', () => {
  const alternate = { from: b, to: c, amount: '3 ETH', asset: 'ETH' };
  const advanced = { edges: [{ from: a, to: d, txHash: hash, asset: 'ETH', amount: '5' }] };
  for (const [movementMap, candidateCount] of [[[move, alternate], 2], [[], 0], [[move, { from: a, to: null }], 1]]) {
    const trace = adaptFundTrace({ ...primary, movementMap }, advanced);
    assert.equal(trace.seed.transfer, null);
    assert.equal(trace.seed.candidates.length, candidateCount);
    assert.equal(create(trace).links.some(link => link.seed), false);
  }
  const reverted = adaptFundTrace({ ...primary, status: 'REVERTED' });
  assert.equal(reverted.seed.transfer, null);
  assert.deepEqual(reverted.edges, []);
});


test('scoped protocol metadata preserves direct endpoints and separate transaction targets', () => {
  const pools = [
    { from: a, to: d, asset: 'USDC', amount: '27' },
    { from: d, to: a, asset: 'WETH', amount: '0.012' },
  ];
  const bridge = { type: 'BRIDGE', label: 'Stargate Router' };
  const router = { type: 'DEX_ROUTER', label: 'Uniswap' };
  const advanced = {
    chainId: 1,
    protocolEntities: { [c]: bridge },
    nodes: [{ address: c, depth: 2, ...bridge }, { address: d, depth: 1, type: 'MIXER', label: 'Stale label' }],
    edges: [4, 5].map(logIndex => ({ from: d, to: c, asset: 'USDC', amount: '12',
      txHash: hash, logIndex, toLabel: bridge.label, toRole: 'BRIDGE', actionType: 'BRIDGE_TRANSFER' })),
  };
  const trace = adaptFundTrace({ ...primary, isReceiverContract: true, movementMap: pools,
    protocolEntities: { [b]: router } }, advanced);
  assert.equal(trace.nodes.find(node => node.id === c).type, 'bridge');
  assert.equal(trace.nodes.find(node => node.id === d).type, 'wallet');
  assert.deepEqual(trace.edges.slice(0, 2).map(edge => [edge.from, edge.to]), [[a, d], [d, a]]);
  assert.deepEqual(trace.edges[0].protocols, [{ address: b, type: 'swap', name: 'Uniswap', relation: 'Transaction target' }]);
  const group = create(trace).byLink.get(JSON.stringify([d, c]));
  assert.deepEqual(group.txs.map(edge => edge.record), advanced.edges);
  assert.deepEqual(group.txs.map(edge => edge.protocols[0].type), ['bridge', 'bridge']);
  assert.equal(trace.nodes.some(node => node.id === b), false);
  const bsc = adaptFundTrace({ ...primary, chainId: 56, isReceiverContract: true, protocolEntities: {} }, advanced);
  assert.equal(bsc.nodes.find(node => node.id === b).type, 'contract');
  assert.equal(bsc.edges.length, 1);
});

test('legacy advanced destination roles keep protocol and record identity when a node record is missing', () => {
  const edge = { from: a, to: c, txHash: hash, amount: '20', asset: 'USDC', toLabel: 'Stargate Router',
    toRole: 'BRIDGE', actionType: 'BRIDGE_TRANSFER' };
  const trace = adaptFundTrace(primary, { chainId: 1, edges: [edge] });
  assert.equal(trace.nodes.find(node => node.id === c).type, 'bridge');
  assert.equal(trace.edges.at(-1).record, edge);
  assert.deepEqual(trace.edges.at(-1).protocols, [{ address: c, type: 'bridge', name: 'Stargate Router', relation: 'Recipient' }]);
});
