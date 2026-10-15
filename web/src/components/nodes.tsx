import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { ReactNode } from "react";
import type { AgentNode as Agent, Status, ToolNode as Tool } from "../api";
import type { FlowNode } from "../layout";

export const STATUS_STYLE: Record<Status, { dot: string; ring: string; text: string }> = {
  idle: { dot: "bg-slate-500", ring: "border-slate-600", text: "text-slate-400" },
  running: { dot: "bg-sky-400", ring: "border-sky-400", text: "text-sky-300" },
  waiting: { dot: "bg-amber-400", ring: "border-amber-400", text: "text-amber-300" },
  done: { dot: "bg-emerald-400", ring: "border-emerald-500/70", text: "text-emerald-300" },
  error: { dot: "bg-rose-500", ring: "border-rose-500", text: "text-rose-300" },
  denied: { dot: "bg-orange-500", ring: "border-orange-500", text: "text-orange-300" },
};

function Shell({
  status,
  selected,
  children,
}: {
  status: Status;
  selected: boolean;
  children: ReactNode;
}) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.idle;
  return (
    <div
      className={[
        "h-full w-full rounded-xl border-2 bg-slate-900/95 px-3 py-2 shadow-lg",
        s.ring,
        status === "running" || status === "waiting" ? "node-pulse" : "",
        selected ? "outline-2 outline-offset-2 outline-white/70" : "",
      ].join(" ")}
    >
      <Handle type="target" position={Position.Left} className="bg-slate-500! border-0!" />
      {children}
      <Handle type="source" position={Position.Right} className="bg-slate-500! border-0!" />
    </div>
  );
}

function StatusPill({ status }: { status: Status }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.idle;
  return (
    <span className={`flex items-center gap-1 text-[10px] uppercase tracking-wide ${s.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {status}
    </span>
  );
}

export function AgentNodeView({ data, selected }: NodeProps<FlowNode>) {
  const n = data.node as Agent;
  const isMain = n.id === "main";
  return (
    <Shell status={n.status} selected={selected}>
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-violet-300/80">
          {isMain ? "orchestrator" : "subagent"}
        </span>
        <StatusPill status={n.status} />
      </div>
      <div className="mt-1 truncate text-sm font-semibold text-slate-100">{n.label}</div>
      <div className="text-[11px] text-slate-400">{n.tool_calls} tool calls</div>
    </Shell>
  );
}

export function ToolNodeView({ data, selected }: NodeProps<FlowNode>) {
  const n = data.node as Tool;
  return (
    <Shell status={n.status} selected={selected}>
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-slate-500">tool</span>
        <StatusPill status={n.status} />
      </div>
      <div className="mt-1 truncate font-mono text-sm text-slate-100" title={n.label}>
        {n.label}
      </div>
      <div className="flex gap-2 text-[11px] text-slate-400">
        <span>{n.calls} calls</span>
        {n.errors > 0 && <span className="text-rose-400">{n.errors} err</span>}
        {n.denied > 0 && <span className="text-orange-400">{n.denied} denied</span>}
        <span className="ml-auto">{(n.total_ms / 1000).toFixed(1)}s</span>
      </div>
    </Shell>
  );
}

export const nodeTypes = { agent: AgentNodeView, tool: ToolNodeView };
