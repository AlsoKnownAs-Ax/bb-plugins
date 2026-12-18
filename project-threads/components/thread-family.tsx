// Draws one thread family: the parent row, its workers on connector lines, and
// the "N finished" line. The look (connector lines, dots, hover strip) is
// adapted from Thread Tree by Dmitrii Maksimov; see THIRD_PARTY_NOTICES.md.
import type { ReactNode } from "react";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useThreadActions as useThreadActions,
  ThreadTitle,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
} from "@get-bb/plugin-sdk/app";
import type {
  experimental_useProviders,
  PluginSidebarThread,
  PluginThreadActionTarget,
} from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import type { DecisionLog } from "@/lib/decision-log";
import {
  busyChildCount,
  countBelow,
  familyRows,
  hasBusyMember,
  memberState,
  type FamilyCounts,
  type FamilyFacts,
  type FamilyRow,
  type FamilyView,
  type MemberState,
  type ThreadNode,
} from "@/lib/families";

export type ProvidersById = ReadonlyMap<
  string,
  ReturnType<typeof experimental_useProviders>["providers"][number]
>;

/** What every row of a list shares. */
export interface RowContext {
  providers: ProvidersById;
  isCompactViewport: boolean;
  onNavigate: () => void;
  onToggleFold: (foldKey: string) => void;
}

/** Present while the family is in Working. */
export interface WorkingFamily {
  facts: FamilyFacts;
  /** The decision log the parent keeps as a lead. */
  log: DecisionLog | undefined;
  projectName: string | undefined;
  onSettle: () => void;
}

const ROW_PAD_PX = 8;
const INDENT_PX = 22;
/** From a row's indent to the middle of its status dot. */
const DOT_CENTER_PX = 8;
/** Vertical space between rows, which continuing lines reach across. */
const ROW_GAP_PX = 2;
const FINISHED_ROW_HEIGHT_PX = 24;

function rowHeightPx(isCompactViewport: boolean, hasSubtitle: boolean): number {
  return (isCompactViewport ? 40 : 32) + (hasSubtitle ? 12 : 0);
}

function indentPx(depth: number): number {
  return ROW_PAD_PX + depth * INDENT_PX;
}

function relativeTime(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  const w = Math.floor(d / 7);
  if (w < 5) return `${w}w`;
  return `${Math.floor(d / 30)}mo`;
}

function toActionTarget(thread: PluginSidebarThread): PluginThreadActionTarget {
  const env = thread.environment;
  return {
    ...thread,
    environment:
      env === null || env.id === null ? null : { id: env.id, path: env.path },
  };
}

// ---------------------------------------------------------------- pieces

/** Straight lines through levels that continue, an elbow into this row. */
function Connectors({
  depth,
  guides,
  hasRowsBelow,
  centerPx,
}: {
  depth: number;
  guides: readonly boolean[];
  hasRowsBelow: boolean;
  centerPx: number;
}) {
  const line = "pointer-events-none absolute border-sidebar-foreground/20";
  const lineX = (level: number) => indentPx(level) + DOT_CENTER_PX;
  const ownLevel = depth - 1;

  return (
    <>
      {guides.map((continues, level) =>
        continues ? (
          <span
            key={level}
            aria-hidden
            className={cn(line, "border-l")}
            style={{ left: lineX(level), top: 0, bottom: -ROW_GAP_PX }}
          />
        ) : null,
      )}
      {depth > 0 ? (
        <span
          aria-hidden
          className={cn(line, "top-0 rounded-bl-md border-b border-l")}
          style={{
            left: lineX(ownLevel),
            height: centerPx,
            width: INDENT_PX - DOT_CENTER_PX - 2,
          }}
        />
      ) : null}
      {hasRowsBelow ? (
        <span
          aria-hidden
          className={cn(line, "border-l")}
          style={{ left: lineX(depth), top: centerPx + 8, bottom: -ROW_GAP_PX }}
        />
      ) : null}
    </>
  );
}

