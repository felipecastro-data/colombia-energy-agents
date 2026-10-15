import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  fetchAgents,
  fetchRuns,
  fetchWorkflow,
  fetchWorkflows,
  saveWorkflow,
  startRun,
  stopRun,
  type AgentDef,
  type Run,
  type Step,
  type Workflow,
  type WorkflowSummary,
} from "../api";

type Props = { onOpenSession: (sessionId: string) => void };

type StepNode = Node<{ step: Step; agent?: AgentDef }>;

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MODELS: Workflow["model"][] = ["haiku", "sonnet", "opus"];

const RUN_STYLE: Record<Run["status"], string> = {
  running: "text-sky-300",
  done: "text-emerald-300",
  failed: "text-rose-300",
  stopped: "text-orange-300",
  unknown: "text-slate-400",
};

function StepNodeView({ data, selected }: NodeProps<StepNode>) {
  const { step, agent } = data;
  return (
    <div
      className={[
        "w-56 rounded-xl border-2 bg-slate-900/95 px-3 py-2 shadow-lg",
        agent ? "border-violet-400/70" : "border-rose-500",
        selected ? "outline-2 outline-offset-2 outline-white/70" : "",
      ].join(" ")}
    >
      <Handle type="target" position={Position.Left} className="h-3! w-3! border-0! bg-slate-400!" />
      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] text-slate-500">{step.id}</span>
        <span className="text-[10px] text-slate-500">{agent?.model ?? "unknown agent"}</span>
      </div>
      <div className="mt-0.5 text-sm font-semibold text-slate-100">{step.agent}</div>
      <div className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-400">{step.instruction}</div>
      <Handle type="source" position={Position.Right} className="h-3! w-3! border-0! bg-slate-400!" />
    </div>
  );
}

const nodeTypes = { step: StepNodeView };

