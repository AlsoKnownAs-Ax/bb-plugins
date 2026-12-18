// Reads the decision log a lead keeps at `.scratch/<initiative>/decisions.tsv`
// (the show-me-your-work skill's log.sh writes it). Anything unexpected is
// skipped, so a hand-edited log shows less rather than something wrong.

export type Verdict = "PASS" | "ISSUES" | "BLOCKED";

export interface DecisionLog {
  initiative: string;
  /** Workers in launch order, latest last. */
  launchedThreadIds: string[];
  /** Each worker's latest verdict, while its ticket is unmerged. */
  verdicts: Record<string, Verdict>;
  /** Questions to the user that no later row settles. */
  questions: { ticket: string | null; text: string }[];
  /** Epoch ms of the last row; 0 when unreadable. */
  updatedAt: number;
}

interface LogRow {
  number: string;
  when: string;
  kind: string;
  ticket: string;
  what: string;
  evidence: string;
  settles: string;
}

const THREAD_ID = /\bthr_[a-z0-9]+\b/;
const VERDICT = /\b(PASS|ISSUES|BLOCKED)\b/;

function parseRows(tsv: string): LogRow[] {
  const rows: LogRow[] = [];
  for (const line of tsv.split(/\r?\n/)) {
    const fields = line.split("\t");
    if (fields.length !== 7 || !/^\d+$/.test(fields[0])) continue;
    const [number, when, kind, ticket, what, evidence, settles] = fields;
    rows.push({ number, when, kind, ticket, what, evidence, settles });
  }
  return rows;
}

function findVerdict(row: LogRow): Verdict | undefined {
  const match = VERDICT.exec(row.evidence) ?? VERDICT.exec(row.what);
  return match?.[1] as Verdict | undefined;
}

export function parseDecisionLog(initiative: string, tsv: string): DecisionLog {
  const rows = parseRows(tsv);
  const launchedThreadIds: string[] = [];
  const workerOfTicket = new Map<string, string>();
  const workerOfReport = new Map<string, string>();
  const verdicts = new Map<string, Verdict>();
  const openAsks = new Map<string, LogRow>();

  for (const row of rows) {
    openAsks.delete(row.settles);

    if (row.kind === "ask") {
      openAsks.set(row.number, row);
    } else if (row.kind === "launch") {
      const threadId = THREAD_ID.exec(row.evidence)?.[0];
      if (threadId === undefined) continue;
      launchedThreadIds.push(threadId);
      if (row.ticket !== "-") workerOfTicket.set(row.ticket, threadId);
    } else if (row.kind === "report") {
      const named = THREAD_ID.exec(row.evidence)?.[0];
      const worker =
        named !== undefined && launchedThreadIds.includes(named)
          ? named
          : workerOfTicket.get(row.ticket);
      if (worker === undefined) continue;
      workerOfReport.set(row.number, worker);
      const verdict = findVerdict(row);
      // An unreadable report still replaces the one before it.
      if (verdict === undefined) verdicts.delete(worker);
      else verdicts.set(worker, verdict);
    } else if (row.kind === "correction") {
      const worker = workerOfReport.get(row.settles);
      if (worker !== undefined) verdicts.delete(worker);
    } else if (row.kind === "merge") {
      const worker = workerOfTicket.get(row.ticket);
      if (worker !== undefined) verdicts.delete(worker);
    }
  }

  const questions: DecisionLog["questions"] = [];
  for (const ask of openAsks.values()) {
    questions.push({ ticket: ask.ticket === "-" ? null : ask.ticket, text: ask.what });
  }

  return {
    initiative,
    launchedThreadIds,
    verdicts: Object.fromEntries(verdicts),
    questions,
    updatedAt: Date.parse(rows.at(-1)?.when ?? "") || 0,
  };
}

/**
 * The log each lead is running now. A log belongs to the parent of its latest
 * worker, so it follows the initiative when another thread takes over as lead.
 */
export function logsByLead(
  logs: readonly DecisionLog[],
  parentOf: (threadId: string) => string | null | undefined,
): Map<string, DecisionLog> {
  const byLead = new Map<string, DecisionLog>();
  for (const log of logs) {
    for (const threadId of [...log.launchedThreadIds].reverse()) {
      const lead = parentOf(threadId);
      if (!lead) continue;
      const current = byLead.get(lead);
      if (current === undefined || current.updatedAt < log.updatedAt) {
        byLead.set(lead, log);
      }
      break;
    }
  }
  return byLead;
}
