import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Copy, ExternalLink, GitBranch } from 'lucide-react';
import { adaptFundTrace } from './fund-flow/adapter';
import { create, entityName, hopLabel, linkLabel, short, tokenKey } from './fund-flow/graph-model';
import { createFundGraph } from './fund-flow/graph';
import 'vis-network/styles/vis-network.css';

const buttonStyle = 'rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 hover:border-cyan-500 focus-visible:outline focus-visible:outline-cyan-400';
const explorers = { 1: 'https://etherscan.io', 56: 'https://bscscan.com' };
const chainNames = { 1: 'Ethereum', 56: 'BNB Smart Chain' };

function ProtocolDetails({ protocols, chainId }) {
  return protocols.map(({ address, name, type, relation }) => (
    <div key={address + relation} className="space-y-1">
      <p><span className="font-semibold text-white">{name || entityName({ type })}</span>{name && ' · ' + entityName({ type })}</p>
      <p>{relation} · {chainNames[chainId] || 'Chain ' + chainId}</p>
      <ExplorerLink chainId={chainId} category="address" value={address}>{short(address)}</ExplorerLink>
    </div>
  ));
}

function protocolLimit(types) {
  return [
    types.includes('swap') && 'Asset conversion is not verified by this trace.',
    types.includes('bridge') && 'Destination-chain continuation is not verified by this trace.',
  ].filter(Boolean).join(' ');
}

function ExplorerLink({ chainId, category, value, children }) {
  const base = explorers[chainId];
  return base && value ? (
    <a href={base + '/' + category + '/' + value} target="_blank" rel="noreferrer"
      className="inline-flex items-center gap-1 text-cyan-300 hover:underline">
      {children} <ExternalLink className="h-3 w-3" aria-hidden="true" />
    </a>
  ) : null;
}

function Transfers({ title, records, activeId, choose, icon: Icon }) {
  return (
    <section>
      <h6 className="mb-2 flex items-center gap-1 text-xs font-semibold text-slate-300">
        <Icon className="h-3 w-3 text-cyan-400" aria-hidden="true" /> {title} ({records.length})
      </h6>
      <div className="max-h-44 space-y-1.5 overflow-auto">
        {records.map(edge => (
          <button key={edge.id} type="button" onClick={() => choose(edge)} aria-pressed={activeId === edge.id}
            className="block w-full rounded-lg border border-slate-800 bg-slate-950 p-2 text-left text-xs text-slate-300 hover:border-cyan-600 aria-pressed:border-cyan-400">
            <span className="block font-mono text-white">{edge.amount ?? 'Amount unavailable'} {edge.asset}</span>
            <span className="block break-all">{short(edge.from)} → {short(edge.to)}</span>
            <span className="text-slate-400">{edge.source === 'primary' ? 'Primary' : 'Advanced'}{edge.blockNumber != null && ' · Block ' + edge.blockNumber}</span>
            {edge.protocols.length > 0 && <span className="block text-cyan-300">
              {[...new Set(edge.protocols.map(protocol => protocol.name || entityName(protocol)))].join(' · ')}
            </span>}
          </button>
        ))}
        {!records.length && <p className="text-xs text-slate-400">No matching transfer records.</p>}
      </div>
    </section>
  );
}

