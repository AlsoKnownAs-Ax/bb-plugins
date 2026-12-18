// bb-plugin-project-threads — sidebar thread list grouped by project.
//
// Layout, top to bottom:
//   Working   families (a parent and the threads under it) with a thread that
//             is running, or finished but not yet settled ("Ready"). The check
//             button settles a family back to its project.
//   <Project> one collapsible section per project, holding the rest.
// With workspaces on, a heading names the active workspace and only its
// projects (and their Working threads) show.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useProviders as useProviders,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useRealtime,
  useRpc,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import type {
  ExperimentalSidebarFooterDisclosureController,
  ExperimentalSidebarFooterDisclosureProps,
  PluginSidebarProject,
  PluginSidebarThread,
  PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract, WorkingEntry, WorkspacesView } from "./server";
import { cn } from "@/lib/utils";
import { logsByLead, type DecisionLog } from "@/lib/decision-log";
import { PROJECT_EMOJIS } from "@/lib/project-emojis";
import {
  buildForest,
  familyThreads,
  hasBusyMember,
  type FamilyFacts,
  type ThreadNode,
} from "@/lib/families";
import { ThreadFamily, type RowContext } from "@/components/thread-family";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DEFAULT_WORKSPACE_ID, personalThreadWorkspaceId } from "@/lib/workspaces";

type Workspace = WorkspacesView["workspaces"][number];

/** Set in setup; the list's workspace heading opens the same footer panel. */
let workspacesPanel: ExperimentalSidebarFooterDisclosureController | undefined;

const COLLAPSED_KEY = "bb-plugin-project-threads:collapsed";
/** Thread folds the user flipped from their default, per client. */
const FOLDS_KEY = "bb-plugin-project-threads:folds";
const WORKING_SECTION_ID = "__working__";
const DEFAULT_MAX_THREADS = 5;
/** The server's cap on threads per decision_logs call. */
const MAX_LOG_THREADS = 50;
const LOG_POLL_MS = 15_000;

/** Newest activity first, pinned threads above the rest. */
function compareThreads(a: PluginSidebarThread, b: PluginSidebarThread) {
  if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
  return (
    Math.max(b.latestAttentionAt, b.updatedAt) -
    Math.max(a.latestAttentionAt, a.updatedAt)
  );
}

/** Launch order, so rows in Working hold still while threads start and stop. */
function compareByCreation(a: PluginSidebarThread, b: PluginSidebarThread) {
  return a.createdAt - b.createdAt;
}

// ---------------------------------------------------------------- state

/** Server-tracked Working entries, refreshed over realtime. */
function useWorkingEntries() {
  const rpc = useRpc<typeof rpcContract>();
  const [entries, setEntries] = useState<ReadonlyMap<string, WorkingEntry>>(
    () => new Map(),
  );
  const refetch = useCallback(() => {
    rpc.call("working_list", null).then(
      (result) =>
        setEntries(new Map(result.entries.map((e) => [e.threadId, e]))),
      () => undefined,
    );
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime("working-changed", refetch);
  const settle = useCallback(
    (threadIds: string[]) => {
      // Optimistic: drop them locally, then confirm with the server.
      setEntries((prev) => {
        const next = new Map(prev);
        for (const threadId of threadIds) {
          next.delete(threadId);
        }
        return next;
      });
      rpc.call("working_settle", { threadIds }).then(refetch, refetch);
    },
    [rpc, refetch],
  );
  return { entries, settle };
}

/**
 * Decision logs in these leads' checkouts. A lead writes its log mid-turn,
 * which raises no event, so this polls while the page is visible.
 */
function useDecisionLogs(leadIds: readonly string[]): readonly DecisionLog[] {
  const rpc = useRpc<typeof rpcContract>();
  const [logs, setLogs] = useState<readonly DecisionLog[]>([]);
  const leadsKey = leadIds.slice(0, MAX_LOG_THREADS).join(",");
  const refetch = useCallback(() => {
    if (leadsKey === "" || document.hidden) return;
    rpc.call("decision_logs", { threadIds: leadsKey.split(",") }).then(
      (result) =>
        setLogs((previous) =>
          JSON.stringify(previous) === JSON.stringify(result.logs) ? previous : result.logs,
        ),
      () => undefined,
    );
  }, [rpc, leadsKey]);
  useEffect(() => {
    refetch();
    const timer = window.setInterval(refetch, LOG_POLL_MS);
    document.addEventListener("visibilitychange", refetch);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refetch);
    };
  }, [refetch]);
  useRealtime("working-changed", refetch);
  return logs;
}

