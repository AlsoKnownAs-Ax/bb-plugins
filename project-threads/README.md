# Project Threads

Replaces bb's sidebar thread list:

- **Working** — families (a thread and every thread under it) with something
  running, or finished and not yet settled. Built for a lead with workers:
  - An idle lead shows **Waiting on N** while N of its workers still run. It
    turns **Ready** (or **Failed**) once nothing under it runs; ✓ then settles
    the whole family back to its project.
  - Finished workers gather in one "N finished" line. Failed or asking ones
    stay out of it and are counted on the lead's second line.
  - A worker's own children, such as its code reviewer, fold into its row.
  - A fork is its own family, since you drive it yourself.
  - When the lead keeps a decision log (`.scratch/<initiative>/decisions.tsv`
    in its checkout, written by the show-me-your-work skill), workers show
    their last verdict (`PASS`, `ISSUES`, `BLOCKED`) and the lead shows the
    initiative and its open questions, with their text on hover. The log is
    read every 15 seconds and never written. Workers are matched by the thread
    ID in the log's `launch` rows.
- **One collapsible section per project** for everything else, with
  each family folded to its parent; click the dot to unfold. Collapsed
  state is remembered per client. Hover a project header for a "+" new-thread
  button. Each project shows its 5 newest threads, then "Show N more"; change
  the limit under **Max threads per project** in the plugin's settings
  (0 shows all).
- **Project emojis** — on the plugin's settings page, pick an emoji per
  project from a dropdown; it shows before the project name in the sidebar.
- **Workspaces** — off by default; turn on **Enable workspaces** in the
  plugin's settings. A workspace is a named group of projects, and a project
  can be in any number of them. The sidebar shows only the active
  workspace's projects, in that workspace's own order. Switch, create, rename
  or delete workspaces from the **Workspaces** button in the sidebar footer
  (or click the workspace name at the top of the list). Each project header's
  "…" menu picks its workspaces and moves it up or down. New projects, and
  projects you start a thread in, join the active workspace. Each workspace
  has its own Personal threads: a new one starts with an empty Personal.

If another thread list is active, pick this one under
Settings → Appearance → Sidebar.

The row design is adapted from Thread Tree (MIT); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
