# ClickUpboard

**Notice:** This extension is bundled with Atrium. It can be disabled but not uninstalled.

An AI workflow on the tasks of a ClickUp list. You pick tasks; Claude Code plans, implements, reviews and tests each one in its own git worktree, without a person watching, and opens a pull request. The board shows where each task is.

## Setup

1. Install [Claude Code](https://docs.claude.com/claude-code) and sign in, so that `claude` runs in a terminal. Install the GitHub CLI and run `gh auth login`, for the pull requests.
2. Run **ClickUpboard: Set API Token** and paste your personal token from ClickUp (Settings > Apps > API Token). It is kept in the secret storage.
3. Run **ClickUpboard: Select List** and paste the URL (or ID) of the list.
4. Run **ClickUpboard: Open Board**.

## The Board

- **Inbox** has the tasks of the list that have no run (done and closed tasks show with `clickupboard.includeClosed`). **Run** queues one.
- **Queue** has the tasks that wait for a slot: at most `clickupboard.workflow.maxParallel` tasks run at once (2 by default).
- A column per **stage** of the workflow has the tasks whose stage runs, with what the AI does now, the time and the cost so far.
- **Needs You** has the tasks whose stage stopped: the AI asked a question, the stage failed, tools were denied, or it was stopped or interrupted when the window closed. **Reply…** answers in the stage's session and goes on; **Resume**, **Retry**, **Skip Stage**, **Mark Stage Done** and **Continue in Terminal** (which opens `claude --resume` on the stage's session in the worktree, to take over by hand) are in the **…** menu.
- **Done** has the tasks whose last stage ended, with the pull request.

A bar on each card shows its stages. **Log** opens the log of the stage; **Open Task Details** in the **…** menu shows what the stages read about the task. **Remove Run…** puts the task back in the Inbox, and removes its worktree if you ask (the branch stays). Click a card to open the task in ClickUp.

The toolbar filters the board by text and by **Assignee**, **Status**, **Priority** and **Due Date**.

## How a Run Works

When you queue a task, the board reads its description, custom fields, checklists, subtasks, pull requests and recent comments from ClickUp. When the run starts, it creates the branch `cu-<task ID>-<name>` in a worktree next to the repository (`<repository>.worktrees/`), from the default branch of `origin` (or `clickupboard.workflow.baseBranch`).

Each stage is a new headless Claude Code session (`claude -p`) in the worktree. It gets the stage's prompt, the reports of the stages before it, and the task's details, and ends with a report and a `STATUS: DONE`, `STATUS: NEEDS_INPUT <question>` or `STATUS: FAILED <reason>` line. As each stage is a new session, the review does not share the context that wrote the code.

The default stages:

1. **Plan** reads the task and the code and writes a plan, changing no files.
2. **Implement** implements it, runs the checks and commits.
3. **Review** reviews the branch against the task as a strict reviewer, fixes what it finds and reviews again, up to 2 rounds.
4. **Test** writes and runs tests, fixes what they find, and lists UAT cases.
5. **Pull Request** pushes the branch and opens a pull request whose title names `CU-<task ID>`, so that it shows on the card.

The board never writes to ClickUp.

## The Repository

A run works on `clickupboard.workflow.folder`, else on the repository of the task's pull requests, else on the repository chosen for the list (**ClickUpboard: Choose Repository**; the board asks on the first run when the workspace has several folders), else on the workspace's only folder.

## Permissions

Nobody answers a headless run's permission prompts, so tools that would need asking are denied, and a stage whose tools were denied stops in Needs You with what was denied. With `clickupboard.workflow.permissionMode` `acceptEdits` (the default), the AI edits files and runs the tools of `clickupboard.workflow.allowedTools` (git, gh, package managers, node and a few file commands by default). Add the commands that your repository needs, such as `Bash(make:*)`, or use `bypassPermissions` to allow everything where the machine can take that.

`clickupboard.workflow.model` picks the model, and `clickupboard.workflow.maxBudgetUsd` caps the cost of a stage when Claude Code bills by use.

## Stages

`clickupboard.workflow.stages` holds the stages; each is a column. In a prompt, `${taskId}`, `${customId}`, `${taskName}`, `${taskUrl}`, `${branch}`, `${baseRef}` (such as `origin/main`), `${baseBranch}` (such as `main`), `${worktree}` and `${pullRequests}` take the run's values. A prompt can start with a skill of the repository:

```jsonc
{ "id": "implement", "label": "Implement", "prompt": "/my-skill Implement the plan of the Plan stage, and commit." }
```

Runs keep the stages that they were queued with.

## Pull Requests

The board shows the GitHub pull requests of each task: those whose title, branch or description names the task as `CU-<task ID>` (such as `fix(admin): … (#CU-z8v0kne50e)`) or links to it (`https://app.clickup.com/t/<task ID>`). It lists them with the GitHub CLI (`gh pr list`) from the 300 most recent pull requests of each GitHub remote of the git repositories open in the workspace, or of `clickupboard.github.repositories`. Set `clickupboard.github.ghPath` if `gh` is not on the `PATH`, and turn them off with `clickupboard.github.enabled`.
