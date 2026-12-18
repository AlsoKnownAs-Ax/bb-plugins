// Run: node --test lib/decision-log.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { logsByLead, parseDecisionLog } from "./decision-log.ts";

const HEADER = "n\twhen\tkind\tticket\twhat\tevidence\tsettles";

function parse(...rows: [kind: string, ticket: string, what: string, evidence: string, settles?: string][]) {
  const lines = [HEADER];
  for (const [kind, ticket, what, evidence, settles = "-"] of rows) {
    lines.push([lines.length, "2026-12-18T15:39Z", kind, ticket, what, evidence, settles].join("\t"));
  }
  return parseDecisionLog("onboarding", `${lines.join("\n")}\n`);
}

test("a report's verdict lands on the ticket's worker, the latest one winning", () => {
  const log = parse(
    ["launch", "TASK-1", "Worker launched", "thr_aaa, branch x"],
    ["report", "TASK-1", "One check unmet", "ISSUES, abc123"],
    ["report", "TASK-1", "All met", "PASS, def456, PR #1"],
  );
  assert.deepEqual(log.verdicts, { thr_aaa: "PASS" });
});

test("a replacement worker starts without the old worker's verdict", () => {
  const log = parse(
    ["launch", "TASK-1", "Launched", "thr_aaa"],
    ["report", "TASK-1", "Stuck", "BLOCKED"],
    ["launch", "TASK-1", "Replacement", "thr_bbb, trail in thr_aaa"],
  );
  assert.deepEqual(log.verdicts, { thr_aaa: "BLOCKED" });
  assert.deepEqual(log.launchedThreadIds, ["thr_aaa", "thr_bbb"]);
});

test("a merge, a correction or an unreadable report clears the verdict", () => {
  const launch: [string, string, string, string] = ["launch", "TASK-1", "Launched", "thr_aaa"];
  const issues: [string, string, string, string] = ["report", "TASK-1", "Unmet", "ISSUES"];
  assert.deepEqual(parse(launch, issues, ["merge", "TASK-1", "Merged", "PR #1"]).verdicts, {});
  assert.deepEqual(parse(launch, issues, ["correction", "TASK-1", "Was fine", "CI", "2"]).verdicts, {});
  assert.deepEqual(parse(launch, issues, ["report", "TASK-1", "Looks ok", "unverified"]).verdicts, {});
});

test("a question stays open until a row settles it", () => {
  const log = parse(
    ["ask", "TASK-1", "Merge TASK-1?", "yes"],
    ["ask", "-", "Split the PR?", "no"],
    ["decision", "TASK-1", "Merge approved", "'ok'", "1"],
  );
  assert.deepEqual(log.questions, [{ ticket: null, text: "Split the PR?" }]);
});

test("malformed rows and empty files are skipped", () => {
  const log = parseDecisionLog("x", `${HEADER}\nnot a row\n1\tbad\n`);
  assert.deepEqual(log, { initiative: "x", launchedThreadIds: [], verdicts: {}, questions: [], updatedAt: 0 });
});

test("a log follows its latest worker's parent to the new lead", () => {
  const log = parse(["launch", "TASK-1", "a", "thr_aaa"], ["launch", "TASK-2", "b", "thr_bbb"]);
  const parents: Record<string, string> = { thr_aaa: "old", thr_bbb: "new" };
  assert.deepEqual([...logsByLead([log], (id) => parents[id]).keys()], ["new"]);
  assert.deepEqual([...logsByLead([log], (id) => (id === "thr_aaa" ? "old" : undefined)).keys()], ["old"]);
});