export default function FundFlowGraph({ primary, traceData, visible }) {
  const trace = useMemo(() => adaptFundTrace(primary, traceData), [primary, traceData]);
  const model = useMemo(() => create(trace), [trace]);
  const [mode, setMode] = useState('overview');
  const [token, setToken] = useState('');
  const [nodeId, setNodeId] = useState(null);
  const [linkId, setLinkId] = useState(null);
  const [transferId, setTransferId] = useState(null);
  const [expansions, setExpansions] = useState(() => new Map());
  const [groupOwner, setGroupOwner] = useState(null);
  const [pinned, setPinned] = useState(() => new Set());
  const [showInspector, setShowInspector] = useState(true);
  const [showHopRegions, setShowHopRegions] = useState(true);
  const [canvasOnly, setCanvasOnly] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [expandedWorkspace, setExpandedWorkspace] = useState(false);
  const workspace = useRef(null);
  const fullscreenButton = useRef(null);
  const [copyStatus, setCopyStatus] = useState('');
  const canvas = useRef(null);
  const instance = useRef(null);
  const enteredMode = useRef(null);
  const cameras = useRef(new Map());
  const focusedWallet = useRef(null);
  const selectedNode = model.byId.get(nodeId) || model.byId.get(trace.seed.from);
  const selectedLink = model.byLink.get(linkId);
  const selectedRecords = (selectedLink?.txs ?? []).filter(edge => !token || tokenKey(edge) === token);
  const selectedTransfer = selectedRecords.find(edge => edge.id === transferId);
  const connectionProtocols = !selectedTransfer && selectedLink
    ? [...new Map(selectedRecords.flatMap(edge => edge.protocols).map(protocol =>
      [protocol.address + protocol.relation, protocol])).values()]
    : [];
  const relatedProtocols = selectedTransfer?.protocols ?? connectionProtocols;
  const limitations = protocolLimit([selectedNode?.type, ...relatedProtocols.map(protocol => protocol.type)]);
  const walletLinks = model.adjacent.get(selectedNode?.id) ?? [];
  const walletRecords = walletLinks.flatMap(link => link.txs).filter(edge => !token || tokenKey(edge) === token);
  const incoming = walletRecords.filter(edge => edge.to === selectedNode.id);
  const outgoing = walletRecords.filter(edge => edge.from === selectedNode.id);
  const assets = useMemo(() => new Map(trace.edges.map(edge => [tokenKey(edge), edge.asset])), [trace]);
  const { view, route } = useMemo(() => {
    const primaryLinks = new Set(trace.seed.candidates.map(edge =>
      model.byLink.get(JSON.stringify([edge.from, edge.to]))));
    const route = selectedLink ? [...model.routeTo(selectedLink.from), selectedLink]
      : nodeId ? model.routeTo(nodeId) : trace.seed.transfer ? model.primary : [];
    const context = trace.seed.transfer ? model.primary : [...primaryLinks];
    return {
      route,
      view: model.present({ mode, focus: mode === 'focus' ? selectedNode?.id : undefined,
        filters: { token }, path: route, context, expansions }),
    };
  }, [expansions, mode, model, nodeId, selectedNode?.id, selectedLink, token, trace.seed]);
  const group = view.groups.get(groupOwner);
  const isExpanded = nativeFullscreen || expandedWorkspace;
  const inspectorVisible = showInspector && !canvasOnly;
  const startVisible = view.visibleNodes.has(trace.seed.from);
  const startingTransferVisible = trace.seed.transfer && view.links.some(link => link.txs.includes(trace.seed.transfer));

  useLayoutEffect(() => {
    if (!visible || instance.current) return;
    const graph = createFundGraph();
    graph.render(canvas.current, null, {
      onNode(id) {
        setNodeId(id);
        setLinkId(null);
        setTransferId(null);
        setCopyStatus('');
        setGroupOwner(null);
      },
      onEdge(id) {
        setLinkId(id);
        setTransferId(null);
        setGroupOwner(null);
      },
      onClear() {
        setLinkId(null);
        setTransferId(null);
        setGroupOwner(null);
      },
      onToggle(id) {
        setGroupOwner(id);
        setLinkId(null);
        setTransferId(null);
        setShowInspector(true);
        setCanvasOnly(false);
      },
    });
    instance.current = graph;
  }, [visible]);

  useLayoutEffect(() => {
    const graph = instance.current;
    if (!visible || !graph) return;
    graph.setModel(model);
    graph.update(view, route, linkId ? { id: linkId } : { id: selectedNode?.id },
      { full: mode === 'full', startingTransfer: trace.seed.transfer });
    if (enteredMode.current !== mode && view.visibleNodes.size) {
      enteredMode.current = mode;
      const camera = cameras.current.get(mode);
      if (mode !== 'focus' && camera) graph.restoreCamera(camera);
      else if (mode !== 'focus' && (mode !== 'full' || !graph.fit(0.84))) {
        if (startVisible) graph.frameTransfer(trace.seed.from, startingTransferVisible ? trace.seed.to : null);
        else graph.focus(model.start?.id);
      }
    }
    if (mode === 'focus' && focusedWallet.current !== selectedNode?.id) {
      focusedWallet.current = selectedNode?.id;
      graph.focus(selectedNode?.id);
    }
  }, [visible, model, view, route, linkId, selectedNode?.id, mode, trace.seed, startVisible, startingTransferVisible]);

  useLayoutEffect(() => () => {
    instance.current?.clear();
    instance.current = null;
    enteredMode.current = null;
  }, []);

  useLayoutEffect(() => {
    if (visible) instance.current?.setHopRegionsVisible(showHopRegions);
  }, [visible, showHopRegions]);

  function chooseTransfer(edge) {
    setLinkId(JSON.stringify([edge.from, edge.to]));
    setTransferId(edge.id);
  }

  function changeMode(next) {
    if (next === mode) return;
    const graph = instance.current;
    if (graph) cameras.current.set(mode, graph.camera());
    focusedWallet.current = null;
    setMode(next);
    setGroupOwner(null);
  }

  function goToStart() {
    instance.current?.frameTransfer(trace.seed.from, startingTransferVisible ? trace.seed.to : null);
  }

  function revealGroup(count) {
    setExpansions(previous => {
      const next = new Map(previous);
      if (count === 0) next.delete(group.owner);
      else next.set(group.owner, new Set([
        ...(previous.get(group.owner) ?? []),
        ...group.links.slice(0, count).map(link => link.id),
      ]));
      return next;
    });
  }

  function togglePin() {
    const graph = instance.current;
    if (!selectedNode || !graph || !view.visibleNodes.has(selectedNode.id)) return;
    graph.togglePin(selectedNode.id);
    setPinned(previous => {
      const next = new Set(previous);
      if (graph.pinned(selectedNode.id)) next.add(selectedNode.id);
      else next.delete(selectedNode.id);
      return next;
    });
  }

  useEffect(() => {
    function syncFullscreen() {
      const active = document.fullscreenElement === workspace.current;
      setNativeFullscreen(active);
      if (!active) fullscreenButton.current?.focus({ preventScroll: true });
    }
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  useEffect(() => {
    if (!expandedWorkspace) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    fullscreenButton.current?.focus({ preventScroll: true });
    return () => { document.body.style.overflow = previousOverflow; };
  }, [expandedWorkspace]);

  async function toggleFullscreen() {
    if (expandedWorkspace) {
      setExpandedWorkspace(false);
      return;
    }
    if (document.fullscreenElement === workspace.current) {
      await document.exitFullscreen();
      return;
    }
    try {
      if (!document.fullscreenEnabled || !workspace.current?.requestFullscreen) {
        setExpandedWorkspace(true);
        return;
      }
      await workspace.current.requestFullscreen();
    } catch {
      setExpandedWorkspace(true);
    }
  }

  function handleWorkspaceKeys(event) {
    if (nativeFullscreen && event.key === 'Escape') {
      event.preventDefault();
      void document.exitFullscreen().catch(() => {});
    }
    if (expandedWorkspace && event.key === 'Escape') {
      event.preventDefault();
      setExpandedWorkspace(false);
      fullscreenButton.current?.focus({ preventScroll: true });
    }
    if (!expandedWorkspace || event.key !== 'Tab') return;
    const controls = [...workspace.current.querySelectorAll('button:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')]
      .filter(element => element.getClientRects().length > 0);
    const first = controls[0];
    const last = controls.at(-1);
    if ((!event.shiftKey && document.activeElement === last) || (event.shiftKey && document.activeElement === first)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  const coverage = traceData && (traceData.status === 'COMPLETED'
    ? (traceData.edges?.length ? 'Advanced trace completed within the backend search limits.' : 'Advanced trace completed with no transfer records.')
    : traceData.status === 'PARTIAL' ? 'Advanced coverage is incomplete. The graph includes the records returned.'
      : traceData.status === 'SKIPPED' ? 'The backend skipped advanced tracing.'
        : 'The backend did not confirm complete advanced coverage.');

  return (
    <section ref={workspace} aria-label="Fund flow graph"
      role={expandedWorkspace ? 'dialog' : undefined} aria-modal={expandedWorkspace || undefined}
      onKeyDown={handleWorkspaceKeys}
      className={isExpanded ? 'fixed inset-0 z-[100] flex h-dvh w-full flex-col gap-3 overflow-auto bg-slate-950 p-3' : 'space-y-3'}>
      <div className="rounded-2xl border border-slate-800 bg-slate-900 px-4 py-3 text-xs text-slate-300">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h4 className="font-semibold text-white">Starting transaction</h4>
          <ExplorerLink chainId={primary.chainId} category="tx" value={trace.seed.txHash}>
            {trace.seed.txHash && short(trace.seed.txHash)}
          </ExplorerLink>
        </div>
        <p className="mt-1 break-all">
          {trace.seed.transfer
            ? <>{short(trace.seed.from)} → {short(trace.seed.to)} · {trace.seed.transfer.amount ?? 'Amount unavailable'} {trace.seed.transfer.asset}</>
            : trace.seed.candidates.length > 1
              ? <>{trace.seed.candidates.length} primary transfer records. The response does not identify one starting transfer.</>
              : <>The primary response does not establish a starting transfer.</>}
        </p>
        {trace.transactionProtocol && (
          <p className="mt-1">Contract called · {trace.transactionProtocol.name} · {entityName(trace.transactionProtocol)}</p>
        )}
        {coverage && <p className="mt-1">{coverage}</p>}
        {trace.excludedRecords > 0 && (
          <p className="mt-1">{trace.excludedRecords} record(s) could not be drawn because an endpoint was unavailable.</p>
        )}
      </div>

      <div className={`grid gap-3 ${isExpanded ? 'min-h-[360px] flex-1 grid-rows-[minmax(0,1fr)]' : ''} ${inspectorVisible ? 'xl:grid-cols-3' : ''}`}>
        <div className={`flex min-h-0 min-w-0 flex-col rounded-2xl border border-slate-800 bg-slate-900 p-3 ${inspectorVisible ? 'xl:col-span-2' : ''}`}>
          <div className="flex flex-wrap items-center gap-2 pb-3">
            <label className="sr-only" htmlFor="fund-flow-view">Graph view</label>
            <select id="fund-flow-view" className={buttonStyle} value={mode} onChange={event => changeMode(event.target.value)}>
              <option value="overview">Overview</option>
              <option value="full">Full Network</option>
              <option value="focus" disabled={!selectedNode}>Focus wallet</option>
            </select>
            <label className="sr-only" htmlFor="fund-flow-asset">Filter assets</label>
            <select id="fund-flow-asset" className={buttonStyle} value={token} onChange={event => setToken(event.target.value)}>
              <option value="">All assets</option>
              {[...assets].map(([id, name]) => <option key={id} value={id}>{name}{id.startsWith('0x') ? ' · ' + short(id) : ''}</option>)}
            </select>
            <button type="button" className={buttonStyle} disabled={!startVisible} onClick={goToStart}>Go to Start</button>
            <button type="button" className={buttonStyle} onClick={() => instance.current?.fit()}>Fit All</button>
            <button type="button" className={buttonStyle} aria-pressed={showHopRegions}
              onClick={() => setShowHopRegions(current => !current)}>Hop Regions</button>
            <button ref={fullscreenButton} type="button" className={buttonStyle} onClick={toggleFullscreen}>
              {nativeFullscreen ? 'Exit fullscreen' : expandedWorkspace ? 'Exit expanded workspace' : 'Fullscreen'}
            </button>
            <button type="button" className={buttonStyle} aria-pressed={canvasOnly} onClick={() => setCanvasOnly(active => !active)}>
              Canvas Only
            </button>
            <button type="button" className={buttonStyle} aria-expanded={inspectorVisible} disabled={canvasOnly}
              onClick={() => setShowInspector(active => !active)}>
              {inspectorVisible ? 'Hide inspector' : 'Show inspector'}
            </button>
            <button type="button" className={buttonStyle} aria-label="Zoom out" onClick={() => instance.current?.zoom(0.8)}>−</button>
            <button type="button" className={buttonStyle} aria-label="Zoom in" onClick={() => instance.current?.zoom(1.25)}>+</button>
          </div>
          <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
            <div ref={canvas} className={`w-full [&_.vis-tooltip]:border-slate-600 [&_.vis-tooltip]:bg-slate-900 [&_.vis-tooltip]:text-slate-100 ${isExpanded ? 'absolute inset-0 h-full' : canvasOnly ? 'h-[65vh] min-h-[360px]' : 'h-[360px] sm:h-[480px]'}`}
              role="region" aria-label="Interactive transaction graph canvas" />
            {view.visibleTransfers === 0 && (
              <p className="pointer-events-none absolute inset-x-3 bottom-4 text-center text-xs text-slate-400">
                {trace.edges.length ? 'No transfer records in this view.' : 'No transfer records are available.'}
              </p>
            )}
          </div>
          <p className="pt-2 text-xs text-slate-400">
            {view.visibleNodes.size} / {trace.nodes.length} addresses · {view.visibleTransfers} / {trace.edges.length} transfer records
            {view.grouped > 0 && ` · ${view.grouped} outside this view`}
            {view.filtered > 0 && ` · ${view.filtered} filtered by asset`}
            {mode === 'full' && ' · Pan or zoom to explore connections'}
          </p>
        </div>

        {inspectorVisible && <aside aria-label="Wallet inspector" className="min-h-0 min-w-0 space-y-4 overflow-auto rounded-2xl border border-slate-800 bg-slate-900 p-4">

          <h5 className="flex items-center gap-2 text-sm font-semibold text-white">
            <GitBranch className="h-4 w-4 text-cyan-400" aria-hidden="true" /> Wallet Inspector
          </h5>
          {trace.nodes.length > 0 && (
            <label className="block space-y-1 text-xs text-slate-300">
              <span>Inspect wallet</span>
              <select className={buttonStyle + ' w-full font-mono'} value={selectedNode?.id ?? ''} onChange={event => {
                setNodeId(event.target.value);
                setLinkId(null);
                setTransferId(null);
                setCopyStatus('');
              }}>
                {!selectedNode && <option value="" disabled>Select an address</option>}
                {model.nodes.map(node => <option key={node.id} value={node.id}>{node.protocolName ? node.protocolName + " · " + short(node.address) : node.address}</option>)}
              </select>
            </label>
          )}
          {selectedNode && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={buttonStyle} onClick={() => {
                if (mode === 'focus') instance.current?.focus(selectedNode.id);
                else changeMode('focus');
              }}>Focus wallet</button>
              <button type="button" className={buttonStyle} onClick={togglePin} disabled={!view.visibleNodes.has(selectedNode.id)}>
                {pinned.has(selectedNode.id) ? 'Unpin wallet' : 'Pin wallet'}
              </button>
              <button type="button" className={buttonStyle} onClick={() => instance.current?.arrange()}>Arrange unpinned</button>
            </div>
          )}
          {view.groups.size > 0 && (
            <label className="block space-y-1 text-xs text-slate-300">
              <span>Branch group</span>
              <select className={buttonStyle + ' w-full'} value={group?.owner ?? ''} onChange={event => setGroupOwner(event.target.value)}>
                <option value="">Choose a branch group</option>
                {[...view.groups.values()].map(item => (
                  <option key={item.owner} value={item.owner}>
                    {short(item.owner)} · {item.links.length} hidden connections
                  </option>
                ))}
              </select>
            </label>
          )}
          {group && (
            <section aria-label="Loaded branches" className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300">
              <p>{group.wallets} linked addresses · {group.transfers} hidden transfer records</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonStyle} disabled={!group.links.length} onClick={() => revealGroup(10)}>Expand next batch</button>
                <button type="button" className={buttonStyle} disabled={!group.links.length} onClick={() => revealGroup(group.links.length)}>Expand all in group</button>
                <button type="button" className={buttonStyle} disabled={!group.expanded} onClick={() => revealGroup(0)}>Collapse group</button>
              </div>
              {group.links.slice(0, 10).map(link => (
                <button type="button" key={link.id} className="block break-all text-left text-cyan-300 hover:underline"
                  onClick={() => { setLinkId(link.id); setTransferId(null); }}>
                  {short(link.from)} → {short(link.to)} · {linkLabel(link)}
                </button>
              ))}
            </section>
          )}
          {selectedNode && (
            <>
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300">
                <h6 className="font-semibold text-white">{selectedNode.protocolName || entityName(selectedNode)}</h6>
                <p>{selectedNode.protocolName && entityName(selectedNode) + ' · '}
                  {chainNames[primary.chainId] || 'Chain ' + primary.chainId} · {hopLabel(selectedNode)}</p>
                <p className="break-all font-mono text-cyan-300">{selectedNode.address}</p>
                <div className="flex flex-wrap items-center gap-3">
                  <ExplorerLink chainId={primary.chainId} category="address" value={selectedNode.id}>View address</ExplorerLink>
                  <button type="button" className="flex items-center gap-1 hover:text-white" onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(selectedNode.address);
                      setCopyStatus('Address copied');
                    } catch {
                      setCopyStatus('Could not copy address');
                    }
                  }}><Copy className="h-3 w-3" aria-hidden="true" /> Copy</button>
                  <span role="status">{copyStatus}</span>
                </div>
              </div>
              <Transfers title="Outgoing transfers" icon={ArrowUpRight} records={outgoing} activeId={transferId} choose={chooseTransfer} />
              <Transfers title="Incoming transfers" icon={ArrowDownLeft} records={incoming} activeId={transferId} choose={chooseTransfer} />
            </>
          )}
          {selectedLink && (
            <>
              <Transfers title="Connection records" icon={GitBranch} records={selectedRecords} activeId={transferId} choose={chooseTransfer} />
              {connectionProtocols.length > 0 && (
                <section aria-label="Connection protocol associations" className="space-y-2 text-xs text-slate-300">
                  <ProtocolDetails protocols={connectionProtocols} chainId={primary.chainId} />
                </section>
              )}
            </>
          )}
          {selectedTransfer && (
            <div className="space-y-1 rounded-xl border border-cyan-500/30 p-3 text-xs text-slate-300">
              <h6 className="font-semibold text-cyan-300">Selected transfer</h6>
              <p>Observed transfer · {chainNames[primary.chainId] || 'Chain ' + primary.chainId}</p>
              <p className="break-all font-mono">{selectedTransfer.hash}</p>
              <ExplorerLink chainId={primary.chainId} category="tx" value={selectedTransfer.hash}>View transaction</ExplorerLink>
              <p className="break-all">From {selectedTransfer.record.from}</p>
              <p className="break-all">To {selectedTransfer.record.to}</p>
              <p>{selectedTransfer.amount ?? 'Amount unavailable'} {selectedTransfer.asset}</p>
              {selectedTransfer.record.rawAmount != null && <p className="break-all">Raw amount {selectedTransfer.record.rawAmount}</p>}
              {selectedTransfer.contractAddress && <p className="break-all">Token {selectedTransfer.contractAddress}</p>}
              {selectedTransfer.protocols.length > 0 && (
                <section aria-label="Transfer protocol associations" className="space-y-2 pt-2">
                  <ProtocolDetails protocols={selectedTransfer.protocols} chainId={primary.chainId} />
                </section>
              )}
            </div>
          )}
          {limitations && <p className="text-xs text-slate-400">{limitations}</p>}
        </aside>}
      </div>
    </section>
  );
}
