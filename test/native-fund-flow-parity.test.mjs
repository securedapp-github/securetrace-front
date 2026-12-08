// Ported from the standalone graph regression suite. Fixture seed identity is explicit.
import assert from 'node:assert/strict';
import test from 'node:test';
import { create as createModel, tokenKey, entity, linkLabel, walletBox, outerSize, hopLabel, hopRegions } from '../src/components/fund-flow/graph-model.js';
import fixtureData from './graph-fixtures.cjs';

const { specs, layoutSpecs, makeFixture } = fixtureData;
function create(trace) {
  const transfer = trace.seed.transfers?.[0] ?? trace.edges.find(edge =>
    edge.from === trace.seed.from && edge.hash.toLowerCase() === trace.seed.txHash);
  return createModel({ ...trace, seed: { ...trace.seed, transfer } });
}

function layout(model, view = model.present({ mode: "full" }), positions = new Map()) {
  model.place(view, positions);
  return positions;
}

function fixture() {
  const nodes = [
    { id: "start", depth: 0, isSeed: true },
    { id: "hub", depth: 1 },
    { id: "a-main", depth: 2 },
    { id: "shared", depth: 3 },
    ...Array.from({ length: 18 }, (_, i) => ({ id: `branch-${i}`, depth: 2 })),
  ];
  const tx = (from, to, amount = 1, asset = "ETH", hash = "extra", contractAddress = null) => ({
    from, to, amount, asset, hash, contractAddress, timestamp: 1718275500,
  });
  const edges = [
    tx("start", "hub", 1, "ETH", "SEED"),
    tx("hub", "a-main", 0.000001),
    tx("hub", "a-main", 3, "USDC", "token-a", "0xabc"),
    tx("hub", "a-main", 4, "USDC", "token-b", "0xdef"),
    tx("a-main", "shared"), tx("shared", "hub"), tx("a-main", "a-main"),
    ...nodes.slice(4).map((node, i) => tx("hub", node.id, i)),
    tx("branch-17", "shared"),
  ];
  return { nodes, edges, seed: { txHash: "seed", from: "start" } };
}

test("seeds a deterministic left-to-right route and fans branches across both axes", () => {
  const trace = fixture();
  const model = create(trace);
  const shuffled = create({ ...trace, nodes: [...trace.nodes].reverse(), edges: [...trace.edges].reverse() });
  const positions = layout(model);
  assert.deepEqual(positions, layout(shuffled));
  assert.deepEqual(model.primary.map(link => link.to), ["hub", "a-main", "shared"]);
  assert.equal(model.primary[0].seed, true);
  assert.equal(model.routeTo("start").length, 0);
  assert.deepEqual(model.routeTo("branch-17").map(link => link.to), ["hub", "branch-17"]);
  assert.equal(new Set([...positions.values()].map(({ x, y }) => `${x},${y}`)).size, trace.nodes.length);
  let previousX = -Infinity;
  for (const id of ["start", "hub", "a-main", "shared"]) {
    const point = positions.get(id);
    assert.equal(point.y, 0);
    assert.ok(point.x > previousX);
    previousX = point.x;
  }
  assert.ok(new Set(trace.nodes.filter(node => node.depth === 2).map(node => positions.get(node.id).x)).size > 4);
});

