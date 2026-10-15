import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { useEffect, useMemo } from "react";
import type { Graph } from "../api";
import { layoutGraph } from "../layout";
import { nodeTypes } from "./nodes";

type Props = {
  graph: Graph | null;
  selectedNode: string | null;
  onSelectNode: (id: string | null) => void;
};

function Canvas({ graph, selectedNode, onSelectNode }: Props) {
  const { fitView } = useReactFlow();
  const laid = useMemo(() => (graph ? layoutGraph(graph) : { nodes: [], edges: [] }), [graph]);
  const nodes = useMemo(
    () => laid.nodes.map((n) => ({ ...n, selected: n.id === selectedNode })),
    [laid, selectedNode],
  );

  // Re-fit whenever the graph grows (a new agent or tool appears).
  const count = laid.nodes.length;
  useEffect(() => {
    if (count) requestAnimationFrame(() => fitView({ padding: 0.25, duration: 300, maxZoom: 1.2 }));
  }, [count, fitView]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={laid.edges}
      nodeTypes={nodeTypes}
      colorMode="dark"
      nodesDraggable={false}
      nodesConnectable={false}
      onNodeClick={(_, n) => onSelectNode(n.id)}
      onPaneClick={() => onSelectNode(null)}
      proOptions={{ hideAttribution: true }}
      minZoom={0.2}
    >
      <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#1e293b" />
      <Controls showInteractive={false} />
      <MiniMap
        pannable
        zoomable
        nodeColor="#334155"
        maskColor="rgba(2,6,23,0.7)"
        style={{ width: 140, height: 90 }}
      />
    </ReactFlow>
  );
}

export function GraphCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