/** Project id → emoji, stored on the server and refreshed over realtime. */
function useProjectEmojis() {
  const rpc = useRpc<typeof rpcContract>();
  const [emojis, setEmojis] = useState<Readonly<Record<string, string>>>({});
  const refetch = useCallback(() => {
    rpc.call("emojis_list", null).then(
      (result) => setEmojis(result.emojis),
      () => undefined,
    );
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime("emojis-changed", refetch);
  const set = useCallback(
    (projectId: string, emoji: string | null) => {
      rpc
        .call("emojis_set", {
          projectId,
          emoji: emoji as (typeof PROJECT_EMOJIS)[number] | null,
        })
        .then((result) => setEmojis(result.emojis), refetch);
    },
    [rpc, refetch],
  );
  return { emojis, set };
}

/** Workspaces and the active one, stored on the server and refreshed over realtime. */
function useWorkspaces() {
  const rpc = useRpc<typeof rpcContract>();
  const [view, setView] = useState<WorkspacesView>();
  const refetch = useCallback(() => {
    rpc.call("workspaces_list", null).then(setView, () => undefined);
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime("workspaces-changed", refetch);
  const apply = useCallback(
    (viewPromise: Promise<WorkspacesView>) => {
      viewPromise.then(setView, refetch);
    },
    [refetch],
  );
  return { rpc, view, apply };
}

function useWorkspacesEnabled(): boolean {
  return useSettings().values?.workspacesEnabled === true;
}

/** The workspace whose projects the list shows; undefined shows every project. */
function shownWorkspace(
  enabled: boolean,
  view: WorkspacesView | undefined,
): Workspace | undefined {
  if (!enabled || view === undefined) {
    return undefined;
  }

  return view.workspaces.find(({ id }) => id === view.activeId) ?? view.workspaces[0];
}

/** Closes a popover on an outside pointer press or Escape. */
function useDismiss(
  open: boolean,
  rootRef: RefObject<HTMLElement | null>,
  close: () => void,
) {
  useEffect(() => {
    if (!open) {
      return;
    }

    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        close();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, rootRef, close]);
}

function withEmoji(emoji: string | undefined, name: string): string {
  return emoji === undefined ? name : `${emoji} ${name}`;
}

/** A set of ids toggled by the user, persisted per client. */
function usePersistentSet(storageKey: string) {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const parsed: unknown = raw === null ? [] : JSON.parse(raw);
      return new Set(
        Array.isArray(parsed)
          ? parsed.filter((v): v is string => typeof v === "string")
          : [],
      );
    } catch {
      return new Set();
    }
  });
  const toggle = useCallback((id: string) => {
    setIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(storageKey, JSON.stringify([...next]));
      } catch {
        // Storage unavailable; keep the in-memory state.
      }
      return next;
    });
  }, [storageKey]);
  return { ids, toggle };
}

// ---------------------------------------------------------------- glyphs

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn(
        "size-3 shrink-0 transition-transform",
        open && "rotate-90",
      )}
    >
      <path
        d="M6 4l4 4-4 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5">
      <path
        d="M8 3.5v9M3.5 8h9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Ghost icon button: transparent, muted, brightens on hover. */
const ghostButton =
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md bg-transparent text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

// ---------------------------------------------------------------- sections

function SectionHeader({
  icon,
  title,
  count,
  open,
  onToggle,
  accent,
  action,
  menu,
}: {
  icon: ReactNode;
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  accent?: boolean;
  action?: ReactNode;
  menu?: ReactNode;
}) {
  return (
    <div className="group/header relative flex h-7 items-center gap-1">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          "flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-xs font-medium outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          accent ? "text-foreground" : "text-muted-foreground",
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
        <span className="truncate">{title}</span>
        <Chevron open={open} />
        <span className="ml-auto pl-2 text-xs font-normal tabular-nums text-muted-foreground transition-opacity group-hover/header:opacity-0">
          {count}
        </span>
      </button>
      {action}
      {menu}
    </div>
  );
}

