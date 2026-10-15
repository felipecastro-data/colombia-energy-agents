import { useEffect, useRef, useState, type ReactNode } from "react";
import { fetchMetrics, type Metrics, type Tokens } from "../api";
import { STATUS_STYLE } from "./nodes";

type Props = { session: string | null; eventCount: number };

const compact = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
const secs = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${s.toFixed(1)}s`);
const totalTokens = (t: Tokens | null) =>
  t ? t.input + t.output + t.cache_read + t.cache_write : 0;
// "claude-haiku-4-5-20251001" -> "haiku-4-5"
const shortModel = (m: string | null) =>
  m ? m.replace(/^claude-/, "").replace(/-\d{8}$/, "") : "–";

function Tile({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3">
      <div className="text-[11px] uppercase tracking-wider text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-100">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-slate-400">{sub}</div>}
    </div>
  );
}

/** Single-series magnitude bar: one hue, rounded data end, hover tooltip. */
function Bar({ value, max, label, tip }: { value: number; max: number; label: string; tip: ReactNode }) {
  const pct = max > 0 ? Math.max(2, (value / max) * 100) : 0;
  return (
    <div className="group relative flex items-center gap-2 py-1.5">
      <div className="h-2 flex-1">
        <div className="h-2 rounded-r bg-violet-400" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-16 text-right text-xs tabular-nums text-slate-300">{label}</span>
      <div className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden min-w-44 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-200 shadow-xl group-hover:block">
        {tip}
      </div>
    </div>
  );
}

function TipRow({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-slate-400">{k}</span>
      <span className="tabular-nums">{v}</span>
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">{title}</h3>
        {note && <span className="text-[11px] text-slate-500">{note}</span>}
      </div>
      {children}
    </section>
  );
}

const th = "px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-slate-500";
const td = "px-2 text-xs text-slate-300";

export function MetricsView({ session, eventCount }: Props) {
  const [loaded, setLoaded] = useState<{ session: string; metrics: Metrics } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const metrics = loaded?.session === session ? loaded.metrics : null;

  // Load at once when the session changes; refetch (debounced) as new events arrive.
  useEffect(() => {
    if (!session) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(
      () =>
        fetchMetrics(session)
          .then((m) => {
            setLoaded({ session, metrics: m });
            setError(null);
          })
          .catch((e: Error) => setError(e.message)),
      metrics ? 800 : 0,
    );
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, eventCount]);

  if (!session) return <div className="p-6 text-sm text-slate-500">Select a session.</div>;
  if (error && !metrics) return <div className="p-6 text-sm text-rose-300">{error}</div>;
  if (!metrics) return <div className="p-6 text-sm text-slate-500">Loading metrics…</div>;

  const { session: s, agents, tools } = metrics;
  const maxDur = Math.max(...agents.map((a) => a.duration_s));
  const maxTok = Math.max(...agents.map((a) => totalTokens(a.tokens)));
  const maxToolMs = Math.max(0, ...tools.map((t) => t.total_ms));
  const allTokens = totalTokens(s.tokens);

  return (
    <div className="h-full overflow-y-auto p-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Tile label="Duration" value={secs(s.duration_s)} sub={`${s.subagents} subagents · ${s.events} events`} />
        <Tile
          label="Tool calls"
          value={s.tool_calls}
          sub={
            s.errors || s.denied ? (
              <span className="text-amber-300">
                {s.errors} failed · {s.denied} denied
              </span>
            ) : (
              "no failures"
            )
          }
        />
        <Tile
          label="Tokens"
          value={compact(allTokens)}
          sub={`${compact(s.tokens.output)} out · ${allTokens ? Math.round((s.tokens.cache_read / allTokens) * 100) : 0}% cache reads`}
        />
        <Tile
          label="API-equivalent"
          value={s.api_equivalent_usd != null ? `$${s.api_equivalent_usd.toFixed(3)}` : "–"}
          sub={s.api_equivalent_usd != null ? "not billed on Pro: usage gauge" : "available when the run ends"}
        />
      </div>

      <Section title="Agents" note="hover a bar for details">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-slate-800">
              <th className={th}>Agent</th>
              <th className={th}>Model</th>
              <th className={`${th} w-[28%]`}>Duration</th>
              <th className={`${th} text-right!`}>Tools</th>
              <th className={`${th} w-[28%]`}>Tokens</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => {
              const st = STATUS_STYLE[a.status] ?? STATUS_STYLE.idle;
              const tok = totalTokens(a.tokens);
              return (
                <tr key={a.id} className="border-b border-slate-900">
                  <td className={td}>
                    <div className="flex items-center gap-1.5">
                      <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                      <span className="font-medium text-slate-100">{a.label}</span>
                      <span className={`text-[10px] ${st.text}`}>{a.status}</span>
                    </div>
                  </td>
                  <td className={`${td} font-mono text-slate-400`}>{shortModel(a.model)}</td>
                  <td className={td}>
                    <Bar
                      value={a.duration_s}
                      max={maxDur}
                      label={secs(a.duration_s)}
                      tip={
                        <>
                          <TipRow k="wall time" v={secs(a.duration_s)} />
                          <TipRow k="in tools" v={secs(a.tool_ms / 1000)} />
                          <TipRow k="share of run" v={`${Math.round((a.duration_s / s.duration_s) * 100)}%`} />
                        </>
                      }
                    />
                  </td>
                  <td className={`${td} text-right tabular-nums`}>
                    {a.tool_calls}
                    {a.errors + a.denied > 0 && (
                      <span className="ml-1 text-amber-300">({a.errors + a.denied}✕)</span>
                    )}
                  </td>
                  <td className={td}>
                    {a.tokens ? (
                      <Bar
                        value={tok}
                        max={maxTok}
                        label={compact(tok)}
                        tip={
                          <>
                            <TipRow k="fresh input" v={a.tokens.input.toLocaleString()} />
                            <TipRow k="output" v={a.tokens.output.toLocaleString()} />
                            <TipRow k="cache read" v={a.tokens.cache_read.toLocaleString()} />
                            <TipRow k="cache write" v={a.tokens.cache_write.toLocaleString()} />
                            <TipRow k="messages" v={a.messages ?? "–"} />
                          </>
                        }
                      />
                    ) : (
                      <span className="text-slate-500">transcript not found</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Section>

      <Section title="Tools by time spent">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-slate-800">
              <th className={th}>Tool</th>
              <th className={th}>Agent</th>
              <th className={`${th} text-right!`}>Calls</th>
              <th className={`${th} w-[36%]`}>Total time</th>
              <th className={`${th} text-right!`}>Avg</th>
            </tr>
          </thead>
          <tbody>
            {tools.map((t) => (
              <tr key={t.id} className="border-b border-slate-900">
                <td className={`${td} max-w-48 truncate font-mono text-slate-100`} title={t.label}>
                  {t.label}
                </td>
                <td className={td}>{t.agent}</td>
                <td className={`${td} text-right tabular-nums`}>
                  {t.calls}
                  {t.errors + t.denied > 0 && (
                    <span className="ml-1 text-amber-300">({t.errors + t.denied}✕)</span>
                  )}
                </td>
                <td className={td}>
                  <Bar
                    value={t.total_ms}
                    max={maxToolMs}
                    label={secs(t.total_ms / 1000)}
                    tip={
                      <>
                        <TipRow k="calls" v={t.calls} />
                        <TipRow k="failed" v={t.errors} />
                        <TipRow k="denied" v={t.denied} />
                        <TipRow k="total" v={secs(t.total_ms / 1000)} />
                      </>
                    }
                  />
                </td>
                <td className={`${td} text-right tabular-nums`}>
                  {t.calls ? secs(t.total_ms / t.calls / 1000) : "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </div>
  );
}
