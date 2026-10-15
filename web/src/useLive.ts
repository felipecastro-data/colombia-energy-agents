import { useCallback, useEffect, useRef, useState } from "react";
import {
  API,
  fetchEvents,
  fetchGraph,
  fetchSessions,
  type EventRow,
  type Graph,
  type Session,
} from "./api";

function mergeEvents(a: EventRow[], b: EventRow[]): EventRow[] {
  const byId = new Map<number, EventRow>();
  for (const e of a) byId.set(e.id, e);
  for (const e of b) byId.set(e.id, e);
  return [...byId.values()].sort((x, y) => x.id - y.id);
}

function useDebounced(fn: () => void, ms: number) {
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => latest.current(), ms);
  }, [ms]);
}

/**
 * Sessions, plus the graph and event log of the selected session, kept live
 * through one Server-Sent Events connection to the event server.
 */
export function useLive(selected: string | null, onNewSession: (id: string) => void) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const known = useRef(new Set<string>());
  const onNewRef = useRef(onNewSession);
  onNewRef.current = onNewSession;

  const loadSessions = useCallback(async () => {
    try {
      const list = await fetchSessions();
      list.forEach((s) => known.current.add(s.session_id));
      setSessions(list);
      setError(null);
    } catch (err) {
      setError(`Event server unreachable at ${API} (${(err as Error).message})`);
    }
  }, []);

  const loadGraph = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    try {
      const g = await fetchGraph(id);
      if (selectedRef.current === id) setGraph(g);
    } catch {
      /* the next event retries */
    }
  }, []);

  const loadEvents = useCallback(async () => {
    const id = selectedRef.current;
    if (!id) return;
    try {
      const rows = await fetchEvents(id);
      if (selectedRef.current === id) setEvents((prev) => mergeEvents(rows, prev));
    } catch {
      /* the next event retries */
    }
  }, []);

  const refreshGraph = useDebounced(loadGraph, 150);
  const refreshSessions = useDebounced(loadSessions, 600);

  // Initial load and selection changes.
  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    setGraph(null);
    setEvents([]);
    loadGraph();
    loadEvents();
  }, [selected, loadGraph, loadEvents]);

  // One stream for all sessions: the selected one feeds the canvas and log,
  // the rest only refresh the sidebar.
  useEffect(() => {
    const source = new EventSource(`${API}/stream`);
    source.onopen = () => {
      setConnected(true);
      loadSessions();
      loadGraph();
      loadEvents(); // fill any gap while disconnected
    };
    source.onerror = () => setConnected(false);
    source.onmessage = (msg) => {
      const row: EventRow = JSON.parse(msg.data);
      if (!known.current.has(row.session_id)) {
        known.current.add(row.session_id);
        onNewRef.current(row.session_id);
      }
      if (row.session_id === selectedRef.current) {
        setEvents((prev) => mergeEvents(prev, [row]));
        refreshGraph();
      }
      refreshSessions();
    };
    return () => source.close();
  }, [loadSessions, loadGraph, loadEvents, refreshGraph, refreshSessions]);

  return { sessions, graph, events, connected, error };
}
