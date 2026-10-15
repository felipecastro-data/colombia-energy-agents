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

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

export const fetchSessions = () => get<Session[]>("/sessions");
export const fetchGraph = (id: string) => get<Graph>(`/sessions/${encodeURIComponent(id)}/graph`);
export const fetchEvents = (id: string) =>
  get<EventRow[]>(`/events?session=${encodeURIComponent(id)}&limit=5000`);

// Node id the server gives the agent that owns an event ("main" = orchestrator).
export const ownerId = (e: EventRow) => e.agent_id ?? "main";
