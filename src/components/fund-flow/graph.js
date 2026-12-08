/* vis-network owns hit testing, arrows, pan, and zoom. Positions come from FundGraphModel. */
import { DataSet, Network } from 'vis-network/standalone';
import { entity, entityName, short, linkLabel, hop, hopLabel, hopRegions, walletBox, groupBox, groupOffset, outerSize, workingScale } from './graph-model';

export function createFundGraph() {
  const colors = {
    start: "#34d399", wallet: "#60a5fa", exchange: "#2dd4bf",
    swap: "#fbbf24", contract: "#818cf8", bridge: "#c084fc",
    mixer: "#fb7185", factory: "#a5b4fc", protocol: "#c4b5fd", wrapped: "#99e6c8",
  };
  const backgrounds = {
    start: "#102a25", wallet: "#102540", exchange: "#102d31",
    swap: "#33291b", contract: "#212444", bridge: "#2b2040",
    mixer: "#382030", factory: "#222944", protocol: "#26233d", wrapped: "#132e2b",
  };
  const nodeColor = node => colors[node.isSeed ? "start" : entity(node)];
  let regions = [], showHopRegions = true;
  let network, surface, mapCanvas, model, view, selection, route, callbacks;
  let nodes, edges, nodeKeys, edgeKeys, groupsById, annotations, routeAnnotations, labels, mapLayer, projection;
  let edgeSpecs, dense, viewportFrame, positions, dimensions, compact, currentPath, routeEdge, routingVersion, resizeObserver;
  let workspace, draggingWallet, routedLinks;
  let presentation, routeNodes, seedEdge;
  let syncing = false;
  function tooltip(text) {
    const tip = document.createElement("span");
    tip.textContent = text;
    return tip;
  }

  function nodeName(node) {
    return node.protocolName || (node.isSeed && entity(node) === "wallet" ? "Starting wallet" : entityName(node));
  }

  function icon(ctx, type, x, y) {
    ctx.beginPath();
    if (type === "start") {
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.moveTo(x - 2, y - 3);
      ctx.lineTo(x + 3, y);
      ctx.lineTo(x - 2, y + 3);
    } else if (type === "bridge") {
      ctx.moveTo(x - 7, y + 4);
      ctx.quadraticCurveTo(x, y - 9, x + 7, y + 4);
      ctx.moveTo(x - 8, y + 4);
      ctx.lineTo(x + 8, y + 4);
    } else if (type === "exchange") {
      ctx.moveTo(x - 8, y - 3);
      ctx.lineTo(x, y - 7);
      ctx.lineTo(x + 8, y - 3);
      ctx.closePath();
      for (const offset of [-4, 0, 4]) {
        ctx.moveTo(x + offset, y);
        ctx.lineTo(x + offset, y + 5);
      }
      ctx.moveTo(x - 8, y + 6);
      ctx.lineTo(x + 8, y + 6);
    } else if (type === "swap") {
      ctx.moveTo(x - 7, y - 3);
      ctx.lineTo(x + 6, y - 3);
      ctx.lineTo(x + 3, y - 6);
      ctx.moveTo(x + 7, y + 3);
      ctx.lineTo(x - 6, y + 3);
      ctx.lineTo(x - 3, y + 6);
    } else if (type === "mixer") {
      ctx.moveTo(x - 7, y - 5);
      ctx.bezierCurveTo(x + 6, y - 5, x - 6, y + 5, x + 7, y + 5);
      ctx.moveTo(x - 7, y + 5);
      ctx.bezierCurveTo(x + 6, y + 5, x - 6, y - 5, x + 7, y - 5);
    } else if (type === "wrapped") {
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.moveTo(x + 3, y);
      ctx.arc(x, y, 3, 0, Math.PI * 2);
    } else if (type !== "wallet") {
      ctx.moveTo(x - 3, y - 4);
      ctx.lineTo(x - 7, y);
      ctx.lineTo(x - 3, y + 4);
      ctx.moveTo(x + 3, y - 4);
      ctx.lineTo(x + 7, y);
      ctx.lineTo(x + 3, y + 4);
    } else {
      ctx.roundRect(x - 7, y - 5, 14, 10, 2);
      ctx.moveTo(x + 3, y);
      ctx.lineTo(x + 5, y);
    }
    ctx.stroke();
  }

  function drawHopRegions(ctx, headings) {
    if (!showHopRegions || !regions.length) return;
    const unit = 1 / network.getScale();
    const min = network.DOMtoCanvas({ x: 0, y: 0 });
    const max = network.DOMtoCanvas({ x: surface.clientWidth, y: surface.clientHeight });
    ctx.save();
    if (headings) {
      ctx.font = "600 " + 12 * unit + "px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#b7cae9";
      ctx.strokeStyle = "#020617";
      ctx.lineWidth = 3 * unit;
      ctx.lineJoin = "round";
      for (const { depth, left: start, right: end } of regions) {
        const left = Math.max(start, min.x), right = Math.min(end, max.x);
        const label = "Hop " + depth;
        if (right - left < ctx.measureText(label).width + 12 * unit) continue;
        const x = (left + right) / 2, y = min.y + 16 * unit;
        ctx.strokeText(label, x, y);
        ctx.fillText(label, x, y);
      }
    } else {
      ctx.strokeStyle = "#94abd44d";
      ctx.lineWidth = unit;
      ctx.setLineDash([4 * unit, 5 * unit]);
      ctx.beginPath();
      for (let i = 1; i < regions.length; i++) {
        const x = (regions[i - 1].right + regions[i].left) / 2;
        if (x <= min.x || x >= max.x) continue;
        ctx.moveTo(x, min.y + 27 * unit);
        ctx.lineTo(x, max.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function draw(ctx) {
    const scale = network.getScale();
    const overview = scale < 0.84 || !labels;
    const detail = scale >= 1.28;
    const min = network.DOMtoCanvas({ x: 0, y: 0 });
    const max = network.DOMtoCanvas({ x: surface.clientWidth, y: surface.clientHeight });
    const boxes = [];
    ctx.save();
    ctx.textBaseline = "middle";
    for (const id of view.visibleNodes) {
      const node = model.byId.get(id);
      const point = positions.get(id);
      if (point.x + 90 < min.x || point.x - 90 > max.x || point.y + 42 < min.y || point.y - 42 > max.y) continue;
      if (compact) {
        ctx.fillStyle = nodeColor(node);
        ctx.beginPath();
        ctx.arc(point.x, point.y, Math.max(3, 1.25 / scale), 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      const box = network.getBoundingBox(id);
      if (box.right < min.x || box.left > max.x || box.bottom < min.y || box.top > max.y) continue;
      boxes.push({ left: box.left + 5, right: box.right - 5, top: box.top + 5, bottom: box.bottom - 5 });
      const color = nodeColor(node);
      const x = box.left + 19;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      const type = entity(node);
      icon(ctx, node.isSeed && type === "wallet" ? "start" : type, x, point.y);
      if (workspace.pins.has(id)) {
        ctx.beginPath();
        ctx.arc(box.right - 14, point.y, 3, 0, 2 * Math.PI);
        ctx.stroke();
      }
      if (!labels && !node.isSeed && selection?.id !== id) continue;
      ctx.textAlign = "left";
      ctx.fillStyle = "#e6edf8";
      ctx.font = "600 15px 'Segoe UI', sans-serif";
      const classified = type !== "wallet";
      let title = overview && !classified && !node.isSeed ? short(node.address || node.id) : nodeName(node);
      if (!classified && !overview && !node.isSeed && !showHopRegions && selection?.id === id) {
        title += " · " + hopLabel(node);
      }
      const twoLines = classified || !overview;
      ctx.fillText(title, x + 17, point.y - (twoLines ? 8 : 0), box.right - x - 25);
      if (twoLines) {
        const showType = classified && node.protocolName;
        ctx.fillStyle = showType ? color : "#9aabc4";
        ctx.font = showType ? "600 12px 'Segoe UI', sans-serif" : "13px Consolas, monospace";
        const subtitle = showType ? entityName(node) : short(node.address || node.id);
        ctx.fillText(classified && node.isSeed ? "Start · " + subtitle : subtitle, x + 17, point.y + 11, box.right - x - 25);
      }
      if (showHopRegions && scale >= 0.75) {
        const label = hopLabel(node);
        const tag = label === "Hop unavailable" ? "Hop ?" : label;
        ctx.font = "600 11px 'Segoe UI', sans-serif";
        const width = ctx.measureText(tag).width + 12;
        const right = box.right - 7;
        ctx.fillStyle = "#172337";
        ctx.beginPath();
        ctx.roundRect(right - width, box.top - 8, width, 16, 4);
        ctx.fill();
        ctx.textAlign = "right";
        ctx.fillStyle = "#c8d8f2";
        ctx.fillText(tag, right - 6, box.top);
      }
    }
    for (const group of groupsById.values()) {
      const point = positions.get(group.id);
      if (point.x + 80 < min.x || point.x - 80 > max.x || point.y + 18 < min.y || point.y - 18 > max.y) continue;
      boxes.push({ left: point.x - 77, right: point.x + 77, top: point.y - 16, bottom: point.y + 16 });
      if (compact) continue;
      ctx.textAlign = "center";
      ctx.font = "600 12px 'Segoe UI', sans-serif";
      ctx.fillStyle = "#bfcee4";
      const label = group.links.length ? group.wallets + " wallets · " + group.transfers + " tx" : "Collapse branches";
      ctx.fillText(label, point.x, point.y);
    }

    if (!overview) {
      const hits = [];
      ctx.textAlign = "center";
      ctx.font = "600 12px 'Segoe UI', sans-serif";
      for (const link of detail ? annotations : routeAnnotations) {
        if (hits.length >= 36) break;
        if (!edgeKeys.has(link.id)) continue;
        const a = positions.get(link.from), b = positions.get(link.to);
        const selected = selection?.id === link.id;
        // Return edges and loops use the inspector for amounts unless explicitly selected.
        const starting = link.id === seedEdge;
        if (!starting && !selected && hop(model.byId.get(link.to)) <= hop(model.byId.get(link.from))) continue;
        const x = (a.x + b.x) / 2, centerY = (a.y + b.y) / 2;
        if (x < min.x || x > max.x || centerY < min.y - 48 || centerY > max.y + 48) continue;
        const label = starting ? linkLabel({ txs: [presentation.startingTransfer] })
          : detail && link.txs.length === 1 && link.txs[0].timestamp
          ? linkLabel(link) + " · " + new Date(link.txs[0].timestamp * 1000).toISOString().slice(0, 10)
          : linkLabel(link);
        const width = ctx.measureText(label).width + 14;
        const rect = [-17, -48, 48].map(offset => ({ left: x - width / 2, right: x + width / 2,
          top: centerY + offset - 9, bottom: centerY + offset + 9 })).find(candidate =>
          candidate.left >= min.x && candidate.right <= max.x && candidate.top >= min.y && candidate.bottom <= max.y
          && ![...boxes, ...hits].some(box => candidate.left < box.right + 4 && candidate.right > box.left - 4
            && candidate.top < box.bottom + 3 && candidate.bottom > box.top - 3));
        if (!rect) continue;
        hits.push(rect);
        ctx.fillStyle = starting || route.has(link.id) ? "#102522" : "#151e2e";
        ctx.beginPath();
        ctx.roundRect(rect.left, rect.top, width, 18, 4);
        ctx.fill();
        ctx.fillStyle = starting ? "#d3ffe9" : route.has(link.id) ? "#a0f2d1" : "#c8d6ea";
        ctx.fillText(label, x, rect.top + 9);
      }
    }

    ctx.restore();
    drawHopRegions(ctx, true);
    callbacks.onZoom?.(overview ? "Overview" : detail ? "Detail" : "Normal", scale);
    if (!draggingWallet) drawMap();
  }

  function mapProjection() {
    const points = [...positions.values()];
    const xs = points.map(point => point.x), ys = points.map(point => point.y);
    const left = Math.min(...xs) - 95, top = Math.min(...ys) - 45;
    const width = Math.max(...xs) + 95 - left, height = Math.max(...ys) + 45 - top;
    return { left, top, scaleX: (mapCanvas.width - 12) / width, scaleY: (mapCanvas.height - 12) / height };
  }

  function drawMap() {
    if (!mapCanvas || mapCanvas.parentElement.hidden || !view.visibleNodes.size) return;
    if (!projection) {
      projection = mapProjection();
      mapLayer = document.createElement("canvas");
      mapLayer.width = mapCanvas.width;
      mapLayer.height = mapCanvas.height;
      const base = mapLayer.getContext("2d");
      const { left, top, scaleX, scaleY } = projection;
      for (const id of view.visibleNodes) {
        const { x, y } = positions.get(id);
        const node = model.byId.get(id);
        base.fillStyle = nodeColor(node);
        base.fillRect(4.5 + (x - left) * scaleX, 4.5 + (y - top) * scaleY, 3, 3);
      }
    }
    const ctx = mapCanvas.getContext("2d");
    ctx.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
    ctx.drawImage(mapLayer, 0, 0);
    const { left, top, scaleX, scaleY } = projection;
    const min = network.DOMtoCanvas({ x: 0, y: 0 });
    const max = network.DOMtoCanvas({ x: surface.clientWidth, y: surface.clientHeight });
    ctx.strokeStyle = "#a5b8da";
    ctx.strokeRect(6 + (min.x - left) * scaleX, 6 + (min.y - top) * scaleY, (max.x - min.x) * scaleX, (max.y - min.y) * scaleY);
  }

  function sync(dataset, keys, next) {
    const removed = [...keys.keys()].filter(id => !next.has(id));
    const records = [];
    for (const [id, { key, record }] of next) {
      if (keys.get(id) !== key) records.push(record());
      keys.set(id, key);
    }
    if (removed.length) dataset.remove(removed);
    for (const id of removed) keys.delete(id);
    if (records.length) dataset.update(records);
  }

  function viewportEdges() {
    if (!dense) return edgeSpecs;
    const visible = new Set();
    const min = network.DOMtoCanvas({ x: -90, y: -90 });
    const max = network.DOMtoCanvas({ x: surface.clientWidth + 90, y: surface.clientHeight + 90 });
    for (const id of view.visibleNodes) {
      const { x, y } = positions.get(id);
      if (x >= min.x && x <= max.x && y >= min.y && y <= max.y) visible.add(id);
    }
    return new Map([...edgeSpecs].filter(([id, item]) =>
      id === seedEdge || route.has(id) || selection?.id === id || visible.has(item.from) || visible.has(item.to)));
  }

  function edgeRouter(positions, links) {
    const cells = new Map(), cellWidth = 180, cellHeight = 110;
    function visit(left, right, top, bottom, callback) {
      for (let x = Math.floor(left / cellWidth); x <= Math.floor(right / cellWidth); x++) {
        for (let y = Math.floor(top / cellHeight); y <= Math.floor(bottom / cellHeight); y++) callback(x + "/" + y);
      }
    }
    for (const [id, { x, y }] of positions) {
      const box = id.startsWith("branch:") ? groupBox : walletBox;
      const halfWidth = box.width / 2 + box.margin + 2, halfHeight = box.height / 2 + box.margin + 2;
      const rect = { id, left: x - halfWidth, right: x + halfWidth, top: y - halfHeight, bottom: y + halfHeight };
      visit(rect.left, rect.right, rect.top, rect.bottom, cell => {
        if (!cells.has(cell)) cells.set(cell, []);
        cells.get(cell).push(rect);
      });
    }
    const intersects = (a, b, rect) => {
      let low = 0, high = 1;
      for (const [from, to, min, max] of [[a.x, b.x, rect.left, rect.right], [a.y, b.y, rect.top, rect.bottom]]) {
        if (from === to) {
          if (from <= min || from >= max) return false;
          continue;
        }
        const enter = (min - from) / (to - from), leave = (max - from) / (to - from);
        low = Math.max(low, Math.min(enter, leave));
        high = Math.min(high, Math.max(enter, leave));
        if (low >= high) return false;
      }
      return true;
    };
    // On readable working sets, route primary arrows first and avoid their paths.
    const routed = new Map();
    const reduceCrossings = links.length <= 80;
    const side = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const between = (a, b, c, d) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
    const sharesEndpoint = (a, b) => a.from === b.from || a.from === b.to || a.to === b.from || a.to === b.to;
    const cubic = roundness => ({ type: "cubicBezier", forceDirection: "horizontal", roundness });
    const curved = (type, roundness) => ({ type, roundness });
    const clockwise = curved("curvedCW", 0.18), anticlockwise = curved("curvedCCW", 0.18);
    const candidates = [false, cubic(0.3), cubic(0.65), clockwise, anticlockwise,
      curved("curvedCW", 0.34), curved("curvedCCW", 0.34)];
    const cache = new Map();
    function routeLink(link) {
      const delta = hop(model.byId.get(link.to)) - hop(model.byId.get(link.from));
      const a = positions.get(link.from), b = positions.get(link.to);
      if (link.from === link.to) return false;
      const reciprocal = model.byLink.has(JSON.stringify([link.to, link.from]));
      const dx = b.x - a.x, dy = b.y - a.y;
      // shortcut: very long connections stay straight to bound routing work after distant manual moves.
      if (Math.hypot(dx, dy) > 18 * outerSize(walletBox, "width")) return false;
      const forward = b.x > a.x && (delta > 0 || link.seed || link.txs.some(tx => tx.source === "primary"));
      const choices = reciprocal ? [clockwise, candidates[5]]
        : forward && Math.abs(dy) > 42 ? [candidates[2], ...candidates.slice(0, 2), ...candidates.slice(3)]
        : delta < 0 ? [clockwise, false, anticlockwise, ...candidates.slice(-2)] : candidates;
      let best = choices[0], bestPath, score = Infinity;
      for (const option of choices) {
        const hits = new Set(), crossings = new Set(), path = [a];
        let previous = a;
        let control;
        // Match the static curve geometry used by the pinned vis-network renderer.
        if (option && option.type !== "cubicBezier") {
          const sign = option.type === "curvedCW" ? 1 : -1;
          const angle = Math.atan2(-dy, dx) + (0.5 + sign * option.roundness / 2) * Math.PI;
          const radius = (0.5 + option.roundness / 2) * Math.hypot(dx, dy);
          control = { x: a.x + radius * Math.sin(angle), y: a.y + radius * Math.cos(angle) };
        }
        for (let n = 1; n <= 17 && hits.size * 4 + crossings.size < score; n++) {
          const t = n / 17, s = 1 - t;
          let point = { x: a.x + t * dx, y: a.y + t * dy };
          if (control) {
            point = { x: s * s * a.x + 2 * s * t * control.x + t * t * b.x,
              y: s * s * a.y + 2 * s * t * control.y + t * t * b.y };
          } else if (option) {
            const bend = 3 * s * t * option.roundness * (s - t);
            point = { x: a.x + (t * t * (3 - 2 * t) + bend) * dx, y: a.y + t * t * (3 - 2 * t) * dy };
          }
          visit(Math.min(point.x, previous.x), Math.max(point.x, previous.x),
            Math.min(point.y, previous.y), Math.max(point.y, previous.y), cell => {
              for (const box of cells.get(cell) || []) {
                if (box.id !== link.from && box.id !== link.to && !hits.has(box.id) && intersects(previous, point, box)) hits.add(box.id);
              }
              if (reduceCrossings) {
                for (const segment of routed.get(cell) || []) {
                  if (!crossings.has(segment.link) && !sharesEndpoint(link, segment.link)
                    && between(previous, point, segment.a, segment.b)) crossings.add(segment.link);
                }
              }
            });
          path.push(point);
          previous = point;
        }
        const cost = hits.size * 4 + crossings.size;
        if (cost < score) {
          best = option;
          bestPath = path;
          score = cost;
          if (!score) break;
        }
      }
      if (reduceCrossings) {
        for (let i = 1; i < bestPath.length; i++) {
          const a = bestPath[i - 1], b = bestPath[i], segment = { a, b, link };
          visit(Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y), cell => {
            if (!routed.has(cell)) routed.set(cell, []);
            routed.get(cell).push(segment);
          });
        }
      }
      return best;
    }
    if (reduceCrossings) {
      const priority = link => link.seed ? 3 : link.txs.some(tx => tx.source === "primary") ? 2
        : Number(hop(model.byId.get(link.to)) > hop(model.byId.get(link.from)));
      const ordered = [...links].sort((a, b) => priority(b) - priority(a) || a.id.localeCompare(b.id));
      for (const link of ordered) cache.set(link.id, routeLink(link));
    }
    // shortcut: dense views route lazily against wallet boxes; review port-aware routing if curve congestion persists.
    return link => {
      if (!cache.has(link.id)) cache.set(link.id, routeLink(link));
      return cache.get(link.id);
    };
  }

  function resizeCanvas() {
    const width = surface.clientWidth, height = surface.clientHeight;
    if (!width || !height || (dimensions.width === width && dimensions.height === height)) return false;
    const snapshot = camera();
    network.setSize(width + "px", height + "px");
    dimensions = { width, height };
    restoreCamera(snapshot);
    return true;
  }

  function scheduleViewport() {
    if (viewportFrame) return;
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = null;
      if (!network || !view) return;
      if (resizeCanvas()) return;
      const small = network.getScale() < 0.62;
      if (small !== compact) {
        compact = small;
        network.setOptions({ nodes: { shape: compact ? "dot" : "box" } });
        network.redraw();
      }
      if (dense) sync(edges, edgeKeys, viewportEdges());
    });
  }

  function update(nextView, path, nextSelection, nextPresentation = presentation) {
    view = nextView;
    presentation = nextPresentation;
    route = new Set(path.map(link => link.id));
    selection = nextSelection;
    currentPath = path;
    model.place(view, workspace.positions, workspace.automaticPositions);
    regions = hopRegions(view, model.byId, workspace.automaticPositions);
    groupsById = new Map([...view.groups.values()].map(group => [group.id, group]));
    const nextPositions = new Map([...view.visibleNodes].map(id => [id, workspace.positions.get(id)]));
    for (const group of groupsById.values()) {
      const { x, y } = nextPositions.get(group.owner);
      nextPositions.set(group.id, { x, y: y + groupOffset });
    }
    const linkIds = new Set(view.links.map(link => link.id));
    if (!routeEdge || routedLinks.size !== linkIds.size || [...linkIds].some(id => !routedLinks.has(id))
      || positions.size !== nextPositions.size || [...nextPositions].some(([id, point]) => {
      const previous = positions.get(id);
      return !previous || previous.x !== point.x || previous.y !== point.y;
    })) {
      routeEdge = edgeRouter(nextPositions, view.links);
      routedLinks = linkIds;
      routingVersion++;
      projection = null;
    }
    positions = nextPositions;
    const start = presentation.startingTransfer;
    const seedId = start && JSON.stringify([start.from, start.to]);
    seedEdge = view.links.find(link => link.id === seedId && link.txs.includes(start))?.id;
    const priority = link => link.id === seedEdge ? 2 : Number(link.id === selection?.id);
    routeAnnotations = view.links.filter(link => route.has(link.id) || priority(link))
      .sort((a, b) => priority(b) - priority(a));
    annotations = [...routeAnnotations, ...view.links.filter(link => !route.has(link.id) && !priority(link))];
    routeNodes = new Set(path.flatMap(link => [link.from, link.to]));
    if (seedEdge) routeNodes.add(start.to);
    const nextNodes = new Map(), nextEdges = new Map();
    dense = view.links.length > 600;
    for (const id of view.visibleNodes) {
      const node = model.byId.get(id);
      const active = id === selection?.id || routeNodes.has(id) || node.isSeed;
      const color = nodeColor(node);
      const background = backgrounds[node.isSeed ? "start" : entity(node)];
      const weight = id === selection?.id ? 2.6 : active ? 1.7 : 1;
      const point = positions.get(id);
      nextNodes.set(id, { key: `${weight}/${point.x}/${point.y}/${color}/${entity(node)}/${node.isSeed}/${nodeName(node)}/${hopLabel(node)}`, record: () => ({
        id, ...point,
        color: { background, border: color,
          hover: { background, border: color }, highlight: { background, border: color } },
        borderWidth: weight,
        title: tooltip([node.isSeed && "Starting wallet", entityName(node), node.protocolName, hopLabel(node), node.address || id].filter(Boolean).join(" · ")),
      }) });
    }
    for (const group of groupsById.values()) {
      const point = positions.get(group.id);
      nextNodes.set(group.id, { key: `${group.transfers}/${group.wallets}/${group.expanded}/${point.x}/${point.y}`, record: () => ({
        id: group.id, ...point, ...nodeSize(groupBox), fixed: true, color: { background: "#19273a", border: "#597295",
          hover: { background: "#23354d", border: "#91afd4" } },
        title: tooltip("Display group · " + group.wallets + " linked wallets · " + group.transfers + " hidden transfers"),
      }) });
    }
    for (const link of view.links) {
      const selected = link.id === selection?.id;
      const active = route.has(link.id) || selected;
      const starting = link.id === seedEdge;
      const receipt = link.txs.some(tx => tx.source === "primary");
      const quiet = presentation.full && !active && !receipt;
      const delta = hop(model.byId.get(link.to)) - hop(model.byId.get(link.from));
      const tx = link.txs.length === 1 ? link.txs[0] : null;
      nextEdges.set(link.id, { from: link.from, to: link.to,
        key: `${active}/${selected}/${starting}/${receipt}/${quiet}/${dense}/${routingVersion}/${link.txs.length}/${tx?.id}/${tx?.asset}/${tx?.timestamp}`, record: () => ({
        id: link.id, from: link.from, to: link.to, smooth: routeEdge(link),
        dashes: delta < 0 ? [5, 5] : false,
        color: { color: selected && presentation.full ? "#ddffef" : starting ? "#a0f5c9" : active ? "#58d9ab" : receipt ? "#67d6ec" : quiet ? "#425471" : "#617696",
          hover: "#acc3ee", highlight: "#72e4be", inherit: false },
        width: selected && presentation.full ? 4 : starting ? 3.4 : active ? 2.6 : receipt ? 2.2 : quiet ? 1 : 1.25,
        title: dense && !active ? "Select connection for transfer records" : tooltip(linkLabel(link) + " · " + short(link.from) + " → " + short(link.to)
          + (tx?.timestamp ? " · " + new Date(tx.timestamp * 1000).toLocaleString() : "")),
      }) });
    }
    edgeSpecs = nextEdges;
    syncing = true;
    try {
      sync(nodes, nodeKeys, nextNodes);
      sync(edges, edgeKeys, viewportEdges());
    } finally {
      syncing = false;
    }
    network.redraw();
    scheduleViewport();
  }

  function nodeSize(box) {
    return { shapeProperties: { borderRadius: box.radius },
      widthConstraint: { minimum: box.width, maximum: box.width },
      heightConstraint: { minimum: box.height }, margin: box.margin };
  }

  function render(container, overviewMap, handlers) {
    surface = container;
    workspace = { positions: new Map(), automaticPositions: new Map(), pins: new Set() };
    dimensions = { width: surface.clientWidth, height: surface.clientHeight };
    mapCanvas = overviewMap;
    callbacks = handlers;
    labels = true;
    compact = false;
    routingVersion = 0;
    nodes = new DataSet();
    edges = new DataSet();
    nodeKeys = new Map();
    edgeKeys = new Map();
    network = new Network(container, { nodes, edges }, {
      autoResize: false,
      physics: false,
      layout: { improvedLayout: false, hierarchical: { enabled: false } },
      interaction: { hover: true, hoverConnectedEdges: false, tooltipDelay: 240, dragNodes: true, selectConnectedEdges: false,
        keyboard: { enabled: true, bindToWindow: false } },
      nodes: { shape: "box", ...nodeSize(walletBox), size: 8, fixed: false, label: "" },
      edges: { arrows: { to: { enabled: true, scaleFactor: 0.7 } }, arrowStrikethrough: false,
        selfReference: { size: 24, angle: Math.PI / 3, renderBehindTheNode: true } },
    });
    network.on("beforeDrawing", ctx => { if (view && !syncing) drawHopRegions(ctx, false); });
    network.on("afterDrawing", ctx => { if (view && !syncing) draw(ctx); });
    network.on("zoom", scheduleViewport);
    network.on("dragging", ({ nodes: ids }) => {
      for (const id of ids) {
        if (!view?.visibleNodes.has(id)) continue;
        draggingWallet = true;
        const point = network.getPosition(id);
        positions.set(id, point);
        const group = view.groups.get(id);
        if (group) {
          const y = point.y + groupOffset;
          positions.set(group.id, { x: point.x, y });
          network.moveNode(group.id, point.x, y);
        }
      }
    });
    network.on("dragEnd", ({ nodes: ids }) => {
      if (draggingWallet) {
        for (const id of ids) {
          if (view.visibleNodes.has(id)) workspace.positions.set(id, network.getPosition(id));
        }
        draggingWallet = false;
        routeEdge = null;
        update(view, currentPath, selection);
      }
      scheduleViewport();
    });
    resizeObserver = new ResizeObserver(scheduleViewport);
    resizeObserver.observe(surface);
    network.on("click", params => {
      const id = params.nodes[0], group = groupsById.get(id);
      if (group) callbacks.onToggle(group.owner);
      else if (id) callbacks.onNode(id);
      else if (params.edges.length) callbacks.onEdge(params.edges[0]);
      else callbacks.onClear();
    });
    if (mapCanvas) mapCanvas.onclick = event => {
      if (!view.visibleNodes.size) return;
      const { left, top, scaleX, scaleY } = projection || mapProjection();
      const x = event.offsetX * mapCanvas.width / mapCanvas.clientWidth;
      const y = event.offsetY * mapCanvas.height / mapCanvas.clientHeight;
      network.moveTo({ position: { x: left + (x - 6) / scaleX, y: top + (y - 6) / scaleY },
        scale: network.getScale() });
      scheduleViewport();
    };
  }

  function fit(minimumScale = 0) {
    const width = surface.clientWidth, height = surface.clientHeight;
    if (!view?.visibleNodes.size || width <= 40 || height <= 60) return false;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const [id, { x, y }] of positions) {
      const box = groupsById.has(id) ? groupBox : walletBox;
      const halfWidth = outerSize(box, "width") / 2, halfHeight = outerSize(box, "height") / 2;
      left = Math.min(left, x - halfWidth);
      right = Math.max(right, x + halfWidth);
      top = Math.min(top, y - halfHeight);
      bottom = Math.max(bottom, y + halfHeight);
    }
    // Reserve screen space for the top labels and limit enlargement of small graphs.
    const scale = Math.min(1.25, (width - 40) / (right - left), (height - 60) / (bottom - top));
    if (scale < minimumScale) return false;
    resizeCanvas();
    network.moveTo({ position: { x: (left + right) / 2, y: (top + bottom) / 2 },
      scale, offset: { x: 0, y: 10 } });
    scheduleViewport();
    return true;
  }

  function reset() {
    if (!network || !model.start) return;
    const active = view.links.filter(link => route.has(link.id)).flatMap(link => [link.from, link.to]);
    const points = active.map(id => positions.get(id));
    const start = positions.get(model.start.id) || positions.values().next().value;
    if (!start) return;
    const end = Math.max(start.x, ...points.map(point => point.x));
    const scale = Math.min(1, (surface.clientWidth - 28) / (end - start.x + 178));
    const initialScale = Math.max(workingScale, scale);
    const right = Math.max(...[...positions.values()].map(point => point.x)) + outerSize(walletBox, "width") / 2;
    const centerInset = groupsById.size ? 0 : (surface.clientWidth - (right - start.x - 87) * initialScale) / 2;
    const leftInset = Math.max(90 * initialScale + 14, centerInset);
    network.moveTo({ position: { x: start.x, y: start.y }, scale: initialScale,
      offset: { x: leftInset - surface.clientWidth / 2, y: 14 } });
    scheduleViewport();
  }

  function focus(id) {
    if (view?.visibleNodes.has(id)) network.focus(id, { scale: Math.max(workingScale, network.getScale()), locked: false });
    scheduleViewport();
  }

  function frameTransfer(from, to) {
    const source = positions?.get(from);
    if (!network || !source) return;
    const recipient = positions.get(to) || source;
    const width = surface.clientWidth, height = surface.clientHeight;
    const boxWidth = outerSize(walletBox, "width");
    if (!width || !height) return;
    const pairScale = Math.min(workingScale, (width - 36) / (Math.abs(recipient.x - source.x) + boxWidth),
      (height - 120) / (Math.abs(recipient.y - source.y) + outerSize(walletBox, "height")));
    // A manually separated pair can exceed a readable frame. Keep the sender in view.
    const minimum = width < 550 ? 0.72 : 0.84;
    const end = pairScale >= minimum ? recipient : source;
    const scale = pairScale >= minimum ? pairScale : workingScale;
    const leftInset = Math.min(width / 2, boxWidth * scale / 2 + 20);
    network.moveTo({
      position: { x: Math.min(source.x, end.x), y: (source.y + end.y) / 2 },
      scale, offset: { x: leftInset - width / 2, y: 12 },
    });
    scheduleViewport();
  }

  function zoom(factor) {
    if (network) network.moveTo({ position: network.getViewPosition(),
      scale: Math.max(0.01, Math.min(2.6, network.getScale() * factor)) });
    scheduleViewport();
  }

  function camera() {
    if (network) return { position: network.getViewPosition(), scale: network.getScale() };
  }

  function restoreCamera(snapshot) {
    if (network && snapshot) network.moveTo(snapshot);
    scheduleViewport();
  }

  function pinned(id) {
    return workspace?.pins.has(id) || false;
  }

  function togglePin(id) {
    if (!view?.visibleNodes.has(id)) return;
    if (pinned(id)) workspace.pins.delete(id);
    else workspace.pins.add(id);
    network.redraw();
  }

  function arrange(resetLayout = false) {
    if (!view) return;
    if (resetLayout) workspace.pins.clear();
    for (const id of workspace.positions.keys()) {
      if (pinned(id)) continue;
      workspace.positions.delete(id);
      workspace.automaticPositions.delete(id);
    }
    if (resetLayout) model.place(model.present(), workspace.positions, workspace.automaticPositions);
    update(view, currentPath, selection);
    if (resetLayout) reset();
  }

  function setHopRegionsVisible(visible) {
    if (showHopRegions === visible) return;
    showHopRegions = visible;
    network?.redraw();
  }

  function setLabels(visible) {
    labels = visible;
    if (network) network.redraw();
  }

  function clear() {
    if (viewportFrame) cancelAnimationFrame(viewportFrame);
    viewportFrame = null;
    dense = false;
    resizeObserver?.disconnect();
    if (network) network.destroy();
    if (mapCanvas) mapCanvas.onclick = null;
    network = null;
    view = null;
    positions = null;
    routeEdge = null;
    draggingWallet = false;
  }

  return { render, setModel: nextModel => { model = nextModel; }, update, clear, fit, reset, focus, frameTransfer, zoom, nodeName, camera, restoreCamera, setLabels, setHopRegionsVisible, pinned, togglePin, arrange };
}