type DotTone = "asking" | "running" | "failed" | "issues" | "done" | "idle";

const DOT_CLASS: Record<DotTone, string> = {
  asking: "size-2 bg-attention",
  running: "size-2 bg-blue-500 motion-safe:animate-pulse",
  failed: "size-2 bg-destructive",
  issues: "size-2 bg-amber-500",
  done: "size-2 bg-success",
  idle: "size-1 bg-sidebar-foreground/30",
};

function Dot({ tone }: { tone: DotTone }) {
  return <span aria-hidden className={cn("shrink-0 rounded-full", DOT_CLASS[tone])} />;
}

/** The dot for a thread's own state, or bb's glyph for states a dot can't tell apart. */
function StatusMark({
  thread,
  state,
}: {
  thread: PluginSidebarThread;
  state: MemberState;
}) {
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const rowStatus = useSidebarThreadRowStatus(thread.id);

  if (state === "asking") return <Dot tone="asking" />;
  if (state === "failed" || state === "blocked") return <Dot tone="failed" />;
  if (state === "issues") return <Dot tone="issues" />;
  if (rowStatus !== null) {
    return <ThreadStatusGlyph indicator="none" rowStatus={rowStatus} size="compact" />;
  }
  if (state === "running") return <Dot tone="running" />;
  if (hasUnsubmittedDraft && thread.indicator === "none") {
    return <ThreadStatusGlyph indicator="draft" size="compact" />;
  }
  if (thread.indicator === "unread-error") return <Dot tone="failed" />;
  if (thread.indicator === "unread-success") return <Dot tone="done" />;
  if (thread.indicator === "none") return <Dot tone="idle" />;
  return <ThreadStatusGlyph indicator={thread.indicator} size="compact" />;
}

interface SubtitlePart {
  key: string;
  text: string;
  className?: string;
}

const ISSUES_TEXT = "text-amber-600 dark:text-amber-400";

function countParts(counts: FamilyCounts, includeQuiet: boolean): SubtitlePart[] {
  const parts: SubtitlePart[] = [];
  if (counts.asking > 0) {
    parts.push({ key: "asking", text: `${counts.asking} asking`, className: "text-attention" });
  }
  if (counts.failed > 0) {
    parts.push({ key: "failed", text: `${counts.failed} failed`, className: "text-destructive" });
  }
  if (counts.blocked > 0) {
    parts.push({ key: "blocked", text: `${counts.blocked} blocked`, className: "text-destructive" });
  }
  if (counts.issues > 0) {
    parts.push({ key: "issues", text: `${counts.issues} with issues`, className: ISSUES_TEXT });
  }
  if (includeQuiet && counts.running > 0) {
    parts.push({ key: "running", text: `${counts.running} working` });
  }
  if (includeQuiet && counts.finished > 0) {
    parts.push({ key: "finished", text: `${counts.finished} finished` });
  }
  return parts;
}

/** A top-level Working row's second line: what needs the user first, since it truncates. */
function workingSubtitle(
  { log, projectName }: WorkingFamily,
  counts: FamilyCounts,
  isOpen: boolean,
): SubtitlePart[] {
  const parts: SubtitlePart[] = [];
  const questionCount = log?.questions.length ?? 0;
  if (questionCount > 0) {
    parts.push({
      key: "questions",
      text: questionCount === 1 ? "1 question" : `${questionCount} questions`,
      className: "text-attention",
    });
  }
  parts.push(...countParts(counts, !isOpen));
  if (log !== undefined) parts.push({ key: "initiative", text: log.initiative });
  if (projectName !== undefined) parts.push({ key: "project", text: projectName });
  return parts;
}

