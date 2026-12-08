/* Display only. Node and transfer records remain owned by the trace response. */
// The adapter assigns layoutDepth only to the origin and an unambiguous starting recipient.
const evidenceHop = node => {
  const depth = node.depth ?? node.layoutDepth;
  return Number.isInteger(depth) && depth >= 0 ? depth : null;
};
const hop = node => evidenceHop(node) ?? 0;
const hopLabel = node => {
  const depth = evidenceHop(node);
  return depth == null ? "Hop unavailable" : "Hop " + depth;
};
const short = value => value.length > 16 ? value.slice(0, 8) + "…" + value.slice(-4) : value;
const amount = new Intl.NumberFormat("en", { maximumSignificantDigits: 6 });

const entityNames = Object.freeze({
  wallet: "Wallet", contract: "Smart contract", swap: "DEX router", bridge: "Bridge",
  exchange: "Centralized exchange", mixer: "Mixer", factory: "DEX factory",
  protocol: "DeFi protocol", wrapped: "Wrapped native token",
});

function entity(node) {
  return Object.hasOwn(entityNames, node.type) ? node.type : "wallet";
}

function entityName(node) {
  return entityNames[entity(node)];
}

function connections(transfers, startingTransfer) {
  const groups = new Map();
  for (const transfer of transfers) {
    const id = JSON.stringify([transfer.from, transfer.to]);
    if (!groups.has(id)) groups.set(id, { id, from: transfer.from, to: transfer.to, txs: [], seed: false });
    const group = groups.get(id);
    group.txs.push(transfer);
    group.seed ||= transfer === startingTransfer;
  }
  return [...groups.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function adjacency(nodes, links) {
  const outgoing = new Map(nodes.map(node => [node.id, []]));
  const adjacent = new Map(nodes.map(node => [node.id, []]));
  for (const link of links) {
    outgoing.get(link.from).push(link);
    adjacent.get(link.from).push(link);
    if (link.to !== link.from) adjacent.get(link.to).push(link);
  }
  return { outgoing, adjacent };
}

const walletBox = { width: 148, height: 46, margin: 6, radius: 7 };
const groupBox = { width: 138, height: 14, margin: 3, radius: 4 };
const outerSize = (box, axis) => box[axis] + 2 * (box.margin + box.radius);
const groupOffset = (outerSize(walletBox, "height") + outerSize(groupBox, "height")) / 2 + 2;
const workingScale = 0.92;
const branchId = owner => "branch:" + owner;
const endpoints = path => path.flatMap(link => [link.from, link.to]);
const otherEnd = (link, owner) => link.from === owner ? link.to : link.from;

function hopRegions(view, byId, automaticPositions) {
  const extents = new Map();
  const halfWidth = outerSize(walletBox, "width") / 2;
  for (const id of view.visibleNodes) {
    const depth = evidenceHop(byId.get(id));
    const point = automaticPositions.get(id);
    if (depth == null || !point) continue;
    const padding = halfWidth + 24 + Math.min(24, (view.groups.get(id)?.wallets ?? 0) * 2);
    const span = extents.get(depth) ?? { depth, left: Infinity, right: -Infinity };
    span.left = Math.min(span.left, point.x - padding);
    span.right = Math.max(span.right, point.x + padding);
    extents.set(depth, span);
  }
  const center = span => (span.left + span.right) / 2;
  const spans = [...extents.values()].sort((a, b) => center(a) - center(b) || a.depth - b.depth);
  const divider = (a, b) => {
    if (a.right <= b.left) return (a.right + b.left) / 2;
    const middle = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;
    return Math.max(center(a), Math.min(center(b), middle));
  };
  return spans.map((span, index) => ({
    depth: span.depth,
    // Shared separators keep overlapping automatic ranges legible; node badges retain exact membership.
    left: index ? Math.max(span.left, divider(spans[index - 1], span)) : span.left,
    right: index < spans.length - 1 ? Math.min(span.right, divider(span, spans[index + 1])) : span.right,
  }));
}

function create(trace) {
  const nodes = [...trace.nodes].sort((a, b) => hop(a) - hop(b) || a.id.localeCompare(b.id));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const start = nodes.find(node => node.isSeed) || byId.get(trace.seed.from) || nodes[0];
  const links = connections(trace.edges, trace.seed.transfer);
  const byLink = new Map(links.map(link => [link.id, link]));
  const { outgoing, adjacent } = adjacency(nodes, links);
  const forward = link => hop(byId.get(link.to)) > hop(byId.get(link.from));
  const seedExits = start ? outgoing.get(start.id).filter(link => link.seed) : [];
  const preferred = id => id === start?.id && seedExits.length ? seedExits : outgoing.get(id);
  const continuation = new Map(), length = new Map();
  for (const node of [...nodes].reverse()) {
    let longest = 0;
    for (const link of preferred(node.id)) {
      if (!forward(link) || length.get(link.to) + 1 <= longest) continue;
      longest = length.get(link.to) + 1;
      continuation.set(node.id, link);
    }
    length.set(node.id, longest);
  }
  const primary = [];
  for (let link = continuation.get(start?.id); link; link = continuation.get(link.to)) primary.push(link);
  if (!primary.length && seedExits.length) primary.push(seedExits[0]);

  const previous = new Map();
  if (start) {
    previous.set(start.id, null);
    const queue = [start.id];
    for (const id of queue) {
      for (const link of preferred(id)) {
        if (previous.has(link.to)) continue;
        previous.set(link.to, link);
        queue.push(link.to);
      }
    }
  }
  function routeTo(id) {
    const path = [];
    for (let link = previous.get(id); link; link = previous.get(link.from)) path.push(link);
    return path.reverse();
  }

  let filterKey, matching, matchingNodes, matchedTransfers, filterActive;
  function matches(filters) {
    const { token, amount, direction, entity: type, depth } = filters;
    const key = JSON.stringify([token, amount, direction, type, depth]);
    if (key === filterKey) return;
    filterKey = key;
    filterActive = Boolean(token || direction || type || amount != null || depth != null);
    matching = new Map();
    matchingNodes = filterActive ? new Set() : new Set(byId.keys());
    matchedTransfers = 0;
    for (const link of links) {
      const from = byId.get(link.from), to = byId.get(link.to);
      const delta = hop(to) - hop(from);
      if (direction && direction !== (delta > 0 ? "forward" : delta < 0 ? "back" : "same")) continue;
      if (type && entity(from) !== type && entity(to) !== type) continue;
      if (depth != null && Math.max(hop(from), hop(to)) > depth) continue;
      const txs = token || amount != null
        ? link.txs.filter(tx => (!token || tokenKey(tx) === token) && (amount == null || Number(tx.amount) >= amount))
        : link.txs;
      if (!txs.length) continue;
      matching.set(link.id, txs === link.txs ? link : { ...link, txs });
      matchingNodes.add(link.from);
      matchingNodes.add(link.to);
      matchedTransfers += txs.length;
    }
  }

  function present({ mode = "overview", focus, path = primary, context = path, filters = {},
    expansions = new Map(), preview = 2, sort = "structure" } = {}) {
    matches(filters);
    const visible = new Map();
    const visibleNodes = new Set();
    const groups = new Map();
    const scope = mode === "focus" ? [focus] : [start?.id, ...endpoints(context)];
    let visibleTransfers = 0;
    function include(link) {
      if (!link || visible.has(link.id)) return;
      visible.set(link.id, link);
      visibleNodes.add(link.from);
      visibleNodes.add(link.to);
      visibleTransfers += link.txs.length;
    }
    if (mode === "full") {
      for (const id of matchingNodes) visibleNodes.add(id);
      for (const link of matching.values()) include(link);
    } else {
      if (start) visibleNodes.add(start.id);
      if (focus) visibleNodes.add(focus);
      for (const link of [...context, ...path]) include(matching.get(link.id));
      const owners = new Set(scope.filter(id => byId.has(id)));
      // shortcut: priorities use continuation and time only; add domain ranking when trace evidence supports it.
      function ranked(owner, candidates) {
        if (sort === "address") return candidates.sort((a, b) => otherEnd(a, owner).localeCompare(otherEnd(b, owner)));
        if (sort === "count") return candidates.sort((a, b) => b.txs.length - a.txs.length);
        if (sort === "recent") {
          const recent = link => link.txs.reduce((latest, tx) => Math.max(latest, tx.timestamp || 0), 0);
          return candidates.map(link => ({ link, time: recent(link) }))
            .sort((a, b) => b.time - a.time).map(item => item.link);
        }
        return candidates.sort((a, b) => Number(b.seed) - Number(a.seed)
          || Number(continuation.has(otherEnd(b, owner))) - Number(continuation.has(otherEnd(a, owner))));
      }
      function addPreview(owner, candidates, limit) {
        for (const link of ranked(owner, candidates.filter(link => !visible.has(link.id))).slice(0, limit)) include(link);
      }
      for (const owner of owners) {
        const available = adjacent.get(owner).map(link => matching.get(link.id)).filter(Boolean);
        const exits = available.filter(link => link.from === owner);
        addPreview(owner, exits, preview);
        const entries = available.filter(link => link.from !== owner);
        addPreview(owner, entries, mode === "focus" ? preview : 1);
      }
      // A previously expanded branch stays available while its owner remains reachable in this view.
      const pending = new Map(expansions);
      let size;
      do {
        size = pending.size;
        for (const [owner, revealed] of pending) {
          if (!visibleNodes.has(owner)) continue;
          owners.add(owner);
          for (const id of revealed) include(matching.get(id));
          pending.delete(owner);
        }
      } while (pending.size < size);

      const assigned = new Set();
      for (const owner of owners) {
        const hidden = [];
        const wallets = new Set();
        let transfers = 0;
        for (const raw of adjacent.get(owner)) {
          const link = matching.get(raw.id);
          if (!link || visible.has(link.id)) continue;
          const other = otherEnd(link, owner);
          if (assigned.has(link.id)) continue;
          if (link.to === owner && link.from !== owner && owners.has(other)) continue;
          assigned.add(link.id);
          hidden.push(link);
          wallets.add(other);
          transfers += link.txs.length;
        }
        if (hidden.length || expansions.has(owner)) {
          groups.set(owner, { owner, id: branchId(owner), links: ranked(owner, hidden),
            wallets: wallets.size, transfers, expanded: expansions.get(owner)?.size || 0 });
        }
      }
    }
    let visibleMatched = 0;
    for (const id of visibleNodes) if (matchingNodes.has(id)) visibleMatched++;
    return { links: [...visible.values()], visibleNodes, groups, visibleTransfers,
      filtered: trace.edges.length - matchedTransfers,
      grouped: matchedTransfers - visibleTransfers,
      filteredAddresses: nodes.length - matchingNodes.size - (visibleNodes.size - visibleMatched),
      groupedAddresses: matchingNodes.size - visibleMatched,
      represented: [...groups.values()].reduce((sum, group) => sum + group.transfers, 0),
      filterActive };
  }

  function place(view, positions, automaticPositions = positions) {
    if ([...view.visibleNodes].every(id => positions.has(id))) return;
    const width = outerSize(walletBox, "width") + 18;
    const height = groupOffset + (outerSize(walletBox, "height") + outerSize(groupBox, "height")) / 2 + 8;
    const step = width + 44;
    const cells = new Map();
    function reserve(point) {
      const key = Math.floor(point.x / width) + "/" + Math.floor(point.y / height);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(point);
    }
    for (const point of positions.values()) reserve(point);
    function available(x, y) {
      const col = Math.floor(x / width), row = Math.floor(y / height);
      for (let i = col - 1; i <= col + 1; i++) {
        for (let j = row - 1; j <= row + 1; j++) {
          if (cells.get(i + "/" + j)?.some(point => Math.abs(point.x - x) < width && Math.abs(point.y - y) < height)) return false;
        }
      }
      return true;
    }
    // Place receipt-linked wallets first so equal hop metadata cannot obscure the starting flow.
    const receiptOrder = new Map();
    if (start) {
      receiptOrder.set(start.id, 0);
      for (const [id, rank] of receiptOrder) {
        for (const link of outgoing.get(id)) {
          if ((link.seed || link.txs.some(tx => tx.source === "primary")) && !receiptOrder.has(link.to)) {
            receiptOrder.set(link.to, rank + 1);
          }
        }
      }
    }
    const routeOrder = new Map(primary.map((link, index) => [link.to, index]));
    const visibleLinks = new Set(view.links.map(link => link.id));
    const rank = id => receiptOrder.get(id) ?? Infinity;
    const routeRank = id => routeOrder.get(id) ?? Infinity;
    const pending = [...view.visibleNodes].filter(id => !positions.has(id))
      .sort((a, b) => rank(a) - rank(b) || hop(byId.get(a)) - hop(byId.get(b))
        || routeRank(a) - routeRank(b) || a.localeCompare(b));

    const hopOrigins = new Map();
    const rememberHop = (id, point) => {
      const depth = evidenceHop(byId.get(id));
      if (depth == null) return;
      const extent = hopOrigins.get(depth) ?? { left: point.x, right: point.x };
      extent.left = Math.min(extent.left, point.x);
      extent.right = Math.max(extent.right, point.x);
      hopOrigins.set(depth, extent);
    };
    for (const id of view.visibleNodes) {
      const anchor = automaticPositions.get(id);
      if (anchor) rememberHop(id, anchor);
    }
    const slots = new Map();
    const settled = [];
    const preferFewerCrossings = links.length <= 80;
    const cross = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (preferFewerCrossings) {
      for (const { from, to } of view.links) {
        if (from !== to && positions.has(from) && positions.has(to)) settled.push([positions.get(from), positions.get(to)]);
      }
    }
    function placeNear(x, y, direction, neighbors) {
      const key = JSON.stringify([x, y, direction]);
      if (!slots.has(key)) slots.set(key, { iterator: candidates(), spare: [] });
      const { iterator, spare } = slots.get(key);
      let best, bestCost = Infinity;
      const tried = [];
      // Check a few nearby free slots without moving any existing wallets.
      const limit = preferFewerCrossings && settled.length && neighbors.length ? 5 : 1;
      for (let i = 0; i < limit; i++) {
        let point;
        do point = spare.shift() || iterator.next().value;
        while (!available(point.x, point.y));
        tried.push(point);
        let cost = i * 0.35;
        for (const peer of limit > 1 ? neighbors : []) {
          for (const [a, b] of settled) {
            if (cross(point, peer, a) * cross(point, peer, b) < 0 && cross(a, b, point) * cross(a, b, peer) < 0) cost++;
          }
        }
        if (cost < bestCost) {
          best = point;
          bestCost = cost;
        }
        if (cost === 0) break;
      }
      spare.unshift(...tried.filter(point => point !== best));
      return best;

      function* candidates() {
        // Work outward in shelves. The stagger keeps adjacent branch rows from looking like hop columns.
        for (let band = 0; ; band++) {
          for (let column = Math.floor(band / 2); column >= 0; column--) {
            const row = band - column * 2;
            const nextX = x + direction * (column * width + row % 3 * 24);
            yield { x: nextX, y: y - row * height };
            if (row) yield { x: nextX, y: y + row * height };
          }
        }
      }
    }

    for (const id of pending) {
      const parents = [], receipts = [], incoming = [], outgoingPeers = [];
      for (const link of adjacent.get(id)) {
        if (!visibleLinks.has(link.id)) continue;
        const peer = otherEnd(link, id), point = positions.get(peer);
        if (!point) continue;
        if (link.to === id) {
          incoming.push(point);
          if (hop(byId.get(id)) > hop(byId.get(peer))) parents.push(point);
          if (rank(id) > rank(peer) && (link.seed || link.txs.some(tx => tx.source === "primary"))) receipts.push(point);
        } else {
          outgoingPeers.push(point);
        }
      }

      const senders = receipts.length ? receipts : parents.length ? parents : incoming;
      const peers = senders.length ? senders : outgoingPeers;
      let direction = senders.length || !peers.length ? 1 : -1;
      let x = peers.length
        ? direction * (Math.max(...peers.map(point => direction * point.x)) + step)
        : id === start?.id ? 0 : hop(byId.get(id)) * step;
      const depth = evidenceHop(byId.get(id));
      if (depth != null && id !== start?.id) {
        const origin = hopOrigins.get(depth);
        const earlier = [...hopOrigins].filter(([known]) => known < depth);
        // Give small hops clearance while letting wide fan-outs overlap the next guide at their fringes.
        const floor = Math.max(-Infinity, ...earlier.map(([, extent]) =>
          Math.min(extent.right, extent.left + 2 * step) + step));
        if (!receipts.length && !parents.length && origin) x = origin.left;
        if (x < floor) x = floor;
        if (floor > -Infinity) direction = 1;
      }
      // Center convergence on all placed senders, with a small number of shared row anchors.
      const y = peers.length ? Math.round(peers.reduce((sum, point) => sum + point.y, 0) / peers.length
        / (height / 2)) * (height / 2) : 0;
      const neighbors = [...new Set([...incoming, ...outgoingPeers])];
      const point = placeNear(x, y, direction, neighbors);
      positions.set(id, point);
      automaticPositions.set(id, point);
      rememberHop(id, point);
      reserve(point);
      if (preferFewerCrossings) for (const peer of neighbors) settled.push([point, peer]);
    }

  }

  return { nodes, byId, byLink, adjacent, start, links, primary, place, present, routeTo };
}
function tokenKey(tx) {
  return tx.contractAddress?.toLowerCase() || "native:" + tx.asset;
}

function linkLabel(link) {
  if (link.txs.length > 1) return link.txs.length + " transfers";
  const tx = link.txs[0];
  return tx.amount == null ? short(tx.asset) + " · amount unavailable" : amount.format(Number(tx.amount)) + " " + short(tx.asset);
}

export { create, entity, entityName, short, tokenKey, linkLabel, hop, hopLabel, hopRegions, walletBox, groupBox, groupOffset, outerSize, workingScale };