const ago = (t: number) => {
  const s = Date.now() / 1000 - t;
  return s < 60 ? `${Math.round(s)}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : new Date(t * 1000).toLocaleString();
};

function Builder({ onOpenSession }: Props) {
  const [agents, setAgents] = useState<AgentDef[]>([]);
  const [list, setList] = useState<WorkflowSummary[]>([]);
  const [wf, setWf] = useState<Workflow | null>(null);
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [message, setMessage] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = (e: unknown) => setMessage({ kind: "error", text: (e as Error).message });

  useEffect(() => {
    fetchAgents().then(setAgents).catch(fail);
    fetchWorkflows()
      .then((l) => {
        setList(l);
        if (l.length) return fetchWorkflow(l[0].name).then(setWf);
      })
      .catch(fail);
  }, []);

  // Poll run history; quick while something runs.
  const active = runs.find((r) => r.status === "running");
  useEffect(() => {
    let alive = true;
    const tick = () => fetchRuns().then((r) => alive && setRuns(r)).catch(() => {});
    tick();
    const id = window.setInterval(tick, active ? 2000 : 8000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [active?.id]);

  const agentByName = useMemo(() => new Map(agents.map((a) => [a.name, a])), [agents]);

  const update = useCallback((fn: (w: Workflow) => Workflow) => {
    setWf((w) => (w ? fn(w) : w));
    setDirty(true);
    setMessage(null);
  }, []);

  const updateStep = (id: string, patch: Partial<Step>) =>
    update((w) => ({ ...w, steps: w.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));

  const renameStep = (oldId: string, newId: string) => {
    update((w) => ({
      ...w,
      steps: w.steps.map((s) => ({
        ...s,
        id: s.id === oldId ? newId : s.id,
        depends_on: s.depends_on.map((d) => (d === oldId ? newId : d)),
      })),
    }));
    setSelected(newId);
  };

  const removeSteps = (ids: string[]) =>
    update((w) => ({
      ...w,
      steps: w.steps
        .filter((s) => !ids.includes(s.id))
        .map((s) => ({ ...s, depends_on: s.depends_on.filter((d) => !ids.includes(d)) })),
    }));

  const addStep = (agent: string) => {
    if (!wf) return;
    let n = 1;
    while (wf.steps.some((s) => s.id === `${agent}-${n}`)) n++;
    const maxX = Math.max(-260, ...wf.steps.map((s) => s.position.x));
    const step: Step = {
      id: `${agent}-${n}`,
      agent,
      instruction: "",
      depends_on: [],
      position: { x: maxX + 280, y: 80 },
    };
    update((w) => ({ ...w, steps: [...w.steps, step] }));
    setSelected(step.id);
  };

  const newWorkflow = () => {
    let n = 1;
    while (list.some((l) => l.name === `workflow-${n}`)) n++;
    setWf({ name: `workflow-${n}`, title: `New workflow ${n}`, model: "haiku", steps: [] });
    setDirty(true);
    setSelected(null);
  };

  const open = async (name: string) => {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    try {
      setWf(await fetchWorkflow(name));
      setDirty(false);
      setSelected(null);
      setMessage(null);
    } catch (e) {
      fail(e);
    }
  };

  const save = async (): Promise<boolean> => {
    if (!wf) return false;
    try {
      const saved = await saveWorkflow(wf);
      setWf(saved);
      setDirty(false);
      setList(await fetchWorkflows());
      setMessage({ kind: "info", text: `Saved workflows/${saved.name}.json` });
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  };

  const run = async () => {
    if (!wf) return;
    setBusy(true);
    try {
      if (dirty && !(await save())) return;
      const r = await startRun(wf.name);
      setRuns(await fetchRuns());
      onOpenSession(r.session_id);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  // React Flow wiring
  const nodes: StepNode[] = useMemo(
    () =>
      (wf?.steps ?? []).map((s) => ({
        id: s.id,
        type: "step",
        position: s.position,
        data: { step: s, agent: agentByName.get(s.agent) },
        selected: s.id === selected,
      })),
    [wf, agentByName, selected],
  );
  const edges: Edge[] = useMemo(
    () =>
      (wf?.steps ?? []).flatMap((s) =>
        s.depends_on.map((d) => ({
          id: `${d}->${s.id}`,
          source: d,
          target: s.id,
          style: { stroke: "#a78bfa", strokeWidth: 2 },
          markerEnd: { type: MarkerType.ArrowClosed, color: "#a78bfa" },
          animated: active?.workflow === wf?.name,
        })),
      ),
    [wf, active],
  );

  const onNodesChange = (changes: NodeChange<StepNode>[]) => {
    const moved = changes.filter((c) => c.type === "position" && c.position);
    if (moved.length) {
      const next = applyNodeChanges(moved, nodes);
      const pos = new Map(next.map((n) => [n.id, n.position]));
      update((w) => ({ ...w, steps: w.steps.map((s) => ({ ...s, position: pos.get(s.id) ?? s.position })) }));
    }
  };

  const onConnect = (c: Connection) => {
    if (!c.source || !c.target || c.source === c.target) return;
    update((w) => ({
      ...w,
      steps: w.steps.map((s) =>
        s.id === c.target && !s.depends_on.includes(c.source)
          ? { ...s, depends_on: [...s.depends_on, c.source] }
          : s,
      ),
    }));
  };

  const onEdgesDelete = (deleted: Edge[]) =>
    update((w) => ({
      ...w,
      steps: w.steps.map((s) => ({
        ...s,
        depends_on: s.depends_on.filter((d) => !deleted.some((e) => e.source === d && e.target === s.id)),
      })),
    }));

  const step = wf?.steps.find((s) => s.id === selected) ?? null;
  const [idDraft, setIdDraft] = useState("");
  useEffect(() => setIdDraft(step?.id ?? ""), [step?.id]);

  const input =
    "rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500";
  const button =
    "rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-950 px-3 py-2">
        <select className={input} value={wf?.name ?? ""} onChange={(e) => open(e.target.value)}>
          {wf && !list.some((l) => l.name === wf.name) && <option value={wf.name}>{wf.name} (unsaved)</option>}
          {list.map((l) => (
            <option key={l.name} value={l.name}>
              {l.title}
            </option>
          ))}
        </select>
        <button className={button} onClick={newWorkflow}>
          New
        </button>
        {wf && (
          <>
            <input
              className={`${input} w-56`}
              value={wf.title}
              onChange={(e) => update((w) => ({ ...w, title: e.target.value }))}
              aria-label="Workflow title"
            />
            <label className="flex items-center gap-1 text-[11px] text-slate-400">
              orchestrator
              <select
                className={input}
                value={wf.model}
                onChange={(e) => update((w) => ({ ...w, model: e.target.value as Workflow["model"] }))}
              >
                {MODELS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            <select
              className={input}
              value=""
              onChange={(e) => e.target.value && addStep(e.target.value)}
              aria-label="Add step"
            >
              <option value="">+ Add step…</option>
              {agents.map((a) => (
                <option key={a.name} value={a.name}>
                  {a.name} ({a.model})
                </option>
              ))}
            </select>
            <button className={button} onClick={save} disabled={!dirty}>
              Save
            </button>
            <button
              className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
              onClick={run}
              disabled={busy || !!active || !wf.steps.length}
              title={active ? "A workflow is already running" : "Save and run with claude -p"}
            >
              ▶ Run
            </button>
          </>
        )}
        {active && (
          <span className="ml-auto flex items-center gap-2 text-xs text-sky-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-sky-400" />
            running {active.title}
            <button className={button} onClick={() => onOpenSession(active.session_id)}>
              Watch
            </button>
            <button className={button} onClick={() => stopRun(active.id).catch(fail)}>
              Stop
            </button>
          </span>
        )}
      </div>
      {message && (
        <div
          className={`border-b border-slate-800 px-3 py-1.5 text-xs ${message.kind === "error" ? "text-rose-300" : "text-emerald-300"}`}
        >
          {message.text}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* Canvas */}
        <div className="relative min-w-0 flex-1">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            colorMode="dark"
            onNodesChange={onNodesChange}
            onConnect={onConnect}
            onEdgesDelete={onEdgesDelete}
            onNodesDelete={(ns) => removeSteps(ns.map((n) => n.id))}
            onNodeClick={(_, n) => setSelected(n.id)}
            onPaneClick={() => setSelected(null)}
            deleteKeyCode={["Backspace", "Delete"]}
            fitView
            fitViewOptions={{ padding: 0.3, maxZoom: 1.1 }}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#1e293b" />
            <Controls showInteractive={false} />
          </ReactFlow>
          {wf && !wf.steps.length && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-500">
              Add a step from the toolbar, then drag from a step's right handle to another to connect them.
            </div>
          )}
        </div>

        {/* Side panel: step editor or run history */}
        <aside className="w-80 shrink-0 overflow-y-auto border-l border-slate-800 bg-slate-950 p-4">
          {step ? (
            <div className="space-y-3">
              <div className="text-[10px] uppercase tracking-wider text-slate-500">step</div>
              <label className="block text-[11px] text-slate-400">
                id
                <input
                  className={`${input} mt-1 w-full font-mono`}
                  value={idDraft}
                  onChange={(e) => setIdDraft(e.target.value)}
                  onBlur={() => {
                    if (idDraft === step.id) return;
                    if (!NAME_RE.test(idDraft) || wf!.steps.some((s) => s.id === idDraft)) {
                      setMessage({ kind: "error", text: "Step id must be unique: lowercase letters, digits, dashes." });
                      setIdDraft(step.id);
                    } else renameStep(step.id, idDraft);
                  }}
                />
              </label>
              <label className="block text-[11px] text-slate-400">
                agent
                <select
                  className={`${input} mt-1 w-full`}
                  value={step.agent}
                  onChange={(e) => updateStep(step.id, { agent: e.target.value })}
                >
                  {agents.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name} ({a.model})
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-[11px] leading-snug text-slate-500">{agentByName.get(step.agent)?.description}</p>
              <label className="block text-[11px] text-slate-400">
                instruction
                <textarea
                  className={`${input} mt-1 h-40 w-full resize-y leading-snug`}
                  value={step.instruction}
                  placeholder="What this step should do…"
                  onChange={(e) => updateStep(step.id, { instruction: e.target.value })}
                />
              </label>
              <div className="text-[11px] text-slate-400">
                runs after:{" "}
                <span className="font-mono text-slate-200">{step.depends_on.join(", ") || "nothing (starts first)"}</span>
              </div>
              <button className={`${button} text-rose-300`} onClick={() => removeSteps([step.id])}>
                Delete step
              </button>
            </div>
          ) : (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">How it works</h3>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                Each box is a step done by one of your subagents. Drag between handles to make a step wait for
                another; steps with no path between them may run in parallel. <b>Run</b> saves the workflow and
                starts <code className="text-slate-200">claude -p</code> on your Claude login, then opens the
                live graph.
              </p>
              <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-slate-400">Recent runs</h3>
              <ul className="mt-2 space-y-1">
                {runs.length === 0 && <li className="text-[11px] text-slate-500">No runs yet.</li>}
                {runs.map((r) => (
                  <li key={r.id}>
                    <button
                      className="w-full rounded-md px-2 py-1.5 text-left hover:bg-slate-900"
                      onClick={() => onOpenSession(r.session_id)}
                    >
                      <div className="flex justify-between text-xs">
                        <span className="truncate text-slate-200">{r.title}</span>
                        <span className={RUN_STYLE[r.status]}>{r.status}</span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {ago(r.started_at)}
                        {r.ended_at && ` · ${Math.round(r.ended_at - r.started_at)}s`}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

export function WorkflowView(props: Props) {
  return (
    <ReactFlowProvider>
      <Builder {...props} />
    </ReactFlowProvider>
  );
}
