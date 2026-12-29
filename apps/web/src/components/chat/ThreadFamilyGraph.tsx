import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadFamilyTreeLineage,
  type ThreadFamilyTree,
  type ThreadFamilyTreeNode,
} from "@t3tools/client-runtime/state/thread-family-tree";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { Maximize2Icon, NetworkIcon } from "lucide-react";
import { memo, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { observeResize } from "../../lib/observeResize";
import { useOwnerWindow } from "../../lib/ownerWindow";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
  withoutConversationSurfaces,
} from "../../rightPanelStore";
import { useThreadFamilyTree } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TooltipProvider } from "../ui/tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";

const SIZES = {
  // Two lines of title: the card is too narrow for one line to name a thread.
  card: { gap: 14, row: 40, nodeHeight: 32, minNodeWidth: 92, maxNodeWidth: 150 },
  panel: { gap: 32, row: 40, nodeHeight: 30, minNodeWidth: 184, maxNodeWidth: 184 },
} as const;

const PADDING = 8;

/** Shares the box's width between the columns, within the size's limits; wider trees scroll. */
function resolveNodeWidth(
  size: (typeof SIZES)[keyof typeof SIZES],
  boxWidth: number,
  depth: number,
) {
  const fitting = Math.floor((boxWidth - PADDING * 2 - size.gap * depth) / (depth + 1));
  return Math.max(size.minNodeWidth, Math.min(size.maxNodeWidth, fitting));
}

function statusDotClass(status: string | null) {
  switch (status) {
    case "preparing":
    case "starting":
    case "running":
    case "in_progress":
    case "pending":
    case "queued":
    case "waiting":
      return "bg-info";
    case "failed":
    case "error":
      return "bg-destructive";
    case "completed":
      return "bg-success";
    default:
      return "bg-muted-foreground/45";
  }
}

/**
 * The family tree, left to right: the root in the first column and one column per generation.
 * Every member draws the same tree; `threadId` only marks the node being viewed and its ancestors.
 */
const ThreadFamilyGraph = memo(function ThreadFamilyGraph(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tree: ThreadFamilyTree;
  readonly size: keyof typeof SIZES;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const size = SIZES[props.size];
  const [boxWidth, setBoxWidth] = useState(0);
  const centered = useRef<{ threadId: ThreadId; left: number; top: number } | null>(null);
  const { row, nodeHeight } = size;
  const nodeWidth = resolveNodeWidth(size, boxWidth, props.tree.depth);
  const column = nodeWidth + size.gap;
  const nodesById = new Map(props.tree.nodes.map((node) => [node.threadId, node]));
  const left = (node: ThreadFamilyTreeNode) => PADDING + node.depth * column;
  const middle = (node: ThreadFamilyTreeNode) => PADDING + node.row * row + row / 2;
  const width = PADDING * 2 + props.tree.depth * column + nodeWidth;
  const height = PADDING * 2 + props.tree.rows * row;

  const ancestors = new Set(threadFamilyTreeLineage(props.tree, props.threadId));

  const current = nodesById.get(props.threadId);
  const currentLeft = current === undefined ? 0 : left(current);
  const currentMiddle = current === undefined ? 0 : middle(current);

  const title = (node: ThreadFamilyTreeNode) =>
    node.missing ? gt`Unavailable thread` : node.title.trim() || gt`Untitled thread`;

  const openThread = (threadId: ThreadId) => {
    const target = scopeThreadRef(props.environmentId, threadId);
    if (props.size === "panel") {
      // The panel is kept per thread, so the graph follows the thread it opens.
      const panels = useRightPanelStore.getState();
      const here = rightPanelHostRef(scopeThreadRef(props.environmentId, props.threadId));
      const maximized = selectThreadRightPanelState(panels.byThreadKey, here).maximized === true;
      panels.open(target, "family-graph");
      if (maximized) panels.setMaximized(rightPanelHostRef(target), true);
    }
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) });
  };

  return (
    <TooltipProvider>
      <div
        ref={(element) => {
          if (element === null) return;
          setBoxWidth(element.clientWidth);
          return observeResize(element, () => setBoxWidth(element.clientWidth));
        }}
        className={props.size === "card" ? undefined : "h-full"}
      >
        <div
          // Brings the viewed thread into view when the tree is larger than its box. The tree fills
          // in and moves as agents run, so this follows the thread until the user scrolls away,
          // and then leaves the box where they put it until they open another thread.
          ref={(element) => {
            if (element === null || current === undefined || boxWidth === 0) return;
            const last = centered.current;
            if (
              last !== null &&
              last.threadId === props.threadId &&
              (Math.abs(element.scrollLeft - last.left) > 1 ||
                Math.abs(element.scrollTop - last.top) > 1)
            ) {
              return;
            }
            element.scrollLeft = currentLeft + nodeWidth / 2 - element.clientWidth / 2;
            element.scrollTop = currentMiddle - element.clientHeight / 2;
            centered.current = {
              threadId: props.threadId,
              left: element.scrollLeft,
              top: element.scrollTop,
            };
          }}
          className={cn("overflow-auto", props.size === "card" ? "max-h-64" : "h-full")}
          data-thread-family-graph={props.size}
        >
          {/* Positions are computed from the left, so the tree keeps one direction in every locale. */}
          <div dir="ltr" className="relative" style={{ width, height }}>
            <svg aria-hidden className="absolute inset-0" width={width} height={height}>
              {props.tree.nodes.map((node) => {
                const parent =
                  node.parentThreadId === null ? undefined : nodesById.get(node.parentThreadId);
                if (parent === undefined) return null;
                const fromX = left(parent) + nodeWidth;
                const toX = left(node);
                const bend = (fromX + toX) / 2;
                return (
                  <path
                    key={node.threadId}
                    d={`M ${fromX} ${middle(parent)} C ${bend} ${middle(parent)}, ${bend} ${middle(node)}, ${toX} ${middle(node)}`}
                    fill="none"
                    strokeWidth={1.25}
                    // Dashed: launched as a thread of its own, not a fork or subagent of its parent.
                    strokeDasharray={node.kind === "launched" ? "4 3" : undefined}
                    className={
                      ancestors.has(node.threadId) ? "stroke-primary" : "stroke-muted-foreground/55"
                    }
                  />
                );
              })}
            </svg>
            {props.tree.nodes.map((node) => {
              const isCurrent = node.threadId === props.threadId;
              const label = title(node);
              const description = node.missing
                ? label
                : `${label} · ${threadRelationshipStatusLabel(node.status, m)}`;
              return (
                <SharedTooltipTrigger
                  key={node.threadId}
                  label={description}
                  side="top"
                  render={
                    <button
                      type="button"
                      aria-label={description}
                      aria-current={isCurrent ? "true" : undefined}
                      disabled={node.missing || isCurrent}
                      onClick={() => openThread(node.threadId)}
                      className={cn(
                        "absolute flex items-center gap-1.5 rounded-md border px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                        props.size === "card" ? "text-2xs leading-tight" : "text-xs",
                        isCurrent
                          ? "border-primary bg-primary/10 font-medium text-foreground"
                          : "border-border/65 bg-card text-foreground/80 enabled:cursor-pointer enabled:hover:bg-accent enabled:hover:text-foreground",
                        node.missing && "border-dashed text-muted-foreground",
                      )}
                      style={{
                        left: left(node),
                        top: middle(node) - nodeHeight / 2,
                        width: nodeWidth,
                        height: nodeHeight,
                      }}
                    />
                  }
                >
                  <span
                    aria-hidden
                    className={cn("size-1.5 shrink-0 rounded-full", statusDotClass(node.status))}
                  />
                  <span
                    dir="auto"
                    className={cn(
                      "min-w-0 flex-1",
                      props.size === "card" ? "line-clamp-2 break-words" : "truncate",
                    )}
                  >
                    {label}
                  </span>
                </SharedTooltipTrigger>
              );
            })}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
});

