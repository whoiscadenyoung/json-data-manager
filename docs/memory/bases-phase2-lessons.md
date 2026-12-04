---
name: bases-phase2-lessons
description: "#373 Bases phase 2 (0044, base shell) — base creator becomes base owner via a birth trigger, base tables ride project_artifacts automatically, the route tree must keep the Start Register block, a throwaway compose stack (stripped container_names) verifies without touching the dev db"
metadata:
  type: project
---

2026-12-04, #373 (Bases phase 2, migration 0044, branch `claude/bases-02-shell-9c78aa`).

- **A project manager who creates a base must own it.** `can_manage_base` is
  owner-rank only, so without 0044's `bases_birth_owner` trigger the
  manager who made a base could not delete it or manage its members. The
  owner row is an ordinary `base_members` row (removable).
- **Base tables are `project_artifacts` rows, written by trigger, not by
  the client.** Insert on `datasets` with a `base_id` adds an owned
  membership; delete removes it; a direct membership delete is refused
  while the table and project both exist (cascades pass because the parent
  rows are already gone). The catalog UI hides them from the loose dataset
  list (`DatasetRow.baseId`) and shows a Bases strip instead; the sidebar's
  Catalog count subtracts `listProjectTableIdsQueryOptions`.
- **Regenerating `routeTree.gen.ts` outside vite drops the Start block.**
  Running `@tanstack/router-generator` directly (no dev server) omits the
  trailing `declare module '@tanstack/react-start' { interface Register … }`
  that the Start plugin appends — restore it from HEAD or typecheck breaks
  the router types.
- **Verifying against a throwaway stack**: the dev compose db (`jdm-db`,
  database `app`) may lag behind the branch's migrations and holds the
  user's data — don't migrate it. Copy `docker-compose.yml` with
  `container_name` lines and the `app`/`studio`/`meta` services stripped,
  `name: bases02`, run with `--project-directory . --env-file <main>/.env`
  and `JDM_ORIGIN_PORT=8100`, create users through
  `/auth/v1/admin/users` (signup is disabled), then `vite dev --port 3100`
  with `VITE_SUPABASE_URL=http://localhost:8100`. The built-in browser pane
  reaches localhost fine. The migrations container exits 1 on its storage
  policy count assert (expects 8, 0024 made it 9) — pre-existing; the
  migrations themselves all apply.
- Base-only members (a `base_members` grant with no project seat) can read
  the base in SQL but the project shell answers "not found", because
  `projects` RLS is project-members only. Later phases need a project read
  path for them.

Related: [[bases-phase1-lessons]], [[project-relations-0021-lessons]],
[[local-dev-verification]].
