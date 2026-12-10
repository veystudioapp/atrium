# ClickUpboard

**Notice:** This extension is bundled with Atrium. It can be disabled but not uninstalled.

A board of the tasks of one ClickUp list. Each task is placed in a column by the names and statuses of its subtasks, so a task whose `implement` subtask is in review can show as "On Dev" while the task itself is still "in progress".

## Setup

1. Run **ClickUpboard: Set API Token** and paste your personal token from ClickUp (Settings > Apps > API Token). It is kept in the secret storage.
2. Run **ClickUpboard: Select List** and paste the URL (or ID) of the list.
3. Run **ClickUpboard: Open Board**.

Switch between **Board** (a column per phase) and **List** (a group per phase, with assignee, due date, priority and status, like ClickUp's list view) in the toolbar. Both are read-only. It reloads the list every `clickupboard.refreshInterval` seconds while it is visible; click a card to open the task in ClickUp.

## Filters

The toolbar filters both views by text (task, subtask and assignee names) and by **Assignee** (of the task or any of its subtasks; your own account comes first, marked "Me"), **Status** (of the task itself), **Priority** and **Due Date** (overdue, today, the next 7 days, or none). Each filter takes several values and matches tasks with any of them; tasks must match all filters. **Clear Filters** removes them all.

## Pull Requests

The board shows the GitHub pull requests of each task: those whose title, branch or description names the task as `CU-<task ID>` (such as `fix(admin): … (#CU-z8v0kne50e)`) or links to it (`https://app.clickup.com/t/<task ID>`). A card shows the pull requests of its task and subtasks; the list view shows them per row. Click a pull request to open it.

The board lists them with the GitHub CLI (`gh pr list`), signed in with `gh auth login`, so it needs no other GitHub sign-in. It reads the 300 most recent pull requests of each GitHub remote of the git repositories open in the workspace, or of `clickupboard.github.repositories`. Set `clickupboard.github.ghPath` if `gh` is not on the `PATH`, and turn the pull requests off with `clickupboard.github.enabled`.

## Rules

`clickupboard.phases` sets the columns. Each entry of `clickupboard.rules` matches a subtask by name (or, without `subtask`, the task itself) and status, and names the column. When several rules match a task, the column furthest to the right wins; when none match, the task goes to `clickupboard.defaultPhase`. Names and statuses match whole and ignore case; write `/pattern/` for a regular expression.

```jsonc
"clickupboard.rules": [
	{ "subtask": "implement", "status": "in progress", "phase": "In Development" },
	{ "subtask": "implement", "status": ["review", "complete"], "phase": "On Dev" },
	{ "subtask": "/^brse\\s*uat$/i", "status": ["in progress", "review"], "phase": "BrSE UAT" },
	{ "subtask": "/^pm\\s*uat$/i", "status": ["in progress", "review"], "phase": "PM UAT" },
	{ "status": ["complete", "closed"], "phase": "Done" }
]
```

Hover a card to see which subtask placed it.