/** A family of one has nothing to draw: the thread delegated no work and came from no other. */
function hasFamily(tree: ThreadFamilyTree | null): tree is ThreadFamilyTree {
  return tree !== null && tree.nodes.length > 1;
}

// Memoized: ancestors re-render on every environment config push, and its props are all primitives.
export const ThreadFamilyGraphSection = memo(function ThreadFamilyGraphSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const tree = useThreadFamilyTree(ref);
  const view = useOwnerWindow();
  const panelOpen = useRightPanelStore((state) => {
    const stored = selectThreadRightPanelState(state.byThreadKey, rightPanelHostRef(ref));
    const panel = view !== window ? withoutConversationSurfaces(stored) : stored;
    return panel.isOpen && panel.activeSurfaceId === "family-graph";
  });
  if (!hasFamily(tree)) return null;
  const panelLabel = panelOpen ? gt`Close right panel` : gt`Open orchestration graph in panel`;
  const togglePanel = () => {
    const panels = useRightPanelStore.getState();
    if (panelOpen) {
      panels.setMaximized(rightPanelHostRef(ref), false);
      panels.close(ref);
    } else {
      panels.open(ref, "family-graph");
    }
  };

  return (
    <TooltipProvider>
      <ThreadDetailsSection
        headingId="thread-details-orchestration-heading"
        title={gt({ context: "thread details section: graph of delegated agents" })`Orchestration`}
        data-thread-family-graph-panel
        actions={
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={panelLabel}
                aria-expanded={panelOpen}
                onClick={togglePanel}
              />
            }
            label={panelLabel}
            side="left"
          >
            <Maximize2Icon className="size-3.5" />
          </SharedTooltipTrigger>
        }
      >
        <div className="px-0.5">
          <ThreadFamilyGraph
            environmentId={props.environmentId}
            threadId={props.threadId}
            tree={tree}
            size="card"
          />
        </div>
      </ThreadDetailsSection>
    </TooltipProvider>
  );
});

export function ThreadFamilyGraphPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const tree = useThreadFamilyTree(threadRef);
  if (!hasFamily(tree)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <NetworkIcon aria-hidden className="size-6 text-muted-foreground/60" />
        <p className="text-sm font-medium">
          <T>No orchestration yet</T>
        </p>
        <p className="text-xs text-muted-foreground">
          <T>Forks and subagents of this thread appear here as a graph.</T>
        </p>
      </div>
    );
  }
  return (
    <div data-testid="thread-family-graph-panel" className="h-full min-h-0 p-2">
      <ThreadFamilyGraph
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        tree={tree}
        size="panel"
      />
    </div>
  );
}