test("presents display-only groups, and expand next, expand all and collapse preserve evidence", () => {
  const trace = fixture();
  const original = structuredClone(trace);
  const model = create(trace);
  const initial = model.present();
  const group = initial.groups.get("hub");
  assert.equal(group.id, "branch:hub");
  assert.ok(!model.byId.has(group.id));
  assert.equal(group.wallets, new Set(group.links.map(link => link.from === "hub" ? link.to : link.from)).size);
  assert.equal(group.transfers, group.links.reduce((sum, link) => sum + link.txs.length, 0));
  assert.ok(initial.visibleNodes.has("shared"));
  assert.equal(initial.visibleTransfers + initial.grouped, trace.edges.length);
  assert.equal(initial.visibleNodes.size + initial.groupedAddresses, trace.nodes.length);
  const initialLayout = layout(model, initial);
  initialLayout.set("hub", { x: -850, y: 520 });
  const beforeExpansion = new Map(initialLayout);
  const next = model.present({ expansions: new Map([["hub", new Set(group.links.slice(0, 6).map(link => link.id))]]) });
  assert.ok(next.visibleTransfers > initial.visibleTransfers);
  assert.ok(next.groups.get("hub").transfers < group.transfers);
  const expanded = model.present({ expansions: new Map([["hub", new Set(group.links.map(link => link.id))]]) });
  assert.equal(expanded.groups.get("hub").transfers, 0);
  assert.deepEqual(model.present(), initial);
  const during = layout(model, expanded, initialLayout);
  for (const id of initial.visibleNodes) assert.deepEqual(during.get(id), beforeExpansion.get(id));
  const added = [...expanded.visibleNodes].find(id => !initial.visibleNodes.has(id));
  assert.ok(during.get(added).x > -850 && Math.abs(during.get(added).y - 520) < 300);
  assert.deepEqual(layout(model, initial, during).get(added), during.get(added));
  const full = model.present({ mode: "full" });
  assert.equal(full.visibleTransfers, trace.edges.length);
  assert.equal(full.visibleNodes.size, trace.nodes.length);
  assert.deepEqual(trace, original);
  const pair = full.links.find(link => link.from === "hub" && link.to === "a-main");
  assert.deepEqual(pair.txs, trace.edges.slice(1, 4));
  assert.equal(linkLabel(pair), "3 transfers");
  assert.ok(full.links.some(link => link.from === "shared" && link.to === "hub"));
  assert.ok(full.links.some(link => link.from === "a-main" && link.to === "a-main"));
});

test("focus includes incoming and outgoing connections and assigns shared links only once", () => {
  const model = create(fixture());
  const focus = "hub", path = model.routeTo(focus);
  const view = model.present({ mode: "focus", focus, path, preview: 1 });
  assert.ok(view.visibleNodes.has("start"));
  assert.ok(view.links.some(link => link.to === focus && link.from === "shared"));
  assert.ok(view.links.some(link => link.from === focus && link.to !== focus));
  const hidden = [...view.groups.values()].flatMap(group => group.links.map(link => link.id));
  assert.equal(new Set(hidden).size, hidden.length);
  assert.ok(hidden.every(id => !view.links.some(link => link.id === id)));
  assert.ok(view.represented <= view.grouped);
});

test("view filters work at transfer level and count records and addresses without duplication", () => {
  const trace = fixture();
  const model = create(trace);
  const token = model.present({ mode: "full", filters: { token: tokenKey(trace.edges[2]), amount: 3, depth: 2 } });
  assert.equal(token.filtered, trace.edges.length - 1);
  assert.deepEqual(token.links[0].txs, [trace.edges[2]]);
  assert.equal(model.present({ mode: "full", filters: { direction: "back" } }).visibleTransfers, 1);
  assert.equal(model.present({ mode: "full", filters: { direction: "same" } }).visibleTransfers, 1);
  const mixed = model.present({ filters: { amount: 0.5 } });
  assert.equal(mixed.visibleTransfers + mixed.grouped + mixed.filtered, trace.edges.length);
  assert.equal(mixed.visibleNodes.size + mixed.groupedAddresses + mixed.filteredAddresses, trace.nodes.length);
  assert.equal(entity({ type: "exchange", protocolName: null }), "exchange");
  assert.equal(entity({ type: "exchange", protocolName: "Provided entity" }), "exchange");
  assert.equal(entity({ type: "suspicious" }), "wallet");
});

test("scalability fixtures retain exact loaded evidence while overview work stays bounded by route depth", () => {
  for (const spec of specs) {
    const fixture = makeFixture(spec);
    const model = create(fixture);
    const overview = model.present();
    assert.ok(overview.visibleNodes.size <= (model.primary.length + 1) * 5, spec.name);
    assert.equal(overview.visibleTransfers + overview.grouped, spec.transfers, spec.name);
    const full = model.present({ mode: "full" });
    assert.equal(full.visibleNodes.size, spec.addresses, spec.name);
    assert.equal(full.visibleTransfers, spec.transfers, spec.name);
    assert.equal(new Set(full.links.flatMap(link => link.txs.map(tx => tx.hash))).size, spec.transfers, spec.name);
  }
});

