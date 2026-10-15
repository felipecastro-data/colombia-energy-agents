import { useCallback, useEffect, useMemo, useState } from "react";
import { API } from "./api";
import { EventLog } from "./components/EventLog";
import { GraphCanvas } from "./components/GraphCanvas";
import { Inspector } from "./components/Inspector";
import { MetricsView } from "./components/MetricsView";
import { SessionList } from "./components/SessionList";
import { WorkflowView } from "./components/WorkflowView";
import { useLive } from "./useLive";

type Tab = "graph" | "metrics" | "workflows";
const TABS: { id: Tab; label: string }[] = [
  { id: "graph", label: "Graph" },
  { id: "metrics", label: "Metrics" },
  { id: "workflows", label: "Workflows" },
];

export function App() {
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [tab, setTab] = useState<Tab>("graph");

  const selectSession = useCallback((id: string) => {
    setSelected(id);
    setSelectedNode(null);
  }, []);

  // In follow mode, jump to any session that starts while the dashboard is open.
  const onNewSession = useCallback(
    (id: string) => {
      if (follow) selectSession(id);
    },
    [follow, selectSession],
  );

  const { sessions, graph, events, connected, error } = useLive(selected, onNewSession);

  // Default to the newest session once the list arrives.
  useEffect(() => {
    if (!selected && sessions.length) selectSession(sessions[0].session_id);
  }, [selected, sessions, selectSession]);

  const node = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNode) ?? null,
    [graph, selectedNode],
  );
  const agentLabels = useMemo(
    () =>
      new Map(
        (graph?.nodes ?? []).filter((n) => n.kind === "agent").map((n) => [n.id, n.label]),
      ),
    [graph],
  );

  // A started workflow run: open its session on the live graph.
  const openSession = useCallback(
    (id: string) => {
      selectSession(id);
      setTab("graph");
    },
    [selectSession],
  );

  const wide = tab !== "graph"; // metrics and workflows use the full width

  return (
    <div className="grid h-full grid-cols-[240px_minmax(0,1fr)_320px] grid-rows-[44px_1fr_220px]">
      <header className="col-span-3 flex items-center gap-3 border-b border-slate-800 bg-slate-950 px-4">
        <span className="text-sm font-semibold tracking-wide text-slate-100">Agent Graph</span>
        <span className="text-xs text-slate-500">Colombia Energy Agents</span>
        <nav className="ml-4 flex gap-1" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`rounded-md px-3 py-1 text-xs ${
                tab === t.id ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-slate-400">
          <span
            className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "bg-rose-500"}`}
          />
          {connected ? "live" : "disconnected"} · {API.replace(/^https?:\/\//, "")}
        </span>
      </header>

      <div className="row-span-2 min-h-0 min-w-0">
        <SessionList
          sessions={sessions}
          selected={selected}
          onSelect={selectSession}
          follow={follow}
          onFollowChange={setFollow}
        />
      </div>

      <main
        className={`relative min-h-0 min-w-0 bg-slate-950 ${wide ? "col-span-2 row-span-2" : ""}`}
      >
        {error ? (
          <div className="p-6 text-sm text-rose-300">
            {error}
            <div className="mt-2 text-slate-400">
              Start it with <code className="text-slate-200">python3 server/event_server.py</code>
            </div>
          </div>
        ) : tab === "graph" ? (
          <GraphCanvas graph={graph} selectedNode={selectedNode} onSelectNode={setSelectedNode} />
        ) : tab === "metrics" ? (
          <MetricsView session={selected} eventCount={events.length} />
        ) : (
          <WorkflowView onOpenSession={openSession} />
        )}
      </main>

      {!wide && (
        <>
          <div className="row-span-2 min-h-0 min-w-0">
            <Inspector node={node} events={events} />
          </div>
          <EventLog events={events} agentLabels={agentLabels} onSelectNode={setSelectedNode} />
        </>
      )}
    </div>
  );
}
