import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  orchestrationV2SubagentDisplayStatus,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { selectLatestSubagentsByChildThread } from "./threadRelationships.ts";

/** What a parent's projection records about a task it delegated to a child thread. */
export type ThreadFamilyTreeSubagent = Pick<
  OrchestrationV2Subagent,
  "childThreadId" | "status" | "parked" | "startedAt" | "updatedAt"
>;

/** A thread an agent launched as a thread of its own; `launchedFrom` is on its record, not its shell. */
export interface ThreadFamilyTreeLaunch {
  readonly threadId: ThreadId;
  readonly launchedFromThreadId: ThreadId;
  /** The launcher's title when it was launched, for a launcher that is not loaded. */
  readonly title?: string | undefined;
}

export type ThreadFamilyTreeNodeKind = "root" | "fork" | "subagent" | "launched";

export interface ThreadFamilyTreeNode {
  readonly threadId: ThreadId;
  readonly parentThreadId: ThreadId | null;
  readonly kind: ThreadFamilyTreeNodeKind;
  readonly title: string;
  readonly status: string | null;
  /** Named as a parent by a loaded thread, but not loaded itself (archived, deleted or not read yet). */
  readonly missing: boolean;
  /** Column: 0 for the root, one more for each generation. */
  readonly depth: number;
  /** Row: a leaf takes a whole row, a parent sits halfway between its first and last child. */
  readonly row: number;
}

export interface ThreadFamilyTree {
  readonly rootThreadId: ThreadId;
  /** Parents before their children, siblings oldest first. */
  readonly nodes: ReadonlyArray<ThreadFamilyTreeNode>;
  readonly depth: number;
  readonly rows: number;
}

type Entry = Omit<ThreadFamilyTreeNode, "depth" | "row"> & { readonly createdAt: number | null };

function createdAtMillis(thread: OrchestrationV2ThreadShell): number | null {
  const createdAt: unknown = thread.createdAt;
  if (!DateTime.isDateTime(createdAt)) return null;
  const millis = DateTime.toEpochMillis(createdAt);
  return Number.isFinite(millis) ? millis : null;
}

function parentThreadIdOf(thread: OrchestrationV2ThreadShell): ThreadId | null {
  return thread.forkedFrom?.type === "run"
    ? thread.forkedFrom.threadId
    : thread.lineage.parentThreadId;
}

/**
 * The whole orchestra of `threadId` as one laid-out tree: its family (every loaded thread sharing
 * its `lineage.rootThreadId`), joined through `launches` to the family that launched it and to the
 * families it launched. The tree is the same from any member, so a view only changes which node
 * it marks. Null until the thread's own shell is loaded.
 */
