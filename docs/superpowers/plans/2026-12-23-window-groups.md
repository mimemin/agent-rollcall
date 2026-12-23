# Grouped other windows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** After Show, other windows' sessions stand under a heading per folder.

**Spec:** `docs/superpowers/specs/2026-12-23-window-groups-design.md`

**Global constraints:** those of `2026-12-23-window-scope.md`; baseline 987 tests; version 0.8.0.

**Review focus:** a remote address with a user and password in it; a linked worktree; a folder that is
no repository; a drag or Alt+Arrow at a group's edge; Show switched off again (no heading may stay).

1. `src/tools/repoName.ts`: `readRepoName(folder): Promise<string | undefined>`, `RepoNames(onRead).get(folder)`.
2. `src/tools/windowGroups.ts`: `groupByFolder(records, platform, repoOf): { folder, repo?, ids }[]`;
   `ViewModel.others.groups` set while shown.
3. Headings in the card list and the idle list (`render.ts`, `idle.ts`, `groupHead.ts`); drag stays in
   its group (`reorder.ts`); strings, styles, README, CHANGELOG, 0.8.0.
