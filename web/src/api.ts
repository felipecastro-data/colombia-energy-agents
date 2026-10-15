// Types and fetchers for server/event_server.py.

export const API = import.meta.env.VITE_EVENT_SERVER ?? "http://127.0.0.1:4000";

export type Session = {
  session_id: string;
  events: number;
  subagents: number;
  started_at: number;
  last_event_at: number;
};

export type EventRow = {
  id: number;
  received_at: number;
  session_id: string;
  event: string;
  agent_id: string | null;
  agent_type: string | null;
  tool_name: string | null;
  tool_use_id: string | null;
  payload: Record<string, unknown>;
};

export type Status = "idle" | "running" | "waiting" | "done" | "error" | "denied";

export type AgentNode = {
  id: string;
  kind: "agent";
  label: string;
  status: Status;
  tool_calls: number;
  started_at?: number;
  ended_at?: number;
};

export type ToolNode = {
  id: string;
  kind: "tool";
  label: string;
  status: Status;
  calls: number;
  errors: number;
  denied: number;
  total_ms: number;
  last_input?: unknown;
};

export type GraphNode = AgentNode | ToolNode;

export type GraphEdge = {
  source: string;
  target: string;
  kind: "delegates" | "uses";
  count?: number;
};

export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };

export type Tokens = { input: number; output: number; cache_read: number; cache_write: number };

export type AgentMetrics = {
  id: string;
  label: string;
  status: Status;
  model: string | null;
  duration_s: number;
  tool_calls: number;
  tool_ms: number;
  errors: number;
  denied: number;
  messages: number | null;
  tokens: Tokens | null;
};

export type ToolMetrics = {
  id: string;
  label: string;
  agent: string;
  calls: number;
  errors: number;
  denied: number;
  total_ms: number;
};

export type Metrics = {
  session: {
    started_at: number;
    duration_s: number;
    events: number;
    subagents: number;
    tool_calls: number;
    errors: number;
    denied: number;
    tokens: Tokens;
    api_equivalent_usd: number | null;
  };
  agents: AgentMetrics[];
  tools: ToolMetrics[];
};

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

export const fetchSessions = () => get<Session[]>("/sessions");
export const fetchGraph = (id: string) => get<Graph>(`/sessions/${encodeURIComponent(id)}/graph`);
export const fetchMetrics = (id: string) =>
  get<Metrics>(`/sessions/${encodeURIComponent(id)}/metrics`);
export const fetchEvents = (id: string) =>
  get<EventRow[]>(`/events?session=${encodeURIComponent(id)}&limit=5000`);

// --- Workflows (phase 5) ---

export type AgentDef = { name: string; description: string; model: string; tools: string[] };

export type Step = {
  id: string;
  agent: string;
  instruction: string;
  depends_on: string[];
  position: { x: number; y: number };
};

export type Workflow = {
  name: string;
  title: string;
  model: "haiku" | "sonnet" | "opus";
  steps: Step[];
};

export type WorkflowSummary = { name: string; title: string; steps: number; model: string };

export type Run = {
  id: string;
  workflow: string;
  title: string;
  session_id: string;
  status: "running" | "done" | "failed" | "stopped" | "unknown";
  started_at: number;
  ended_at: number | null;
  exit_code: number | null;
};

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `${path}: HTTP ${res.status}`);
  return data as T;
}

export const fetchAgents = () => get<AgentDef[]>("/agents");
export const fetchWorkflows = () => get<WorkflowSummary[]>("/workflows");
export const fetchWorkflow = (name: string) => get<Workflow>(`/workflows/${name}`);
export const saveWorkflow = (wf: Workflow) => send<Workflow>("PUT", `/workflows/${wf.name}`, wf);
export const fetchRuns = () => get<Run[]>("/runs");
export const startRun = (workflow: string) => send<Run>("POST", "/runs", { workflow });
export const stopRun = (id: string) => send<{ ok: boolean }>("POST", `/runs/${id}/stop`, {});

// Node id the server gives the agent that owns an event ("main" = orchestrator).
export const ownerId = (e: EventRow) => e.agent_id ?? "main";