export function deriveThreadFamilyTree(input: {
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly threadId: ThreadId;
  /**
   * Task records from the loaded parents. A provider-native child never runs a turn of its own,
   * so its shell stays idle and only its parent's record says how the task went.
   */
  readonly subagents?: ReadonlyArray<ThreadFamilyTreeSubagent>;
  readonly launches?: ReadonlyArray<ThreadFamilyTreeLaunch>;
}): ThreadFamilyTree | null {
  const threadsById = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const thread of input.threads) {
    if (!threadsById.has(thread.id)) threadsById.set(thread.id, thread);
  }
  const current = threadsById.get(input.threadId);
  if (current === undefined) return null;
  const launchesByThreadId = new Map<ThreadId, ThreadFamilyTreeLaunch>();
  for (const launch of input.launches ?? []) {
    if (!launchesByThreadId.has(launch.threadId)) launchesByThreadId.set(launch.threadId, launch);
  }
  // A launched thread is the root of a family of its own, so the orchestra's root is found by
  // climbing from family root to launcher until a family that nothing launched.
  const orchestraRoots = new Map<ThreadId, ThreadId>();
  const orchestraRootOf = (familyRootId: ThreadId): ThreadId => {
    const known = orchestraRoots.get(familyRootId);
    if (known !== undefined) return known;
    const climbed = new Set<ThreadId>();
    let top = familyRootId;
    for (
      let launch = launchesByThreadId.get(top);
      launch !== undefined && !climbed.has(top);
      launch = launchesByThreadId.get(top)
    ) {
      climbed.add(top);
      top =
        threadsById.get(launch.launchedFromThreadId)?.lineage.rootThreadId ??
        launch.launchedFromThreadId;
    }
    orchestraRoots.set(familyRootId, top);
    return top;
  };
  const rootThreadId = orchestraRootOf(current.lineage.rootThreadId);

  const members = [...threadsById.values()].filter(
    (thread) => orchestraRootOf(thread.lineage.rootThreadId) === rootThreadId,
  );
  const launchOf = (thread: OrchestrationV2ThreadShell) =>
    parentThreadIdOf(thread) === null ? launchesByThreadId.get(thread.id) : undefined;
  const parentIds = new Set(
    members.map((thread) => parentThreadIdOf(thread) ?? launchOf(thread)?.launchedFromThreadId),
  );
  const tasksByChildId = selectLatestSubagentsByChildThread(input.subagents ?? []);
  // The Lineage rows resolve a child's status the same way; see deriveThreadRelationshipGraph.
  const statusOf = (thread: OrchestrationV2ThreadShell): string => {
    if (thread.activityRunStatus != null) return thread.activityRunStatus;
    const task = tasksByChildId.get(thread.id);
    if (task === undefined) return thread.status;
    return thread.latestRunId != null && !isOrchestrationV2WorkActive(task.status)
      ? thread.status
      : orchestrationV2SubagentDisplayStatus(task);
  };
  const entries = new Map<ThreadId, Entry>();
  for (const thread of members) {
    // A side chat is an aside, not delegated work; it stays only where the drawing needs it.
    if (
      thread.lineage.sideChat === true &&
      thread.id !== input.threadId &&
      !parentIds.has(thread.id)
    ) {
      continue;
    }
    const isRoot = thread.id === rootThreadId;
    const launch = launchOf(thread);
    entries.set(thread.id, {
      threadId: thread.id,
      parentThreadId: isRoot
        ? null
        : (parentThreadIdOf(thread) ?? launch?.launchedFromThreadId ?? rootThreadId),
      kind: isRoot
        ? "root"
        : launch !== undefined
          ? "launched"
          : thread.lineage.relationshipToParent === "fork"
            ? "fork"
            : "subagent",
      title: thread.title,
      status: statusOf(thread),
      missing: false,
      createdAt: createdAtMillis(thread),
    });
  }
  const placeholder = (threadId: ThreadId): Entry => ({
    threadId,
    parentThreadId: threadId === rootThreadId ? null : rootThreadId,
    kind: threadId === rootThreadId ? "root" : "subagent",
    title:
      (input.launches ?? []).find((launch) => launch.launchedFromThreadId === threadId)?.title ??
      "",
    status: null,
    missing: true,
    createdAt: null,
  });
  // A placeholder added here is visited too; its own parent is the root, handled below.
  for (const entry of entries.values()) {
    if (entry.parentThreadId !== null && !entries.has(entry.parentThreadId)) {
      entries.set(entry.parentThreadId, placeholder(entry.parentThreadId));
    }
  }
  if (!entries.has(rootThreadId)) entries.set(rootThreadId, placeholder(rootThreadId));

  const childrenByParent = new Map<ThreadId, Entry[]>();
  for (const entry of entries.values()) {
    if (entry.parentThreadId === null) continue;
    const siblings = childrenByParent.get(entry.parentThreadId);
    if (siblings === undefined) childrenByParent.set(entry.parentThreadId, [entry]);
    else siblings.push(entry);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort((left, right) => {
      if (left.createdAt !== right.createdAt) {
        if (left.createdAt === null) return 1;
        if (right.createdAt === null) return -1;
        return left.createdAt - right.createdAt;
      }
      return left.threadId < right.threadId ? -1 : left.threadId > right.threadId ? 1 : 0;
    });
  }

  const nodes: ThreadFamilyTreeNode[] = [];
  const visited = new Set<ThreadId>();
  let rows = 0;
  let maxDepth = 0;
  const place = (entry: Entry, depth: number): number => {
    visited.add(entry.threadId);
    maxDepth = Math.max(maxDepth, depth);
    const index = nodes.length;
    const { createdAt: _createdAt, ...node } = entry;
    nodes.push({ ...node, depth, row: 0 });
    // A thread already drawn is skipped, so a cycle in bad lineage data cannot loop.
    const children = (childrenByParent.get(entry.threadId) ?? []).filter(
      (child) => !visited.has(child.threadId),
    );
    const childRows = children.map((child) => place(child, depth + 1));
    const row = childRows.length === 0 ? rows++ : (childRows[0]! + childRows.at(-1)!) / 2;
    nodes[index] = { ...node, depth, row };
    return row;
  };
  place(entries.get(rootThreadId)!, 0);

  return { rootThreadId, nodes, depth: maxDepth, rows };
}

/** `threadId` and each thread above it up to the root, nearest first. Empty when it is not drawn. */
export function threadFamilyTreeLineage(
  tree: ThreadFamilyTree,
  threadId: ThreadId,
): ReadonlyArray<ThreadId> {
  const nodesById = new Map(tree.nodes.map((node) => [node.threadId, node]));
  const lineage: ThreadId[] = [];
  for (
    let node = nodesById.get(threadId);
    node !== undefined && !lineage.includes(node.threadId);
    node = node.parentThreadId === null ? undefined : nodesById.get(node.parentThreadId)
  ) {
    lineage.push(node.threadId);
  }
  return lineage;
}

/** Whether two trees draw the same picture, so a shell update that changes none of it is ignored. */
export function sameThreadFamilyTree(
  left: ThreadFamilyTree | null,
  right: ThreadFamilyTree | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.rootThreadId !== right.rootThreadId || left.nodes.length !== right.nodes.length) {
    return false;
  }
  return left.nodes.every((node, index) => {
    const other = right.nodes[index]!;
    return (
      node.threadId === other.threadId &&
      node.parentThreadId === other.parentThreadId &&
      node.kind === other.kind &&
      node.title === other.title &&
      node.status === other.status &&
      node.missing === other.missing &&
      node.depth === other.depth &&
      node.row === other.row
    );
  });
}