/** A project's emoji, or a folder that opens with the section. */
function ProjectIcon({ emoji, open }: { emoji: string | undefined; open: boolean }) {
  if (emoji !== undefined) return <span aria-hidden>{emoji}</span>;
  return (
    <Icon
      name={open ? "FolderOpen" : "Folder"}
      fallback="Folder"
      aria-hidden
      className="size-3.5"
    />
  );
}

/**
 * A project's families, folded to their parent. Only the first `limit` show;
 * each "Show more" click reveals `limit` more (0 = no limit).
 */
function ProjectFamilies({
  roots,
  activeThreadId,
  flipped,
  context,
  limit = 0,
}: {
  roots: readonly ThreadNode<PluginSidebarThread>[];
  activeThreadId: string | null;
  flipped: ReadonlySet<string>;
  context: RowContext;
  limit?: number;
}) {
  // Pages of `limit` roots revealed; stored as a page count so a changed
  // setting rescales what is shown.
  const [pages, setPages] = useState(1);
  const holdsActive = (root: ThreadNode<PluginSidebarThread>) =>
    familyThreads(root).some(({ id }) => id === activeThreadId);
  // Keep the active thread reachable even when it falls past the visible count.
  const rootsWithin = (count: number) =>
    roots.filter((root, index) => index < count || holdsActive(root));

  const limited = limit > 0 && roots.length > limit;
  const visibleCount = limited ? limit * pages : roots.length;
  const shown = rootsWithin(visibleCount);
  const nextBatch = limited
    ? rootsWithin(visibleCount + limit).length - shown.length
    : 0;
  const buttonClass = cn(ghostButton, "h-7 w-full justify-start px-2.5");
  return (
    <ul className="flex flex-col gap-0.5">
      {shown.map((root) => (
        <li key={root.thread.id}>
          <ThreadFamily
            root={root}
            view={{ foldScope: "project", opensRoots: false, flipped, activeThreadId }}
            context={context}
          />
        </li>
      ))}
      {nextBatch > 0 ? (
        <li>
          <button
            type="button"
            onClick={() => setPages((p) => p + 1)}
            className={buttonClass}
          >
            {`Show ${nextBatch} more`}
          </button>
        </li>
      ) : null}
      {limited && pages > 1 ? (
        <li>
          <button type="button" onClick={() => setPages(1)} className={buttonClass}>
            Show less
          </button>
        </li>
      ) : null}
    </ul>
  );
}

// ---------------------------------------------------------------- list