/** A folded parent's children by state, as dots with numbers. */
function FoldedCounts({ counts }: { counts: FamilyCounts }) {
  const label = countParts(counts, true)
    .map(({ text }) => text)
    .join(", ");
  const items: { tone: DotTone; count: number }[] = [
    { tone: "asking", count: counts.asking },
    { tone: "failed", count: counts.failed + counts.blocked },
    { tone: "issues", count: counts.issues },
    { tone: "running", count: counts.running },
    { tone: "idle", count: counts.finished },
  ];
  return (
    <span
      title={label}
      aria-label={label}
      className="flex shrink-0 items-center gap-1.5 text-2xs tabular-nums text-sidebar-foreground/50"
    >
      {items.map(({ tone, count }) =>
        count > 0 ? (
          <span key={tone} className="flex items-center gap-1">
            <Dot tone={tone} />
            {count}
          </span>
        ) : null,
      )}
    </span>
  );
}

const actionButton =
  "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-foreground/60 outline-none hover:bg-sidebar-foreground/10 hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-sidebar-ring";

function SettleButton({ title, onSettle }: { title: string; onSettle: () => void }) {
  return (
    <button
      type="button"
      onClick={onSettle}
      title="Settle — move back to project"
      aria-label={`Settle ${title}`}
      className={actionButton}
    >
      <Icon name="Check" aria-hidden className="size-3.5" />
    </button>
  );
}

