import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { deriveThreadFamilyTree, sameThreadFamilyTree } from "./threadFamilyTree.ts";

const root = ThreadId.make("root");
const forkA = ThreadId.make("fork-a");
const agentB = ThreadId.make("agent-b");
const agentC = ThreadId.make("agent-c");
const grandchild = ThreadId.make("grandchild");

function shell(
  id: ThreadId,
  parentThreadId: ThreadId | null,
  options: {
    readonly rootThreadId?: ThreadId;
    readonly relationshipToParent?: "fork" | "subagent";
    readonly createdAt?: string;
    readonly status?: string;
    readonly activityRunStatus?: string;
    readonly sideChat?: boolean;
  } = {},
): OrchestrationV2ThreadShell {
  return {
    id,
    title: `Title ${id}`,
    status: options.status ?? "idle",
    activityRunStatus: options.activityRunStatus ?? null,
    createdAt: DateTime.makeUnsafe(options.createdAt ?? "2026-01-01T00:00:00.000Z"),
    forkedFrom: null,
    lineage: {
      rootThreadId: options.rootThreadId ?? root,
      parentThreadId,
      relationshipToParent:
        parentThreadId === null ? null : (options.relationshipToParent ?? "subagent"),
      ...(options.sideChat === true ? { sideChat: true } : {}),
    },
  } as never;
}

const family = [
  shell(root, null),
  shell(agentC, root, { createdAt: "2026-01-01T00:03:00.000Z", status: "completed" }),
  shell(forkA, root, { relationshipToParent: "fork", createdAt: "2026-01-01T00:01:00.000Z" }),
  shell(agentB, root, {
    createdAt: "2026-01-01T00:02:00.000Z",
    status: "completed",
    activityRunStatus: "running",
  }),
  shell(grandchild, agentB, { createdAt: "2026-01-01T00:04:00.000Z" }),
];

