import type { Session } from "../api";

type Props = {
  sessions: Session[];
  selected: string | null;
  onSelect: (id: string) => void;
  follow: boolean;
  onFollowChange: (v: boolean) => void;
};

const fmt = (t: number) =>
  new Date(t * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

export function SessionList({ sessions, selected, onSelect, follow, onFollowChange }: Props) {
  const now = Date.now() / 1000;
  return (
    <aside className="flex h-full min-h-0 flex-col border-r border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Sessions</h2>
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
          <input
            type="checkbox"
            checked={follow}
            onChange={(e) => onFollowChange(e.target.checked)}
            className="accent-sky-500"
          />
          follow new
        </label>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {sessions.length === 0 && (
          <li className="px-3 py-4 text-xs text-slate-500">No sessions yet. Start a replay.</li>
        )}
        {sessions.map((s) => {
          const live = now - s.last_event_at < 15;
          const active = s.session_id === selected;
          return (
            <li key={s.session_id}>
              <button
                onClick={() => onSelect(s.session_id)}
                className={[
                  "w-full border-l-2 px-3 py-2 text-left transition-colors",
                  active
                    ? "border-sky-400 bg-slate-800/70"
                    : "border-transparent hover:bg-slate-900",
                ].join(" ")}
              >
                <div className="flex items-center gap-1.5">
                  {live && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />}
                  <span className="truncate font-mono text-xs text-slate-200" title={s.session_id}>
                    {s.session_id.length > 20 ? `${s.session_id.slice(0, 8)}…` : s.session_id}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">{fmt(s.started_at)}</div>
                <div className="mt-0.5 flex gap-3 text-[11px] text-slate-400">
                  <span>{s.events} events</span>
                  <span>{s.subagents} subagents</span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
