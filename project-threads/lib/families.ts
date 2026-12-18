// Groups threads into families (a parent and everything spawned under it) and
// decides what the sidebar shows for each one. Pure, so it can be tested
// without bb.

import type { Verdict } from "./decision-log";

export interface FamilyThread {
  id: string;
  parentThreadId: string | null;
  originKind: "fork" | null;
  status: string;
  runtimeStatus: string;
  hasPendingInteraction: boolean;
}

export interface ThreadNode<T extends FamilyThread> {
  thread: T;
  children: ThreadNode<T>[];
}

/**
 * `waiting` is an idle thread with something still running under it, which is
 * what a lead looks like between its workers' reports.
 */
export type MemberState =
  | "asking"
  | "running"
  | "failed"
  | "waiting"
  | "blocked"
  | "issues"
  | "quiet";

export interface FamilyFacts {
  /** The thread's last run failed and the user hasn't settled it. */
  hasFailed: (threadId: string) => boolean;
  /** What a worker last reported, from its lead's decision log. */
  verdictOf: (threadId: string) => Verdict | undefined;
}

export interface FamilyCounts {
  asking: number;
  running: number;
  failed: number;
  blocked: number;
  issues: number;
  finished: number;
}

const BUSY_STATUSES = new Set(["starting", "active", "stopping"]);
const BUSY_RUNTIME = new Set(["provisioning", "waiting-for-host"]);

export function isBusy(thread: FamilyThread): boolean {
  return BUSY_STATUSES.has(thread.status) || BUSY_RUNTIME.has(thread.runtimeStatus);
}

/**
 * Trees of threads whose parent is also in `threads`. With `detachForks`, a
 * fork starts its own tree: the user drives it, not the thread it came from.
 */
export function buildForest<T extends FamilyThread>(
  threads: readonly T[],
  options: { detachForks: boolean; compare: (a: T, b: T) => number },
): ThreadNode<T>[] {
  const nodes = new Map<string, ThreadNode<T>>();
  for (const thread of threads) {
    nodes.set(thread.id, { thread, children: [] });
  }

  const roots: ThreadNode<T>[] = [];
  for (const node of nodes.values()) {
    const { parentThreadId, originKind } = node.thread;
    const isDetached = options.detachForks && originKind === "fork";
    const parent =
      parentThreadId === null || isDetached ? undefined : nodes.get(parentThreadId);
    if (parent === undefined) {
      roots.push(node);
    } else {
      parent.children.push(node);
    }
  }

  const compareNodes = (a: ThreadNode<T>, b: ThreadNode<T>) =>
    options.compare(a.thread, b.thread);
  roots.sort(compareNodes);
  for (const node of nodes.values()) {
    node.children.sort(compareNodes);
  }
  return roots;
}

/** The node's thread and every thread below it. */
export function familyThreads<T extends FamilyThread>(node: ThreadNode<T>): T[] {
  const members = [node.thread];
  for (const child of node.children) {
    members.push(...familyThreads(child));
  }
  return members;
}

export function hasBusyMember<T extends FamilyThread>(node: ThreadNode<T>): boolean {
  return familyThreads(node).some(isBusy);
}

/** How many direct children still have work running, in themselves or below. */
export function busyChildCount<T extends FamilyThread>(node: ThreadNode<T>): number {
  return node.children.filter(hasBusyMember).length;
}

export function memberState<T extends FamilyThread>(
  node: ThreadNode<T>,
  facts: FamilyFacts,
): MemberState {
  if (node.thread.hasPendingInteraction) return "asking";
  if (isBusy(node.thread)) return "running";
  if (facts.hasFailed(node.thread.id)) return "failed";
  if (busyChildCount(node) > 0) return "waiting";
  const verdict = facts.verdictOf(node.thread.id);
  if (verdict === "BLOCKED") return "blocked";
  if (verdict === "ISSUES") return "issues";
  return "quiet";
}

