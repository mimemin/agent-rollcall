# Other windows' sessions, grouped: design

Status: approved by the owner on 2026-12-23 (B of three mockups, with the repository and
folder names together, each with its own icon). Extends
[2026-12-23-window-scope-design.md](2026-12-23-window-scope-design.md).

## Intent

After **Show**, the sessions of every window arrived in one list and could not be told
apart. This window's cards stay first, without a heading; the others follow, one group per
folder, each under a heading:

    [repo icon] webshop / [folder icon] webshop-api · 5 ─────────

## Approaches

One separator for all other windows (A), one per folder (B, picked: it also says which
window to go to), B with the other cards faded (C: harder to read, a waiting card is easy
to miss). For the heading: folder name only, repository name only (two clones of one
repository would merge), or both (picked).

## The design

- A group is one folder: `latestCwd ?? originCwd ?? cwd`, compared as `isInside` does.
  Groups are ordered by the folder's name, so that a repository name read later moves
  nothing (changed after the review); cards keep the shared order inside a group.
- The heading names the repository, then the folder. The repository is left out when it
  is not known or is the folder's own name (letter case ignored).
- The repository name is the last part of the `origin` remote's address, else the name of
  the main checkout's folder. It is read from `.git` files only: no process, no network.
  Only the name is kept; the address, which may carry a password, is never stored or
  shown. A folder whose repository is not read yet shows its folder name alone. Folders
  are read one at a time, a folder on another machine (a UNC path) not at all, and one
  that gave no name is read again at the next **Show**.
- The idle list is grouped the same way, under its own headings.
- A card is dragged only within its group.
- Grouping shows only while **Show** is on. With `sessionsFrom: allWindows` the list is as
  before.
- The icons are drawn for this extension, in the heading's text colour, with "Repository"
  and "Folder" as their names for a screen reader and their tooltip.

## Release

0.8.0, on `feature/window-scope`.