describe("thread family tree", () => {
  it("draws the same tree from the root and from any descendant", () => {
    const fromRoot = deriveThreadFamilyTree({ threads: family, threadId: root });
    const fromGrandchild = deriveThreadFamilyTree({ threads: family, threadId: grandchild });

    expect(fromRoot).not.toBeNull();
    expect(fromGrandchild).toEqual(fromRoot);
    expect(fromRoot?.rootThreadId).toBe(root);
  });

  it("orders siblings by creation time and names each node's kind and status", () => {
    const tree = deriveThreadFamilyTree({ threads: family, threadId: root });

    expect(
      tree?.nodes.map((node) => [node.threadId, node.parentThreadId, node.kind, node.status]),
    ).toEqual([
      [root, null, "root", "idle"],
      [forkA, root, "fork", "idle"],
      [agentB, root, "subagent", "running"],
      [grandchild, agentB, "subagent", "idle"],
      [agentC, root, "subagent", "completed"],
    ]);
  });

  it("gives each leaf its own row and centers a parent on its children", () => {
    const tree = deriveThreadFamilyTree({ threads: family, threadId: root });
    const placed = new Map(tree?.nodes.map((node) => [node.threadId, [node.depth, node.row]]));

    expect(placed.get(forkA)).toEqual([1, 0]);
    expect(placed.get(grandchild)).toEqual([2, 1]);
    expect(placed.get(agentB)).toEqual([1, 1]);
    expect(placed.get(agentC)).toEqual([1, 2]);
    expect(placed.get(root)).toEqual([0, 1]);
    expect(tree?.rows).toBe(3);
    expect(tree?.depth).toBe(2);
  });

  it("leaves out threads of another family", () => {
    const other = ThreadId.make("other-root");
    const tree = deriveThreadFamilyTree({
      threads: [...family, shell(other, null, { rootThreadId: other })],
      threadId: agentB,
    });

    expect(tree?.nodes.some((node) => node.threadId === other)).toBe(false);
    expect(tree?.nodes).toHaveLength(family.length);
  });

  it("keeps a thread whose parent is not loaded, under a placeholder for that parent", () => {
    const unloaded = ThreadId.make("unloaded-parent");
    const orphan = ThreadId.make("orphan");
    const tree = deriveThreadFamilyTree({
      threads: [shell(root, null), shell(orphan, unloaded)],
      threadId: orphan,
    });

    expect(tree?.nodes.map((node) => [node.threadId, node.parentThreadId, node.missing])).toEqual([
      [root, null, false],
      [unloaded, root, true],
      [orphan, unloaded, false],
    ]);
  });

  it("leaves out side chats, except the one being viewed", () => {
    const sideChat = ThreadId.make("side-chat");
    const threads = [
      ...family,
      shell(sideChat, root, { relationshipToParent: "fork", sideChat: true }),
    ];

    expect(
      deriveThreadFamilyTree({ threads, threadId: root })?.nodes.some(
        (node) => node.threadId === sideChat,
      ),
    ).toBe(false);
    expect(
      deriveThreadFamilyTree({ threads, threadId: sideChat })?.nodes.some(
        (node) => node.threadId === sideChat,
      ),
    ).toBe(true);
  });

  it("shows the delegated task's status for a child that never ran a turn of its own", () => {
    const task = (childThreadId: ThreadId, status: string, parked = false) =>
      ({
        childThreadId,
        status,
        parked,
        startedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-01-01T00:05:00.000Z"),
      }) as never;
    const ranItself = ThreadId.make("ran-itself");
    const tree = deriveThreadFamilyTree({
      threads: [
        ...family,
        { ...shell(ranItself, root, { status: "failed" }), latestRunId: "run-1" } as never,
      ],
      threadId: root,
      subagents: [
        task(agentC, "failed"),
        task(grandchild, "idle", true),
        task(agentB, "completed"),
        task(ranItself, "completed"),
      ],
    });
    const statuses = new Map(tree?.nodes.map((node) => [node.threadId, node.status]));

    expect(statuses.get(agentC)).toBe("failed");
    expect(statuses.get(grandchild)).toBe("waiting");
    // Live activity and a finished run of the child's own both outrank the task record.
    expect(statuses.get(agentB)).toBe("running");
    expect(statuses.get(ranItself)).toBe("failed");
    expect(statuses.get(forkA)).toBe("idle");
  });

  it("draws a thread launched as a thread of its own under the thread that launched it", () => {
    const launched = ThreadId.make("launched");
    const launchedAgent = ThreadId.make("launched-agent");
    const unrelated = ThreadId.make("unrelated");
    const threads = [
      ...family,
      shell(launched, null, { rootThreadId: launched, createdAt: "2026-01-01T00:06:00.000Z" }),
      shell(launchedAgent, launched, { rootThreadId: launched }),
      shell(unrelated, null, { rootThreadId: unrelated }),
    ];
    const launches = [
      { threadId: launched, launchedFromThreadId: agentB },
      { threadId: unrelated, launchedFromThreadId: ThreadId.make("another-family") },
    ];
    const fromRoot = deriveThreadFamilyTree({ threads, threadId: root, launches });

    expect(fromRoot?.rootThreadId).toBe(root);
    expect(
      fromRoot?.nodes
        .filter((node) => [launched, launchedAgent, unrelated].includes(node.threadId))
        .map((node) => [node.threadId, node.parentThreadId, node.kind]),
    ).toEqual([
      [launched, agentB, "launched"],
      [launchedAgent, launched, "subagent"],
    ]);
    // A launched thread is the root of its own family, and still draws the whole orchestra.
    expect(deriveThreadFamilyTree({ threads, threadId: launchedAgent, launches })).toEqual(
      fromRoot,
    );
  });

  it("names an unloaded launcher from the launch record", () => {
    const launcher = ThreadId.make("unloaded-launcher");
    const launched = ThreadId.make("launched");
    const tree = deriveThreadFamilyTree({
      threads: [shell(launched, null, { rootThreadId: launched })],
      threadId: launched,
      launches: [{ threadId: launched, launchedFromThreadId: launcher, title: "Launcher" }],
    });

    expect(
      tree?.nodes.map((node) => [node.threadId, node.parentThreadId, node.kind, node.title]),
    ).toEqual([
      [launcher, null, "root", "Launcher"],
      [launched, launcher, "launched", `Title ${launched}`],
    ]);
    expect(tree?.nodes[0]?.missing).toBe(true);
  });

  it("has no tree for a thread that is not loaded", () => {
    expect(deriveThreadFamilyTree({ threads: family, threadId: ThreadId.make("gone") })).toBeNull();
  });

  it("compares trees by what a drawing shows", () => {
    const tree = deriveThreadFamilyTree({ threads: family, threadId: root });
    const again = deriveThreadFamilyTree({ threads: family, threadId: root });
    const renamed = deriveThreadFamilyTree({
      threads: family.map((thread) =>
        thread.id === agentC ? { ...thread, title: "New" } : thread,
      ),
      threadId: root,
    });

    expect(sameThreadFamilyTree(tree, again)).toBe(true);
    expect(sameThreadFamilyTree(tree, renamed)).toBe(false);
    expect(sameThreadFamilyTree(tree, null)).toBe(false);
  });
});
