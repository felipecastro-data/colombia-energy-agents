import type { ReactNode } from "react";
import { ownerId, type EventRow, type GraphNode } from "../api";
import { STATUS_STYLE } from "./nodes";

type Props = { node: GraphNode | null; events: EventRow[] };

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-0.5 text-xs">
      <span className="text-slate-500">{k}</span>
      <span className="text-right font-mono text-slate-200">{v}</span>
    </div>
  );
}

function Json({ title, value }: { title: string; value: unknown }) {
  return (
    <div className="mt-4">
      <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{title}</h3>
      <pre className="max-h-72 overflow-auto rounded-md bg-slate-900 p-2 text-[11px] leading-snug whitespace-pre-wrap break-all text-slate-300">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

export function Inspector({ node, events }: Props) {
  if (!node) {
    return (
      <aside className="h-full border-l border-slate-800 bg-slate-950 p-4 text-xs text-slate-500">
        Click a node to inspect it.
      </aside>
    );
  }

  // Events that belong to this node: its own tool calls, or everything the agent did.
  const related =
    node.kind === "tool"
      ? events.filter((e) => `${ownerId(e)}:${e.tool_name}` === node.id)
      : events.filter((e) => ownerId(e) === node.id);
  const last = related[related.length - 1];
  const s = STATUS_STYLE[node.status] ?? STATUS_STYLE.idle;

  return (
    <aside className="h-full min-h-0 overflow-y-auto border-l border-slate-800 bg-slate-950 p-4">
      <div className="text-[10px] uppercase tracking-wider text-slate-500">{node.kind}</div>
      <h2 className="truncate text-base font-semibold text-slate-100">{node.label}</h2>
      <div className={`mb-3 text-xs ${s.text}`}>{node.status}</div>

      <div className="border-t border-slate-800 pt-2">
        <Row k="node id" v={<span className="break-all">{node.id}</span>} />
        {node.kind === "tool" ? (
          <>
            <Row k="calls" v={node.calls} />
            <Row k="errors" v={node.errors} />
            <Row k="denied" v={node.denied} />
            <Row k="total time" v={secs(node.total_ms)} />
            <Row k="avg / call" v={node.calls ? secs(node.total_ms / node.calls) : "–"} />
          </>
        ) : (
          <>
            <Row k="tool calls" v={node.tool_calls} />
            {node.started_at && node.ended_at && (
              <Row k="duration" v={secs((node.ended_at - node.started_at) * 1000)} />
            )}
          </>
        )}
        <Row k="events" v={related.length} />
      </div>

      {node.kind === "tool" && node.last_input !== undefined && (
        <Json title="Last input" value={node.last_input} />
      )}
      {last && <Json title={`Raw payload · ${last.event} #${last.id}`} value={last.payload} />}
    </aside>
  );
}
