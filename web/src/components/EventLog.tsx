import { useLayoutEffect, useRef } from "react";
import { ownerId, type EventRow } from "../api";

type Props = {
  events: EventRow[];
  agentLabels: Map<string, string>;
  onSelectNode: (id: string) => void;
};

const EVENT_COLOR: Record<string, string> = {
  PreToolUse: "text-sky-300",
  PostToolUse: "text-emerald-300",
  PostToolUseFailure: "text-rose-400",
  PermissionRequest: "text-amber-300",
  PermissionDenied: "text-orange-400",
  SubagentStart: "text-violet-300",
  SubagentStop: "text-violet-300",
};

const time = (t: number) =>
  new Date(t * 1000).toLocaleTimeString(undefined, { hour12: false }) +
  "." +
  String(Math.floor((t % 1) * 1000)).padStart(3, "0");

/** One-line summary of what an event is about. */
function summary(e: EventRow): string {
  const p = e.payload as Record<string, unknown>;
  const input = p.tool_input as Record<string, unknown> | undefined;
  if (input) {
    const v = input.description ?? input.command ?? input.file_path ?? input.prompt ?? input.pattern;
    if (v) return String(v);
  }
  if (typeof p.duration_ms === "number") return `${p.duration_ms} ms`;
  if (typeof p.prompt === "string") return p.prompt;
  if (typeof p.last_assistant_message === "string") return p.last_assistant_message;
  if (typeof p.source === "string") return p.source;
  if (typeof p.reason === "string") return p.reason;
  return "";
}

export function EventLog({ events, agentLabels, onSelectNode }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true); // keep pinned to the bottom unless the user scrolled up

  // Layout effect: scroll before paint, so no scroll event sees the half-updated list.
  useLayoutEffect(() => {
    const el = box.current;
    if (events.length === 0) stick.current = true; // new session: pin again
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events]);

  return (
    <section className="flex min-h-0 min-w-0 flex-col border-t border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-1.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Event log</h2>
        <span className="text-[11px] text-slate-500">{events.length} events</span>
      </div>
      <div
        ref={box}
        className="min-h-0 flex-1 overflow-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        <table className="w-full min-w-[640px] table-fixed text-left text-xs">
          <thead className="sticky top-0 bg-slate-900 text-[11px] text-slate-500">
            <tr>
              <th className="w-12 px-3 py-1 font-medium">#</th>
              <th className="w-24 px-2 py-1 font-medium">time</th>
              <th className="w-36 px-2 py-1 font-medium">event</th>
              <th className="w-28 px-2 py-1 font-medium">agent</th>
              <th className="w-20 px-2 py-1 font-medium">tool</th>
              <th className="px-2 py-1 font-medium">detail</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {events.map((e) => {
              const owner = ownerId(e);
              const target = e.tool_name ? `${owner}:${e.tool_name}` : owner;
              return (
                <tr
                  key={e.id}
                  onClick={() => onSelectNode(target)}
                  className="cursor-pointer border-b border-slate-900 hover:bg-slate-900"
                >
                  <td className="px-3 py-1 text-slate-500">{e.id}</td>
                  <td className="px-2 py-1 text-slate-400">{time(e.received_at)}</td>
                  <td className={`truncate px-2 py-1 ${EVENT_COLOR[e.event] ?? "text-slate-300"}`}>
                    {e.event}
                  </td>
                  <td className="truncate px-2 py-1 text-slate-300">
                    {agentLabels.get(owner) ?? e.agent_type ?? "orchestrator"}
                  </td>
                  <td className="truncate px-2 py-1 text-slate-300">{e.tool_name ?? ""}</td>
                  <td className="truncate px-2 py-1 text-slate-500" title={summary(e)}>
                    {summary(e)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
