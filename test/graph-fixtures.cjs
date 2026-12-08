// Deterministic fixtures from the standalone Fund Tracing graph suite.
const specs = [
  { name: "25-157", addresses: 25, transfers: 157, hops: 4 },
  { name: "100-500", addresses: 100, transfers: 500, hops: 5 },
  { name: "500-2500", addresses: 500, transfers: 2500, hops: 6 },
  { name: "1000-10000", addresses: 1000, transfers: 10000, hops: 8 },
  { name: "fanout-100", addresses: 101, transfers: 100, hops: 1 },
  { name: "chain-20", addresses: 21, transfers: 20, hops: 20 },
];
const layoutSpecs = [
  { name: "chain-4", addresses: 5, transfers: 4, hops: 4 },
  ...[5, 25, 50, 100, 500].map(n => ({ name: "fanout-" + n, addresses: n + 1, transfers: n, hops: 1 })),
  ...specs.filter(spec => ["25-157", "500-2500", "1000-10000", "chain-20"].includes(spec.name)),
];
const hex = (n, width) => "0x" + n.toString(16).padStart(width, "0");
const assetAddress = hex(129314, 40);

function makeFixture({ name, addresses, transfers, hops }) {
  const nodes = [], edges = [], layers = Array.from({ length: hops + 1 }, () => []);
  let state = 0x472cd4d1;
  function pick(items) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return items[(state >>> 8) % items.length];
  }
  function address(depth) {
    const index = nodes.length;
    const id = hex((BigInt(Math.imul(index + 199, 2654435761) >>> 0) << 128n) + BigInt(index), 40);
    const node = { id, address: id, label: id.slice(0, 8) + "…" + id.slice(-4), type: "wallet", depth, isSeed: index === 0 };
    nodes.push(node);
    layers[depth].push(node);
    return node;
  }
  function add(from, to, alternate = false) {
    const index = edges.length;
    edges.push({ from: from.id, to: to.id, asset: alternate ? "USDC" : "ETH", contractAddress: alternate ? assetAddress : null,
      amount: Number((0.001 + index / 1300).toFixed(8)), hash: hex(60281 + index, 64),
      timestamp: 1718275500 + 20 * (index % 150), depth: to.depth, type: "wallet" });
  }
  const spine = layers.map((_, depth) => address(depth));
  for (let i = 1; i < spine.length; i++) add(spine[i - 1], spine[i]);
  for (let i = nodes.length; i < addresses; i++) {
    const depth = name.startsWith("fanout-") ? 1 : 1 + ((i - spine.length) % Math.min(3, hops));
    const child = address(depth);
    add(pick(layers[depth - 1]), child);
  }
  if (edges.length < transfers) {
    add(spine[1], spine[2], true);
    add(spine[2], spine[1]);
    add(spine[2], spine[2]);
    add(layers[1][1], spine[2]);
  }
  while (edges.length < transfers) {
    const from = pick(nodes);
    const targets = layers[Math.min(hops, from.depth + 1)];
    const to = edges.length % 6 ? pick(targets) : pick(nodes);
    add(from, to, edges.length % 4 === 0);
  }
  return { nodes, edges, warnings: [], seed: { txHash: edges[0].hash, from: nodes[0].id, to: nodes[1].id,
    blockNumber: 20000001, timestamp: edges[0].timestamp, transfers: [edges[0]] },
    stats: { nodesCount: addresses, edgesCount: transfers, walletsExpanded: 1 } };
}

module.exports = { specs, layoutSpecs, makeFixture };
