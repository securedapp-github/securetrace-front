const address = value => typeof value === 'string' && /^0x[\da-f]{40}$/i.test(value) ? value.toLowerCase() : null;
const txHash = value => typeof value === 'string' && /^0x[\da-f]{64}$/i.test(value) ? value.toLowerCase() : null;
const zeroAddress = '0x0000000000000000000000000000000000000000';
const types = new Map(Object.entries({
  EXCHANGE: 'exchange', CEX: 'exchange', BRIDGE: 'bridge', DEX_ROUTER: 'swap', SWAP: 'swap',
  CONTRACT: 'contract', MIXER: 'mixer', DEX_FACTORY: 'factory', DEFI_PROTOCOL: 'protocol',
  PROTOCOL: 'protocol', WRAPPED_NATIVE: 'wrapped',
}));
const normalizedType = value => typeof value === 'string' ? types.get(value.toUpperCase()) : undefined;
const destinationActions = new Map(Object.entries({
  DEX_SWAP: 'swap', BRIDGE_TRANSFER: 'bridge', CEX_DEPOSIT: 'exchange', MIXER_DEPOSIT: 'mixer',
}));

function timestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds / 1000 : undefined;
}

export function adaptFundTrace(primary, advanced) {
  const hash = txHash(primary.txHash);
  const sender = address(primary.sender);
  const receiver = address(primary.receiver);
  const nodes = new Map();
  const chain = Number(primary.chainId);
  if (advanced?.chainId != null && Number(advanced.chainId) !== chain) advanced = null;
  const classifications = { ...primary.protocolEntities, ...advanced?.protocolEntities };
  const scoped = primary.protocolEntities != null || advanced?.protocolEntities != null;
  const contracts = new Map((primary.intermediateContracts ?? []).map(contract => [address(contract.address), contract]));
  if (receiver && primary.isReceiverContract && !contracts.has(receiver)) contracts.set(receiver, {});
  const legacyDestinations = scoped ? new Map() : new Map((advanced?.edges ?? [])
    .filter(edge => edge.toLabel && address(edge.to))
    .map(edge => [address(edge.to), {
      type: destinationActions.get(edge.actionType) || normalizedType(edge.toRole),
      label: edge.toLabel,
    }]));
  const occurrences = new Map();
  let excludedRecords = 0;

  function addNode(value, record) {
    const id = address(value);
    if (!id || (nodes.has(id) && !record)) return;
    const depth = Number.isInteger(record?.depth) ? record.depth : null;
    const classification = classifications[id];
    const contract = contracts.get(id);
    const legacy = scoped ? undefined : legacyDestinations.get(id);
    const type = normalizedType(classification?.type)
      || (!scoped && (normalizedType(record?.type) || normalizedType(record?.role) || legacy?.type))
      || (contract ? 'contract' : 'wallet');
    nodes.set(id, {
      id, address: value, depth, type,
      protocolName: classification?.label || (!scoped && (record?.label || legacy?.label))
        || (contract?.verified ? contract.name : undefined),
      record,
    });
  }

  function adaptRecords(records, source) {
    const edges = [];
    for (const record of records) {
      const from = address(record?.from);
      const to = address(record?.to);
      if (!from || !to) {
        excludedRecords++;
        continue;
      }
      addNode(record.from);
      addNode(record.to);
      const isPrimary = source === 'primary';
      const currentHash = isPrimary ? hash : txHash(record.txHash);
      const amount = String(record.amount ?? '').match(/^(-?\d+(?:\.\d+)?)(?=\s|$)/)?.[1] ?? null;
      const native = isPrimary && record.idx === 1 && from === sender && to === receiver &&
        primary.initialDestinations?.some(destination =>
          destination.logIndex === 'N/A (tx-level)' && address(destination.addr) === to &&
          destination.asset === 'BNB (native)' && record.asset === 'BNB' && String(destination.humanAmount) === amount);
      // The primary API labels native value BNB on Ethereum as well.
      const asset = native && Number(primary.chainId) === 1 ? 'ETH' : record.asset || 'Unknown asset';
      const token = address(record.tokenAddress);
      const blockNumber = (isPrimary ? primary.blockNumber : record.blockNumber) ?? null;
      const identity = JSON.stringify([
        source, from, to, currentHash, blockNumber, token, record.asset, record.amount, record.rawAmount, record.logIndex,
      ]);
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);
      edges.push({
        id: JSON.stringify([identity, occurrence]), source, from, to, hash: currentHash,
        asset, amount, contractAddress: token === zeroAddress ? null : token,
        blockNumber, timestamp: timestamp(isPrimary ? primary.timestamp : record.timestamp), record,
      });
    }
    return edges;
  }

  for (const node of advanced?.nodes ?? []) addNode(node?.address, node);
  const movementMap = primary.movementMap ?? [];
  const primaryEdges = primary.status === 'REVERTED' ? [] : adaptRecords(movementMap, 'primary');
  const startingTransfer = hash && primary.status === 'SUCCESS' && movementMap.length === 1 &&
    primaryEdges.length === 1 ? primaryEdges[0] : null;
  const seed = {
    txHash: hash, from: startingTransfer?.from ?? sender, to: startingTransfer?.to ?? null,
    transfer: startingTransfer, candidates: primaryEdges, sender, receiver,
  };
  if (seed.from) {
    if (!nodes.has(seed.from)) addNode(primary.sender);
    nodes.get(seed.from).isSeed = true;
    if (nodes.get(seed.from).depth === null) nodes.get(seed.from).layoutDepth = 0;
  }
  if (startingTransfer && startingTransfer.to !== seed.from && nodes.get(startingTransfer.to).depth === null) {
    nodes.get(startingTransfer.to).layoutDepth = 1;
  }
  const advancedEdges = adaptRecords(advanced?.edges ?? [], 'advanced');
  const target = classifications[receiver];
  const targetType = normalizedType(target?.type);
  const transactionProtocol = targetType ? {
    address: receiver, type: targetType, name: target.label, relation: 'Transaction target',
  } : undefined;

  function association(id, relation) {
    const node = nodes.get(id);
    return node && node.type !== 'wallet' && node.type !== 'contract'
      ? { address: id, type: node.type, name: node.protocolName, relation } : undefined;
  }
  for (const edge of [...primaryEdges, ...advancedEdges]) {
    const related = [association(edge.from, 'Sender'), association(edge.to, 'Recipient')].filter(Boolean);
    if (edge.source === 'primary' && transactionProtocol && !related.some(item => item.address === receiver)) {
      related.push(transactionProtocol);
    }
    edge.protocols = related;
  }

  return {
    seed, transactionProtocol, nodes: [...nodes.values()], edges: [...primaryEdges, ...advancedEdges], excludedRecords,
    evidence: { primary, advanced },
  };
}
