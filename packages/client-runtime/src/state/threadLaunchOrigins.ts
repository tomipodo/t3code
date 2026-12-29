import { TurnItemId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadReference,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { request } from "../rpc/client.ts";
import { createEnvironmentQueryAtomFamily, selectEnvironmentQueryData } from "./runtime.ts";

/**
 * A launched thread's first message is the launch prompt, whose id is the thread's own, and it
 * names the thread that sent it. Threads launched before servers recorded `launchedFrom` have
 * only this.
 */
const launchMessageItemId = (threadId: ThreadId) =>
  TurnItemId.make(`turn-item:message:${encodeURIComponent(threadId)}`);

/**
 * `launchedFrom` is not on shells, so a thread's launcher is read from its own record, without
 * its transcript. The launcher never changes, so one read lasts.
 */
export function createThreadLaunchOriginAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  const originQueryAtom = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:orchestration:thread-launch-origin",
    staleTimeMs: Number.POSITIVE_INFINITY,
    idleTtlMs: 10 * 60_000,
    execute: Effect.fn("ThreadLaunchOrigins.read")(function* (input: {
      readonly threadId: ThreadId;
    }) {
      const projection = yield* request(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, {
        threadId: input.threadId,
        fields: [],
      }).pipe(
        Effect.catchTags({ OrchestrationV2GetThreadProjectionError: () => Effect.succeed(null) }),
      );
      if (projection === null) return null;
      if (projection.thread.launchedFrom !== undefined) return projection.thread.launchedFrom;
      const launchMessage = yield* request(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
        threadId: input.threadId,
        itemId: launchMessageItemId(input.threadId),
      }).pipe(
        Effect.map((result) => result.item),
        Effect.orElseSucceed(() => null),
      );
      return launchMessage?.type === "user_message" &&
        launchMessage.createdBy === "agent" &&
        launchMessage.senderThreadId !== undefined
        ? { threadId: launchMessage.senderThreadId }
        : null;
    }),
  });

  const originAtom = Atom.family((key: string) => {
    const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
    return Atom.make((get): OrchestrationV2ThreadReference | null =>
      selectEnvironmentQueryData(get(originQueryAtom({ environmentId, input: { threadId } }))),
    ).pipe(Atom.withLabel(`environment-thread-launch-origin:${key}`));
  });

  return {
    /** The thread that launched `threadId`, or null: not launched, not read yet, or unreadable. */
    originAtom: (environmentId: EnvironmentId, threadId: ThreadId) =>
      originAtom(JSON.stringify([environmentId, threadId])),
  };
}