/** Covers the row's right end on hover or keyboard focus. */
function HoverActions({
  target,
  isActive,
  settle,
}: {
  target: PluginThreadActionTarget;
  isActive: boolean;
  settle: ReactNode;
}) {
  const [archive] = useThreadActions(target, { keys: ["bb--core/archive"] });
  return (
    <span
      className={cn(
        "pointer-events-none invisible absolute inset-y-0 right-0 flex items-center rounded-r-md opacity-0",
        "group-hover/row:pointer-events-auto group-hover/row:visible group-hover/row:opacity-100",
        "group-has-[:focus-visible]/row:pointer-events-auto group-has-[:focus-visible]/row:visible group-has-[:focus-visible]/row:opacity-100",
        "has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:visible has-[[data-state=open]]:opacity-100",
        isActive
          ? "[--row-fade:var(--sidebar-accent)]"
          : "[--row-fade:color-mix(in_oklab,var(--sidebar-accent)_60%,var(--sidebar))]",
      )}
    >
      <span
        aria-hidden
        className="h-full w-6 [background:linear-gradient(to_right,transparent,var(--row-fade))]"
      />
      <span className="flex h-full items-center gap-0.5 rounded-r-md bg-[var(--row-fade)] pr-1">
        {archive ? (
          <button
            type="button"
            onClick={() => void archive.action.run()}
            title="Archive"
            aria-label="Archive thread"
            className={actionButton}
          >
            <Icon name="Archive" aria-hidden className="size-3.5" />
          </button>
        ) : null}
        <ThreadActionsMenu
          thread={target}
          align="start"
          trigger={(props) => (
            <button
              type="button"
              title="Thread actions"
              aria-label="Thread actions"
              {...props}
              className={actionButton}
            >
              <Icon name="MoreHorizontal" fallback="Ellipsis" aria-hidden className="size-3.5" />
            </button>
          )}
        />
        {/* Last, so it stays where the row draws it at rest. */}
        {settle}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------- rows

interface RowStatusText {
  text: string;
  className: string;
}

function statusText(
  node: ThreadNode<PluginSidebarThread>,
  state: MemberState,
  canSettle: boolean,
  facts: FamilyFacts,
): RowStatusText | null {
  if (state === "failed") return { text: "Failed", className: "text-destructive" };
  if (state === "waiting") {
    return {
      text: `Waiting on ${busyChildCount(node)}`,
      className: "text-sidebar-foreground/60",
    };
  }
  if (state === "blocked") return { text: "BLOCKED", className: "text-destructive" };
  if (state === "issues") return { text: "ISSUES", className: ISSUES_TEXT };
  if (canSettle) return { text: "Ready", className: "text-success" };
  if (state === "quiet" && facts.verdictOf(node.thread.id) === "PASS") {
    return { text: "PASS", className: "text-success" };
  }
  return null;
}

type ThreadFamilyRow = Extract<FamilyRow<PluginSidebarThread>, { kind: "thread" }>;

/** Outside Working, rows show only what bb itself reports. */
const NO_FACTS: FamilyFacts = { hasFailed: () => false, verdictOf: () => undefined };

function ThreadRow({
  row,
  isActive,
  working,
  context,
}: {
  row: ThreadFamilyRow;
  isActive: boolean;
  working: WorkingFamily | undefined;
  context: RowContext;
}) {
  const { node, depth, foldKey, isOpen } = row;
  const { thread } = node;
  const shortcut = useSidebarThreadShortcut(thread.id);
  const target = toActionTarget(thread);

  const facts = working?.facts ?? NO_FACTS;
  const state = memberState(node, facts);
  const counts = countBelow(node, facts);
  const isRoot = depth === 0;
  const canSettle =
    working !== undefined && isRoot && state !== "asking" && !hasBusyMember(node);
  const status = statusText(node, state, canSettle, facts);
  const isQuietWorker = working !== undefined && !isRoot && state === "quiet";

  const subtitleParts =
    working !== undefined && isRoot ? workingSubtitle(working, counts, isOpen) : [];
  const hasSubtitle = subtitleParts.length > 0;
  const heightPx = rowHeightPx(context.isCompactViewport, hasSubtitle);

  const provider = context.providers.get(thread.providerId);
  const providerName = provider?.displayName ?? thread.providerId;
  const age = relativeTime(Math.max(thread.latestAttentionAt, thread.updatedAt));
  const tooltip = [
    thread.displayTitle,
    thread.environment?.branchName ? `Branch: ${thread.environment.branchName}` : null,
    `Provider: ${providerName}`,
    `Last activity: ${age}`,
    ...(isRoot ? (working?.log?.questions ?? []) : []).map(
      ({ ticket, text }) => `Question${ticket === null ? "" : ` (${ticket})`}: ${text}`,
    ),
  ]
    .filter((line) => line !== null)
    .join("\n");
  const stateLabel = status?.text ?? thread.indicatorLabel;

  const mark = <StatusMark thread={thread} state={state} />;
  const settle =
    canSettle && working !== undefined ? (
      <SettleButton title={thread.displayTitle} onSettle={working.onSettle} />
    ) : null;

  return (
    <ThreadActionsContextMenu thread={target}>
      <div
        title={tooltip}
        className={cn(
          "group/row relative flex items-center gap-2 rounded-md text-sm text-sidebar-foreground/90 select-none",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "hover:bg-sidebar-accent/60",
        )}
        style={{ height: heightPx, paddingLeft: indentPx(depth), paddingRight: 8 }}
      >
        <Connectors
          depth={depth}
          guides={row.guides}
          hasRowsBelow={row.hasRowsBelow}
          centerPx={heightPx / 2}
        />
        {node.children.length > 0 ? (
          <button
            type="button"
            onClick={() => context.onToggleFold(foldKey)}
            aria-expanded={isOpen}
            aria-label={`${isOpen ? "Hide" : "Show"} threads under ${thread.displayTitle}`}
            className="group/fold relative z-[1] flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-sidebar-foreground/60 outline-none hover:bg-sidebar-foreground/10 hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-sidebar-ring"
          >
            <span className="flex items-center justify-center group-hover/row:hidden group-focus-visible/fold:hidden">
              {mark}
            </span>
            <Icon
              name="ChevronRight"
              aria-hidden
              className={cn(
                "hidden size-3.5 group-hover/row:block group-focus-visible/fold:block",
                isOpen && "rotate-90",
              )}
            />
          </button>
        ) : (
          <span className="flex size-4 shrink-0 items-center justify-center">{mark}</span>
        )}
        <a
          href={thread.href}
          onClick={context.onNavigate}
          data-sidebar-thread-shortcut-target=""
          data-sidebar-thread-id={thread.id}
          aria-label={
            stateLabel ? `${thread.displayTitle}, ${stateLabel}` : thread.displayTitle
          }
          aria-current={isActive ? "page" : undefined}
          aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
          className={cn(
            "flex h-full min-w-0 flex-1 flex-col justify-center rounded-md leading-tight outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring",
            isQuietWorker && !isActive && "opacity-60",
          )}
        >
          <span
            className={cn(
              "truncate",
              thread.isUnread && !isQuietWorker && "font-semibold text-sidebar-foreground",
            )}
          >
            <ThreadTitle threadId={thread.id} />
          </span>
          {hasSubtitle ? (
            <span className="mt-0.5 truncate text-2xs text-sidebar-foreground/50">
              {subtitleParts.map((part, index) => (
                <span key={part.key}>
                  {index > 0 ? " · " : null}
                  <span className={part.className}>{part.text}</span>
                </span>
              ))}
            </span>
          ) : null}
        </a>

        {!isOpen && node.children.length > 0 && !hasSubtitle ? (
          <FoldedCounts counts={counts} />
        ) : null}
        {shortcut !== null ? (
          <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-border/80 bg-background/95 px-1.5 font-mono text-[10px] font-medium tracking-tight text-foreground shadow-sm">
            {shortcut.label}
          </span>
        ) : status !== null ? (
          <span
            role="status"
            className={cn(
              "flex shrink-0 items-center gap-0.5 text-2xs font-medium tabular-nums",
              settle !== null && "-mr-1",
              status.className,
            )}
          >
            {status.text}
            {settle}
          </span>
        ) : (
          <span className="flex shrink-0 items-center gap-2 text-2xs tabular-nums text-sidebar-foreground/45">
            <ProviderIcon
              providerKind="agent"
              provider={provider ?? { id: thread.providerId }}
              aria-label={providerName}
              className="size-3.5"
            />
            <span className="min-w-5 text-right">{age}</span>
          </span>
        )}
        {context.isCompactViewport ? null : (
          <HoverActions target={target} isActive={isActive} settle={settle} />
        )}
      </div>
    </ThreadActionsContextMenu>
  );
}

function FinishedRow({
  row,
  context,
}: {
  row: Extract<FamilyRow<PluginSidebarThread>, { kind: "finished" }>;
  context: RowContext;
}) {
  return (
    <div
      className="relative flex items-center"
      style={{ height: FINISHED_ROW_HEIGHT_PX, paddingLeft: indentPx(row.depth) }}
    >
      <Connectors
        depth={row.depth}
        guides={row.guides}
        hasRowsBelow={false}
        centerPx={FINISHED_ROW_HEIGHT_PX / 2}
      />
      <button
        type="button"
        onClick={() => context.onToggleFold(row.foldKey)}
        aria-expanded={row.isOpen}
        className="flex h-5 cursor-pointer items-center gap-1 rounded-md px-1 text-2xs tabular-nums text-sidebar-foreground/50 outline-none hover:bg-sidebar-accent/60 hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-sidebar-ring"
      >
        {`${row.count} finished`}
        <Icon
          name="ChevronRight"
          aria-hidden
          className={cn("size-3 opacity-60", row.isOpen && "rotate-90")}
        />
      </button>
    </div>
  );
}

export function ThreadFamily({
  root,
  view,
  working,
  context,
}: {
  root: ThreadNode<PluginSidebarThread>;
  view: FamilyView;
  working?: WorkingFamily;
  context: RowContext;
}) {
  return (
    <div className="flex flex-col" style={{ gap: ROW_GAP_PX }}>
      {familyRows(root, view).map((row) =>
        row.kind === "thread" ? (
          <ThreadRow
            key={row.node.thread.id}
            row={row}
            isActive={row.node.thread.id === view.activeThreadId}
            working={working}
            context={context}
          />
        ) : (
          <FinishedRow key={row.foldKey} row={row} context={context} />
        ),
      )}
    </div>
  );
}