/** Nothing in this subtree runs or needs a look. */
export function isFinished<T extends FamilyThread>(
  node: ThreadNode<T>,
  facts: FamilyFacts,
): boolean {
  if (memberState(node, facts) !== "quiet") return false;
  return node.children.every((child) => isFinished(child, facts));
}

/** States of everything below `node`, each thread counted once. */
export function countBelow<T extends FamilyThread>(
  node: ThreadNode<T>,
  facts: FamilyFacts,
): FamilyCounts {
  const counts: FamilyCounts = {
    asking: 0,
    running: 0,
    failed: 0,
    blocked: 0,
    issues: 0,
    finished: 0,
  };
  const visit = (child: ThreadNode<T>) => {
    const state = memberState(child, facts);
    // What a waiting thread waits on is counted itself.
    if (state === "quiet") counts.finished += 1;
    else if (state !== "waiting") counts[state] += 1;
    child.children.forEach(visit);
  };
  node.children.forEach(visit);
  return counts;
}

export interface RowPosition {
  depth: number;
  /** Per level above the row: whether that level's line continues below it. */
  guides: boolean[];
}

export type FamilyRow<T extends FamilyThread> =
  | (RowPosition & {
      kind: "thread";
      node: ThreadNode<T>;
      foldKey: string;
      isOpen: boolean;
      /** Rows follow one level deeper, so the line starts here. */
      hasRowsBelow: boolean;
    })
  | (RowPosition & {
      kind: "finished";
      foldKey: string;
      isOpen: boolean;
      count: number;
    });

export interface FamilyView {
  /** Keeps Working and project folds apart, so a settled family folds. */
  foldScope: string;
  opensRoots: boolean;
  /** Set to gather finished children into one line. */
  finishedFacts?: FamilyFacts;
  /** Fold keys the user flipped from their default. */
  flipped: ReadonlySet<string>;
  activeThreadId: string | null;
}

/** The rows to draw for one family, top to bottom. */
export function familyRows<T extends FamilyThread>(
  root: ThreadNode<T>,
  view: FamilyView,
): FamilyRow<T>[] {
  const rows: FamilyRow<T>[] = [];
  const holdsActive = (node: ThreadNode<T>) =>
    familyThreads(node).some(({ id }) => id === view.activeThreadId);

  const addNode = (node: ThreadNode<T>, depth: number, guides: boolean[]) => {
    const foldKey = `${view.foldScope}:${node.thread.id}`;
    const opensByDefault = view.opensRoots && depth === 0;
    const isOpen = opensByDefault !== view.flipped.has(foldKey);

    const shown: ThreadNode<T>[] = [];
    const finished: ThreadNode<T>[] = [];
    for (const child of node.children) {
      if (!isOpen) {
        // The open thread stays reachable through its parent's fold.
        if (holdsActive(child)) shown.push(child);
      } else if (view.finishedFacts && isFinished(child, view.finishedFacts)) {
        finished.push(child);
      } else {
        shown.push(child);
      }
    }

    const finishedKey = `${foldKey}:finished`;
    const finishedOpen = view.flipped.has(finishedKey);
    const finishedShown = finished.filter((child) => finishedOpen || holdsActive(child));

    const childCount = shown.length + (finished.length > 0 ? 1 : 0) + finishedShown.length;
    rows.push({
      kind: "thread",
      node,
      depth,
      guides,
      foldKey,
      isOpen,
      hasRowsBelow: childCount > 0,
    });

    let added = 0;
    const nextGuides = () => {
      added += 1;
      return [...guides, added < childCount];
    };
    for (const child of shown) {
      addNode(child, depth + 1, nextGuides());
    }
    if (finished.length > 0) {
      rows.push({
        kind: "finished",
        depth: depth + 1,
        guides: nextGuides(),
        foldKey: finishedKey,
        isOpen: finishedOpen,
        count: finished.length,
      });
    }
    for (const child of finishedShown) {
      addNode(child, depth + 1, nextGuides());
    }
  };

  addNode(root, 0, []);
  return rows;
}
