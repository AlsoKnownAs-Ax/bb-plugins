// Run: node --test lib/families.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildForest,
  busyChildCount,
  countBelow,
  familyRows,
  familyThreads,
  isFinished,
  memberState,
  type FamilyThread,
  type FamilyView,
} from "./families.ts";

function thread(id: string, parentThreadId: string | null, extra: Partial<FamilyThread> = {}): FamilyThread {
  return {
    id,
    parentThreadId,
    originKind: null,
    status: "idle",
    runtimeStatus: "idle",
    hasPendingInteraction: false,
    ...extra,
  };
}

const active = { status: "active", runtimeStatus: "active" };
const noFailures = { hasFailed: () => false, verdictOf: () => undefined };
const byId = (a: FamilyThread, b: FamilyThread) => a.id.localeCompare(b.id);

function forest(threads: FamilyThread[], detachForks = true) {
  return buildForest(threads, { detachForks, compare: byId });
}

function workingView(extra: Partial<FamilyView> = {}): FamilyView {
  return {
    foldScope: "working",
    opensRoots: true,
    finishedFacts: noFailures,
    flipped: new Set(),
    activeThreadId: null,
    ...extra,
  };
}

function describe(rows: ReturnType<typeof familyRows<FamilyThread>>): string[] {
  return rows.map((row) =>
    row.kind === "thread" ? `${row.depth} ${row.node.thread.id}` : `${row.depth} ${row.count} finished`,
  );
}

test("an idle lead waits while a worker runs, and is quiet once it stops", () => {
  const [running] = forest([thread("lead", null), thread("w1", "lead", active), thread("w2", "lead")]);
  assert.equal(memberState(running, noFailures), "waiting");
  assert.equal(busyChildCount(running), 1);

  const [done] = forest([thread("lead", null), thread("w1", "lead")]);
  assert.equal(memberState(done, noFailures), "quiet");
});

test("a worker and its reviewer both running count as one worker", () => {
  const [lead] = forest([thread("lead", null), thread("w1", "lead", active), thread("review", "w1", active)]);
  assert.equal(busyChildCount(lead), 1);
});

test("a fork is its own family, and its children stay with it", () => {
  const threads = [thread("a", null), thread("fork", "a", { originKind: "fork" }), thread("review", "fork")];
  assert.deepEqual(forest(threads).map((root) => root.thread.id), ["a", "fork"]);
  assert.deepEqual(familyThreads(forest(threads)[1]).map(({ id }) => id), ["fork", "review"]);
  assert.equal(forest(threads, false).length, 1);
});

test("a child whose parent is missing becomes a root", () => {
  assert.deepEqual(forest([thread("w1", "archived")]).map((root) => root.thread.id), ["w1"]);
});

test("a failed reviewer keeps its worker out of the finished line", () => {
  const [lead] = forest([thread("lead", null), thread("w1", "lead"), thread("review", "w1")]);
  const facts = { ...noFailures, hasFailed: (id: string) => id === "review" };
  assert.equal(isFinished(lead.children[0], facts), false);
  assert.deepEqual(countBelow(lead, facts), {
    asking: 0,
    running: 0,
    failed: 1,
    blocked: 0,
    issues: 0,
    finished: 1,
  });
});

test("a verdict shows once the worker stops, and only PASS counts as finished", () => {
  const facts = { ...noFailures, verdictOf: (id: string) => (id === "w1" ? "ISSUES" as const : "PASS" as const) };
  const [lead] = forest([thread("lead", null), thread("w1", "lead"), thread("w2", "lead")]);
  assert.equal(memberState(lead.children[0], facts), "issues");
  assert.equal(isFinished(lead.children[1], facts), true);

  const [busy] = forest([thread("lead", null), thread("w1", "lead", active)]);
  assert.equal(memberState(busy.children[0], facts), "running");
});

test("finished workers gather in one line and reviewers fold into their worker", () => {
  const [lead] = forest([
    thread("lead", null),
    thread("w1", "lead"),
    thread("w2", "lead", active),
    thread("w2-review", "w2"),
    thread("w3", "lead"),
  ]);
  assert.deepEqual(describe(familyRows(lead, workingView())), ["0 lead", "1 w2", "1 2 finished"]);

  const opened = workingView({ flipped: new Set(["working:lead:finished", "working:w2"]) });
  assert.deepEqual(describe(familyRows(lead, opened)), [
    "0 lead",
    "1 w2",
    "2 1 finished",
    "1 2 finished",
    "1 w1",
    "1 w3",
  ]);
});

test("the open thread shows through folds", () => {
  const [lead] = forest([thread("lead", null), thread("w1", "lead"), thread("w2", "lead"), thread("r2", "w2")]);
  const folded = workingView({ flipped: new Set(["working:lead"]), activeThreadId: "r2" });
  assert.deepEqual(describe(familyRows(lead, folded)), ["0 lead", "1 w2", "2 r2"]);
});

test("a project shows families folded", () => {
  const [lead] = forest([thread("lead", null), thread("w1", "lead")]);
  const view: FamilyView = { foldScope: "project", opensRoots: false, flipped: new Set(), activeThreadId: null };
  assert.deepEqual(describe(familyRows(lead, view)), ["0 lead"]);
});

test("connector lines stop at the last row of a level", () => {
  const [lead] = forest([
    thread("lead", null),
    thread("w1", "lead", active),
    thread("w2", "lead", active),
    thread("r1", "w1", active),
  ]);
  const rows = familyRows(lead, workingView({ flipped: new Set(["working:w1"]) }));
  assert.deepEqual(rows.map((row) => row.guides), [[], [true], [true, false], [false]]);
});