function ProjectThreadList({
  activeThreadId,
  isCompactViewport,
  onNavigate,
}: PluginThreadListProps) {
  const { status, threads, projects } = useSidebarThreads();
  const { entries, settle } = useWorkingEntries();
  const { ids: collapsed, toggle } = usePersistentSet(COLLAPSED_KEY);
  const { ids: flipped, toggle: onToggleFold } = usePersistentSet(FOLDS_KEY);
  const { providers } = useProviders();
  const navigate = useBbNavigate();
  const maxSetting = useSettings().values?.maxThreadsPerProject;
  const { emojis } = useProjectEmojis();
  const maxThreads =
    typeof maxSetting === "number" ? maxSetting : DEFAULT_MAX_THREADS;
  const { rpc, view, apply } = useWorkspaces();
  const workspace = shownWorkspace(useWorkspacesEnabled(), view);
  const personalThreadWorkspaceIds = view?.personalThreadWorkspaceIds;

  // Runs with workspaces off too, so projects made meanwhile still land in
  // the active workspace rather than nowhere.
  const projectIdsKey = projects.map(({ id }) => id).join(",");
  useEffect(() => {
    if (status !== "ready") {
      return;
    }

    apply(
      rpc.call("workspaces_sync", {
        projectIds: projects.map(({ id }) => id),
        personalProjectId: projects.find(({ isPersonal }) => isPersonal)?.id ?? null,
      }),
    );
    // projectIdsKey stands in for `projects`, whose identity changes on every update.
  }, [status, projectIdsKey, rpc, apply]);

  const context: RowContext = {
    providers: useMemo(
      () => new Map(providers.map((provider) => [provider.id, provider])),
      [providers],
    ),
    isCompactViewport,
    onNavigate,
    onToggleFold,
  };

  const { working, byProject, projectNames } = useMemo(() => {
    const projectNames = new Map(
      projects.map((p) => [p.id, withEmoji(emojis[p.id], p.name)]),
    );
    const members = workspace && new Set(workspace.projectIds);
    const personalId = projects.find(({ isPersonal }) => isPersonal)?.id;

    const listed = threads.filter((thread) => {
      if (thread.isHidden || thread.isArchived) return false;
      // Each workspace has its own Personal threads.
      return !(
        workspace &&
        thread.projectId === personalId &&
        personalThreadWorkspaceId(personalThreadWorkspaceIds, thread.id) !== workspace.id
      );
    });

    const families = buildForest(listed, {
      detachForks: true,
      compare: compareByCreation,
    });
    const working: { root: ThreadNode<PluginSidebarThread>; busy: boolean; changedAt: number }[] = [];
    const settled: PluginSidebarThread[] = [];
    for (const root of families) {
      const family = familyThreads(root);
      const busy = hasBusyMember(root);
      const tracked = family.filter(({ id }) => entries.has(id));
      if (!busy && tracked.length === 0) {
        settled.push(...family);
        continue;
      }
      if (members && !members.has(root.thread.projectId)) continue;
      const changedAt = Math.max(
        0,
        ...tracked.map(({ id }) => entries.get(id)?.changedAt ?? 0),
      );
      working.push({ root, busy, changedAt });
    }
    // Running first, newest family on top, then Ready by most recently finished.
    working.sort((a, b) => {
      if (a.busy !== b.busy) return a.busy ? -1 : 1;
      if (a.busy) return b.root.thread.createdAt - a.root.thread.createdAt;
      return b.changedAt - a.changedAt;
    });

    // A family sits in its parent's project, wherever its workers run.
    const byProject = new Map<string, ThreadNode<PluginSidebarThread>[]>();
    for (const root of buildForest(settled, { detachForks: false, compare: compareThreads })) {
      const roots = byProject.get(root.thread.projectId) ?? [];
      roots.push(root);
      byProject.set(root.thread.projectId, roots);
    }
    return { working, byProject, projectNames };
  }, [threads, projects, entries, emojis, workspace, personalThreadWorkspaceIds]);

  const leadIds = working
    .filter(({ root }) => root.children.length > 0)
    .map(({ root }) => root.thread.id);
  const logs = useDecisionLogs(leadIds);
  const logOfLead = useMemo(() => {
    const parents = new Map(threads.map((thread) => [thread.id, thread.parentThreadId]));
    return logsByLead(logs, (threadId) => parents.get(threadId));
  }, [logs, threads]);
  const facts = useMemo<FamilyFacts>(() => {
    const verdicts = new Map(logs.flatMap((log) => Object.entries(log.verdicts)));
    return {
      hasFailed: (threadId) => entries.get(threadId)?.failed === true,
      verdictOf: (threadId) => verdicts.get(threadId),
    };
  }, [entries, logs]);

  if (status === "loading") {
    return (
      <p className="px-3 py-2 text-xs text-muted-foreground">Loading threads…</p>
    );
  }
  if (status === "error") {
    return (
      <p role="alert" className="px-3 py-2 text-xs text-destructive">
        Couldn't load threads.
      </p>
    );
  }

  const visibleProjects = projectsToShow(projects, byProject, workspace);
  // Threads whose project isn't in the list (shouldn't happen, but be safe).
  const orphanIds = [...byProject.keys()].filter((id) => !projectNames.has(id));

  const workingOpen = !collapsed.has(WORKING_SECTION_ID);

  return (
    <nav aria-label="Threads" className="flex flex-col gap-3 px-1.5 pb-3 pt-1">
      {workspace ? (
        <button
          type="button"
          onClick={() => workspacesPanel?.toggle()}
          title="Switch workspace"
          className={cn(ghostButton, "mx-0.5 h-8 justify-start gap-2 px-2 text-sm")}
        >
          <Icon name="Layers" aria-hidden className="size-3.5" />
          <span className="truncate font-medium text-foreground">
            {workspace.name}
          </span>
        </button>
      ) : null}

      {working.length === 0 ? null : (
        <section>
          <SectionHeader
            icon={<Icon name="Clock" aria-hidden className="size-3.5" />}
            title="Working"
            count={working.length}
            open={workingOpen}
            onToggle={() => toggle(WORKING_SECTION_ID)}
            accent
          />
          {workingOpen ? (
            <ul className="flex flex-col gap-0.5">
              {working.map(({ root }) => (
                <li key={root.thread.id}>
                  <ThreadFamily
                    root={root}
                    view={{
                      foldScope: "working",
                      opensRoots: true,
                      finishedFacts: facts,
                      flipped,
                      activeThreadId,
                    }}
                    working={{
                      facts,
                      log: logOfLead.get(root.thread.id),
                      projectName: projectNames.get(root.thread.projectId),
                      onSettle: () => settle(familyThreads(root).map(({ id }) => id)),
                    }}
                    context={context}
                  />
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      )}

      {visibleProjects.map((project) => {
        const list = byProject.get(project.id) ?? [];
        const open = !collapsed.has(project.id);
        return (
          <section key={project.id}>
            <SectionHeader
              icon={<ProjectIcon emoji={emojis[project.id]} open={open} />}
              title={project.name}
              count={list.length}
              open={open}
              onToggle={() => toggle(project.id)}
              action={
                <button
                  type="button"
                  onClick={() => {
                    navigate.toCompose({
                      projectId: project.id,
                      focusPrompt: true,
                    });
                    onNavigate();
                  }}
                  title={`New thread in ${project.name}`}
                  aria-label={`New thread in ${project.name}`}
                  className={cn(
                    ghostButton,
                    "pointer-events-none absolute right-1 size-6 opacity-0 transition-opacity focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/header:pointer-events-auto group-hover/header:opacity-100",
                  )}
                >
                  <PlusGlyph />
                </button>
              }
              menu={
                view && workspace ? (
                  <ProjectWorkspacesMenu
                    project={project}
                    view={view}
                    workspace={workspace}
                    onChange={apply}
                  />
                ) : null
              }
            />
            {open ? (
              <ProjectFamilies
                roots={list}
                activeThreadId={activeThreadId}
                flipped={flipped}
                context={context}
                limit={maxThreads}
              />
            ) : null}
          </section>
        );
      })}

      {orphanIds.map((id) => {
        const list = byProject.get(id) ?? [];
        const open = !collapsed.has(id);
        return (
          <section key={id}>
            <SectionHeader
              icon={<ProjectIcon emoji={undefined} open={open} />}
              title="Other"
              count={list.length}
              open={open}
              onToggle={() => toggle(id)}
            />
            {open ? (
              <ProjectFamilies
                roots={list}
                activeThreadId={activeThreadId}
                flipped={flipped}
                context={context}
              />
            ) : null}
          </section>
        );
      })}

      {working.length === 0 && visibleProjects.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">No threads yet.</p>
      ) : null}
    </nav>
  );
}

/**
 * Without a workspace: host order, only projects with threads. In a
 * workspace: its own order, empty projects included, since the user put them there.
 */
function projectsToShow(
  projects: readonly PluginSidebarProject[],
  byProject: ReadonlyMap<string, readonly unknown[]>,
  workspace: Workspace | undefined,
): PluginSidebarProject[] {
  if (workspace === undefined) {
    return projects.filter((p) => (byProject.get(p.id)?.length ?? 0) > 0);
  }

  const byId = new Map(projects.map((p) => [p.id, p]));
  return workspace.projectIds
    .map((id) => byId.get(id))
    .filter((p): p is PluginSidebarProject => p !== undefined);
}

const popoverPanel =
  "absolute right-0 top-full z-50 mt-1 w-56 rounded-lg border border-border bg-background p-1.5 text-foreground shadow-lg";
const menuItem =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent";

/** A project header's "…" menu: which workspaces it's in, and its place in this one. */
function ProjectWorkspacesMenu({
  project,
  view,
  workspace,
  onChange,
}: {
  project: PluginSidebarProject;
  view: WorkspacesView;
  workspace: Workspace;
  onChange: (viewPromise: Promise<WorkspacesView>) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, rootRef, close);
  const position = workspace.projectIds.indexOf(project.id);
  const setMember = (workspaceId: string, member: boolean) =>
    onChange(
      rpc.call("workspace_set_project", { workspaceId, projectId: project.id, member }),
    );
  const move = (direction: "up" | "down") =>
    onChange(
      rpc.call("workspace_move_project", {
        workspaceId: workspace.id,
        projectId: project.id,
        direction,
      }),
    );

  return (
    <div
      ref={rootRef}
      className={cn(
        "pointer-events-none absolute right-8 opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/header:pointer-events-auto group-hover/header:opacity-100",
        open && "pointer-events-auto opacity-100",
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={`${project.name} options`}
        aria-label={`${project.name} options`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(ghostButton, "size-6")}
      >
        <Icon name="Ellipsis" fallback="MoreHorizontal" aria-hidden className="size-3.5" />
      </button>
      {open ? (
        <div role="dialog" aria-label={`${project.name} options`} className={popoverPanel}>
          <p className="px-2 pb-1 pt-0.5 text-xs text-muted-foreground">Workspaces</p>
          {view.workspaces.map((candidate) => (
            <label key={candidate.id} className={menuItem}>
              <Checkbox
                checked={candidate.projectIds.includes(project.id)}
                onCheckedChange={(checked) => setMember(candidate.id, checked === true)}
              />
              <span className="truncate">{candidate.name}</span>
            </label>
          ))}
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            disabled={position <= 0}
            onClick={() => move("up")}
            className={menuItem}
          >
            Move up
          </button>
          <button
            type="button"
            disabled={position === -1 || position === workspace.projectIds.length - 1}
            onClick={() => move("down")}
            className={menuItem}
          >
            Move down
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** The sidebar footer's Workspaces panel: switch, create, rename, delete. */
function WorkspacesPanel({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const enabled = useWorkspacesEnabled();
  const { rpc, view, apply } = useWorkspaces();
  const [name, setName] = useState("");

  if (!enabled) {
    return (
      <p className="px-3 py-2 text-xs text-muted-foreground">
        Workspaces are off. Turn on "Enable workspaces" in the Project Threads
        plugin settings.
      </p>
    );
  }

  if (view === undefined) {
    return <p className="px-3 py-2 text-xs text-muted-foreground">Loading workspaces…</p>;
  }

  const create = () => {
    const trimmed = name.trim();

    if (!trimmed) {
      return;
    }

    apply(rpc.call("workspace_create", { name: trimmed }));
    setName("");
  };

  return (
    <div className="flex flex-col gap-1 p-1.5">
      <ul className="flex flex-col">
        {view.workspaces.map((workspace) => (
          <li key={workspace.id}>
            <WorkspaceRow
              workspace={workspace}
              isActive={workspace.id === view.activeId}
              onSwitch={() => {
                apply(rpc.call("workspace_switch", { workspaceId: workspace.id }));
                dismiss();
              }}
              onRename={(newName) =>
                apply(rpc.call("workspace_rename", { workspaceId: workspace.id, name: newName }))
              }
              onDelete={() =>
                apply(rpc.call("workspace_delete", { workspaceId: workspace.id }))
              }
            />
          </li>
        ))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
        className="flex items-center gap-1.5 border-t border-border pt-1.5"
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder="New workspace"
          aria-label="New workspace name"
          className="h-7 text-sm"
        />
        <button type="submit" className={cn(ghostButton, "h-7 px-2")}>
          Create
        </button>
      </form>
    </div>
  );
}

type WorkspaceRowMode = "idle" | "renaming" | "confirming-delete";

function WorkspaceRow({
  workspace,
  isActive,
  onSwitch,
  onRename,
  onDelete,
}: {
  workspace: Workspace;
  isActive: boolean;
  onSwitch: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [mode, setMode] = useState<WorkspaceRowMode>("idle");
  const canDelete = workspace.id !== DEFAULT_WORKSPACE_ID;

  if (mode === "renaming") {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = new FormData(e.currentTarget).get("name")?.toString().trim();

          if (trimmed) {
            onRename(trimmed);
          }

          setMode("idle");
        }}
        className="flex items-center gap-1.5 py-0.5"
      >
        <Input
          name="name"
          defaultValue={workspace.name}
          maxLength={60}
          autoFocus
          aria-label={`Rename ${workspace.name}`}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setMode("idle");
            }
          }}
          className="h-7 text-sm"
        />
        <button type="submit" className={cn(ghostButton, "h-7 px-2")}>
          Save
        </button>
      </form>
    );
  }

  if (mode === "confirming-delete") {
    return (
      <div role="alertdialog" aria-label={`Delete ${workspace.name}`} className="rounded-md px-2 py-1.5 text-sm">
        <p>
          Delete "{workspace.name}"? Its Personal threads won't show in any
          workspace, and projects only in this workspace won't be in any.
        </p>
        <div className="mt-1.5 flex justify-end gap-1">
          <button type="button" onClick={() => setMode("idle")} className={cn(ghostButton, "h-7 px-2")}>
            Cancel
          </button>
          <button
            type="button"
            onClick={onDelete}
            className={cn(ghostButton, "h-7 px-2 text-destructive hover:text-destructive")}
          >
            Delete
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="group/workspace flex items-center gap-1 rounded-md hover:bg-accent/50">
      <button
        type="button"
        onClick={onSwitch}
        aria-current={isActive}
        className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          {isActive ? <Icon name="Check" aria-hidden className="size-3.5" /> : null}
        </span>
        <span className={cn("truncate", isActive && "font-medium")}>{workspace.name}</span>
      </button>
      <span className="flex shrink-0 gap-0.5 pr-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/workspace:opacity-100">
        <button type="button" onClick={() => setMode("renaming")} className={cn(ghostButton, "h-6 px-1.5")}>
          Rename
        </button>
        {canDelete ? (
          <button type="button" onClick={() => setMode("confirming-delete")} className={cn(ghostButton, "h-6 px-1.5")}>
            Delete
          </button>
        ) : null}
      </span>
    </div>
  );
}

/** Windows-style emoji picker: a button that opens a 5-column grid. */
function EmojiPicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string | undefined;
  onChange: (emoji: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, rootRef, close);
  const pick = (emoji: string | null) => {
    onChange(emoji);
    setOpen(false);
  };
  const cell =
    "flex size-9 cursor-pointer items-center justify-center rounded-md text-xl outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div ref={rootRef} className="relative">
      <button
        id={id}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex h-9 w-14 cursor-pointer items-center justify-center gap-1 rounded-md border border-input bg-background text-lg outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        {value ?? <span className="text-xs text-muted-foreground">None</span>}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Choose an emoji"
          className="absolute right-0 top-full z-50 mt-1 w-max rounded-lg border border-border bg-background p-2 text-foreground shadow-lg"
        >
          <div className="grid max-h-64 grid-cols-5 gap-1 overflow-y-auto">
            {PROJECT_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => pick(emoji)}
                aria-label={emoji}
                aria-pressed={emoji === value}
                className={cn(cell, emoji === value && "bg-accent")}
              >
                {emoji}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => pick(null)}
            className="mt-2 w-full cursor-pointer rounded-md border-t border-border pt-2 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            Remove emoji
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Settings page section: one emoji picker per project. */
function ProjectEmojiSettings() {
  const { status, projects } = useSidebarThreads();
  const { emojis, set } = useProjectEmojis();
  if (status === "loading") {
    return <p className="text-sm text-muted-foreground">Loading projects…</p>;
  }
  if (status === "error") {
    return (
      <p role="alert" className="text-sm text-destructive">
        Couldn't load projects.
      </p>
    );
  }
  return (
    <ul className="flex flex-col divide-y divide-border">
      {projects.map((project) => (
        <li key={project.id} className="flex items-center gap-3 py-2">
          <label
            htmlFor={`emoji-${project.id}`}
            className="min-w-0 flex-1 truncate text-sm"
          >
            {project.name}
          </label>
          <EmojiPicker
            id={`emoji-${project.id}`}
            value={emojis[project.id]}
            onChange={(emoji) => set(project.id, emoji)}
          />
        </li>
      ))}
    </ul>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "project-emojis",
    title: "Project emojis",
    description: "Shown before each project's name in the sidebar.",
    component: ProjectEmojiSettings,
  });
  app.slots.experimental_threadList({
    id: "by-project",
    title: "By project",
    description:
      "Threads grouped into collapsible project sections, with a Working section that keeps each lead and its workers together.",
    component: ProjectThreadList,
  });
  workspacesPanel = app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "workspaces",
    label: "Workspaces",
    icon: "Layers",
    component: WorkspacesPanel,
  });
});
