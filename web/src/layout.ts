import dagre from "@dagrejs/dagre";
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { Graph, GraphNode } from "./api";

export const SIZE = {
  agent: { width: 210, height: 78 },
  tool: { width: 190, height: 70 },
};

export type FlowNode = Node<{ node: GraphNode }>;

/** Convert the server graph into React Flow nodes/edges, laid out left to right. */
export function layoutGraph(graph: Graph): { nodes: FlowNode[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 28, ranksep: 90, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));

  for (const n of graph.nodes) g.setNode(n.id, { ...SIZE[n.kind] });
  for (const e of graph.edges) g.setEdge(e.source, e.target);
  dagre.layout(g);

  const status = new Map(graph.nodes.map((n) => [n.id, n.status]));

  const nodes: FlowNode[] = graph.nodes.map((n) => {
    const { x, y } = g.node(n.id);
    const { width, height } = SIZE[n.kind];
    return {
      id: n.id,
      type: n.kind,
      position: { x: x - width / 2, y: y - height / 2 },
      data: { node: n },
      width,
      height,
    };
  });

  const edges: Edge[] = graph.edges.map((e) => {
    const delegates = e.kind === "delegates";
    const color = delegates ? "#a78bfa" : "#475569";
    return {
      id: `${e.source}->${e.target}`,
      source: e.source,
      target: e.target,
      animated: status.get(e.target) === "running",
      label: delegates ? "delegates" : `×${e.count ?? 0}`,
      labelStyle: { fill: "#cbd5e1", fontSize: 11 },
      labelBgStyle: { fill: "#0f172a" },
      labelBgPadding: [4, 2] as [number, number],
      style: { stroke: color, strokeWidth: delegates ? 2 : 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed, color },
    };
  });

  return { nodes, edges };
}
