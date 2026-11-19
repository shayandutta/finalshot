"use client";
import { INPUT_RULES, type NodeType } from "@frameloop/shared";
import {
  Background, BackgroundVariant, Controls, MiniMap, ReactFlow,
  useEdgesState, useNodesState, type Connection, type Edge, type NodeTypes,
} from "@xyflow/react";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { DEFAULT_PARAMS, LANES } from "@/lib/nodeMeta";
import { useCredits, useProject } from "@/lib/useProject";
import { AddNodeBar } from "./AddNodeBar";
import { FrameNode, type FrameNodeType } from "./FrameNode";
import { toFlow } from "./graphView";
import { PipelineDrawer } from "../pipeline/PipelineDrawer";
import { FixDriftedDialog } from "./FixDriftedDialog";
import { Inspector } from "./Inspector";
import { TopBar } from "./TopBar";

const nodeTypes: NodeTypes = { frame: FrameNode };
const fail = (err: unknown) => toast.error((err as Error).message);

export function Canvas({ projectId, initialNodeId }: { projectId: string; initialNodeId?: string }) {
  const credits = useCredits();
  const { project, error, messages, refresh } = useProject(projectId, (ev) => {
    if (ev.status === "succeeded" || ev.status === "failed") void credits.refresh();
    if (ev.continuity?.score === "red") toast.error(`Shot drifted: ${ev.continuity.reason}`);
  });
  const [nodes, setNodes, onNodesChange] = useNodesState<FrameNodeType>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialNodeId ?? null);
  const [fixing, setFixing] = useState(false);
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const closeFix = useCallback(() => setFixing(false), []);

  // project (live) + selection -> React Flow state
  useEffect(() => {
    if (!project) return;
    setNodes((prev) => {
      const flow = toFlow(project, prev, selectedId, messages);
      setEdges(flow.edges);
      return flow.nodes;
    });
  }, [project, selectedId, messages, setNodes, setEdges]);

  const afterChange = useCallback(async (preview?: { staleNodeIds: string[]; estimatedCredits: number; newlyStale?: string[] }) => {
    await refresh();
    if (preview?.newlyStale?.length) {
      toast.warning(`${preview.staleNodeIds.length} nodes stale · ~${preview.estimatedCredits} credits to regenerate`);
    }
  }, [refresh]);

  const addNode = async (type: NodeType) => {
    try {
      const node = await api.addNode(projectId, { type, params: DEFAULT_PARAMS[type] });
      await refresh();
      setSelectedId(node.id);
    } catch (err) { fail(err); }
  };

  const onConnect = async (c: Connection) => {
    try { await afterChange(await api.addEdge(c.source, c.target)); } catch (err) { fail(err); }
  };

  // instant client-side hint; the API still enforces every rule
  const isValidConnection = (c: Connection | Edge) => {
    const from = project?.nodes.find((n) => n.id === c.source);
    const to = project?.nodes.find((n) => n.id === c.target);
    return !!from && !!to && INPUT_RULES[to.type].some((r) => r.from === from.type);
  };

  const generateProject = async (scope: "stale" | "all") => {
    try {
      const res = await api.generateProject(projectId, scope);
      if (res.jobIds.length) toast.success(`${res.jobIds.length} jobs queued · ~${res.estimatedCredits} credits held`);
      for (const s of res.skipped) toast.message(`Skipped a node: ${s.reason}`);
      if (!res.jobIds.length && !res.skipped.length) toast.message("Nothing to generate");
      await refresh();
      await credits.refresh();
    } catch (err) { fail(err); }
  };

  if (error) return <p className="p-8 text-bad">{error}</p>;
  if (!project) return <div className="h-screen animate-pulse bg-surface-1" aria-label="Loading project" />;

  const selected = project.nodes.find((n) => n.id === selectedId) ?? null;
  const mockNodes = project.nodes.filter((n) => n.modelId?.startsWith("mock:")).length;
  const red = project.nodes.filter((n) => n.type === "shot_video" && n.continuity?.score === "red").length;
  const pending = project.nodes.filter((n) => ["idle", "stale", "failed"].includes(n.status)).length;
  const film = project.nodes.find((n) => n.type === "final_film");

  return (
    <div className="flex h-screen flex-col">
      {pipelineOpen && <PipelineDrawer projectId={projectId} onClose={() => setPipelineOpen(false)} />}
      {fixing && (
        <FixDriftedDialog projectId={projectId} onClose={closeFix} onDone={async () => { await refresh(); await credits.refresh(); }} />
      )}
      <TopBar
        projectId={projectId}
        title={project.title}
        credits={credits.available}
        stale={project.stale}
        pendingCount={pending}
        redCount={red}
        onFixDrifted={() => setFixing(true)}
        onPipeline={() => setPipelineOpen(true)}
        canAssemble={!!film && !["queued", "running"].includes(film.status)}
        onAssemble={() => film && void api.generateNode(film.id).then((r) => {
          toast[r.reused ? "message" : "success"](r.reused ? "The film is already up to date" : "Assembling the film…");
          return refresh();
        }).catch(fail)}
        onRegenerateStale={() => void generateProject("stale")}
        onGenerateAll={() => void generateProject("all")}
      />
      <div className="flex min-h-0 flex-1">
        <div className="relative flex-1">
          <AddNodeBar onAdd={(t) => void addNode(t)} />
          {mockNodes > 0 && (
            <div className="absolute right-4 top-4 z-10 flex max-w-md items-center gap-3 rounded-[var(--radius)] border border-warn/40 bg-black/70 p-3 text-xs text-text-muted">
              <span>{mockNodes} node{mockNodes > 1 ? "s use" : " uses"} placeholder (mock) models. Real models: Cloudflare images + Kaggle video (needs <code>PROVIDER_MODE=free</code>).</span>
              <button className="pill pill-solid h-8 shrink-0 text-xs" onClick={() => api.useCurrentModels(projectId).then((r) => {
                toast[r.switched ? "success" : "message"](r.switched ? `${r.switched} nodes switched · ${r.staleNodeIds.length} stale (~${r.estimatedCredits} credits). Press Regenerate stale.` : "Already on the current models (is PROVIDER_MODE=free?)");
                return refresh();
              }).catch(fail)}>Use real models</button>
            </div>
          )}
          {project.nodes.length === 0 && (
            <div className="absolute inset-0 z-[6] flex flex-col items-center justify-center gap-4 pointer-events-none">
              <p className="font-serif text-3xl text-text-muted">An empty stage.</p>
              <Link href={`/projects/${projectId}/quickstart`} className="pointer-events-auto rounded-card bg-accent px-5 py-2.5 font-medium text-accent-fg hover:brightness-110">
                Start from a script
              </Link>
              <p className="text-sm text-text-faint">or add nodes by hand from the bar above</p>
            </div>
          )}
          <div className="pointer-events-none absolute inset-x-0 top-16 z-[5] hidden justify-around text-[11px] uppercase tracking-widest text-text-faint xl:flex">
            {LANES.map((l) => <span key={l}>{l}</span>)}
          </div>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={(c) => void onConnect(c)}
            isValidConnection={isValidConnection}
            onNodeClick={(_, n) => setSelectedId(n.id)}
            onPaneClick={() => setSelectedId(null)}
            onNodesDelete={(ns) => ns.forEach((n) => void api.deleteNode(n.id).then(afterChange).catch(fail))}
            onEdgesDelete={(es) => es.forEach((e) => void api.deleteEdge(e.id).then(afterChange).catch(fail))}
            colorMode="dark"
            fitView
            fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable nodeColor="var(--surface-3)" />
          </ReactFlow>
        </div>
        {selected && (
          <Inspector
            key={`${selected.id}:${selected.version}`}
            node={selected}
            message={messages[selected.id]}
            onClose={() => setSelectedId(null)}
            onSave={async (params, seed) => {
              try { await afterChange(await api.patchNode(selected.id, { params, seed })); toast.success("Saved"); } catch (err) { fail(err); }
            }}
            onGenerate={async () => {
              try {
                const res = await api.generateNode(selected.id);
                toast[res.reused ? "message" : "success"](res.reused ? "Already up to date, reused the existing output" : "Generation queued");
                await refresh();
                await credits.refresh();
              } catch (err) { fail(err); }
            }}
            onRecheck={async () => {
              try { await api.recheckContinuity(selected.id); toast.message("Continuity check queued"); await refresh(); } catch (err) { fail(err); }
            }}
            onDelete={async () => {
              try { await afterChange(await api.deleteNode(selected.id)); setSelectedId(null); } catch (err) { fail(err); }
            }}
          />
        )}
      </div>
    </div>
  );
}