test("automatic wallet boxes remain disjoint through 1,000 addresses", () => {
  for (const spec of layoutSpecs) {
    const model = create(makeFixture(spec));
    const points = [...layout(model).values()];
    for (const [i, a] of points.entries()) {
      for (const b of points.slice(0, i)) {
        assert.ok(Math.abs(a.x - b.x) >= outerSize(walletBox, "width")
          || Math.abs(a.y - b.y) >= outerSize(walletBox, "height"), spec.name);
      }
    }
  }
});

test("lays out same-hop receipt steps and convergence without changing recorded hops or directions", () => {
  const nodes = ["source", "recipient", "left", "right", "join"].map((id, i) => ({
    id, depth: [0, 0, 1, 1, 2][i], isSeed: i === 0,
  }));
  const edges = [
    ["source", "recipient"], ["recipient", "left"], ["recipient", "right"],
    ["left", "join"], ["right", "join"], ["join", "recipient"], ["join", "join"],
  ].map(([from, to], index) => ({ from, to, hash: String(index), amount: 1, asset: "ETH",
    source: index === 0 ? "primary" : "advanced" }));
  const model = createModel({ nodes, edges, seed: { from: "source" } });
  const full = model.present({ mode: "full" });
  const positions = layout(model, full);
  assert.equal(positions.get("source").y, positions.get("recipient").y);
  for (const { from, to } of edges.slice(0, 5)) assert.ok(positions.get(to).x > positions.get(from).x);
  const rows = ["left", "right"].map(id => positions.get(id).y);
  assert.ok(positions.get("join").y >= Math.min(...rows) && positions.get("join").y <= Math.max(...rows));
  assert.equal(model.byId.get("recipient").depth, 0);
  assert.deepEqual(new Set(full.links.flatMap(link => link.txs)), new Set(edges));
  const saved = new Map(positions);
  for (const mode of ["focus", "overview", "full"]) {
    layout(model, model.present({ mode, focus: "join", filters: { token: "native:ETH" } }), positions);
    assert.deepEqual(positions, saved);
  }
});

test("hop guides use evidence, grow with a loaded branch and ignore manual coordinates", () => {
  const trace = fixture();
  trace.nodes.push({ id: "context", depth: null });
  trace.edges.push({ from: "context", to: "hub", hash: "context", asset: "ETH", amount: 1 });
  const model = create(trace);
  const automatic = new Map(), actual = new Map();
  const initial = model.present();
  model.place(initial, actual, automatic);
  const initialRegions = hopRegions(initial, model.byId, automatic);
  assert.deepEqual(initialRegions.map(region => region.depth), [0, 1, 2, 3]);
  assert.equal(hopLabel(model.byId.get("context")), "Hop unavailable");
  const group = initial.groups.get("hub");
  const existing = new Map(actual);
  const manual = { x: actual.get("hub").x + 1250, y: 60 };
  actual.set("hub", manual);
  assert.deepEqual(hopRegions(initial, model.byId, automatic), initialRegions);
  const expansion = model.present({ expansions: new Map([["hub", new Set(group.links.map(link => link.id))]]) });
  model.place(expansion, actual, automatic);
  assert.deepEqual(actual.get("hub"), manual);
  for (const [id, point] of existing) if (id !== "hub") assert.deepEqual(actual.get(id), point);
  const expanded = hopRegions(expansion, model.byId, automatic);
  const span = ({ left, right }) => right - left;
  assert.ok(span(expanded.find(region => region.depth === 2)) > span(initialRegions.find(region => region.depth === 2)));
  assert.ok(new Set(expanded.map(span)).size > 1);
  assert.equal(hopLabel(model.byId.get("hub")), "Hop 1");
  assert.ok(expansion.links.some(link => link.from === "shared" && link.to === "hub"));
});

test("empty and ambiguous hops produce no region and the verified start can be labeled", () => {
  const view = { visibleNodes: new Set(["origin", "unknown", "later"]), groups: new Map() };
  const nodes = new Map([
    ["origin", { layoutDepth: 0 }], ["unknown", { depth: null }], ["later", { depth: 3 }],
  ]);
  const positions = new Map([["origin", { x: 0 }], ["unknown", { x: 250 }], ["later", { x: 500 }]]);
  assert.deepEqual(hopRegions(view, nodes, positions).map(region => region.depth), [0, 3]);
  assert.equal(hopLabel(nodes.get("origin")), "Hop 0");
});
