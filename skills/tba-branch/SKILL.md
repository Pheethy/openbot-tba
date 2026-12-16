---
name: tba-branch
description: Create the git branch for one Jira card or subtask in the right repo with the TBA branch.mjs script, before any file changes. Covers dirty trees, fetch failures and custom branch names. For TBA Flusher. Branches only, never a git worktree.
---

# TBA branch

Use at the start of every build or fix task that needs a branch, before you create or change any file. The rules file (`OPENBOT-ADAPTATION.md`, "Build") and the Build contract of the plan win where they say more.

## Procedure

1. **Read the rules first.** Read the role prompt, `OPENBOT-ADAPTATION.md` and `TEAM-PROFILE.md` at the start of every task.
2. **One card, one repo.** Take the key, the repo, the base branch and `Repo state:` from the Build contract (`plan.md` or `fix-plan.md`). Run every git command inside that repo's own folder.
3. **Read the state, change nothing.** Run `git status --short`, `git branch --show-current` and `git log --oneline -3`. Treat a modified `.tba/active` as the user's own change: never stage it.
4. **Create the branch.** Read the card summary with `getJiraIssue`, then run:
   `node <TBA_ROOT>\scripts\branch.mjs <KEY> --summary "<summary>" --base <base>`
   Add `--repo-path <folder>` when you know the folder. The script creates `feature/<key-lower>`.
5. **Prove it.** Run the same command with `--check` added. Exit code 0 means you are on the branch. Only then write code. (`--check` verifies after the fact; it is not a dry run.)
6. **`dirty_working_tree`.** Do what `Repo state:` says. Use `--force-dirty` only when the contract (or the user, for this repo) says to carry the current changes. Otherwise it is a hard stop: report the two choices (allow `--force-dirty`, or the user commits or stashes). Never stage or stash someone else's changes.
7. **`fetch_failed`.** Run `git fetch origin --tags` once to confirm. A failure here is the network (VPN, DNS, proxy), not the branch: report it and wait for the user. Do not create the branch by hand to get around it.
8. **Custom name needed (for example `fix/...`).** The script only makes `feature/<key-lower>`. When the contract names another branch:
   - `git branch --list <name>` must be empty. Never reuse a branch that was already merged.
   - After a good fetch: `git switch -c <name> origin/<base>`, then `git branch --unset-upstream` so a plain push can never target the base.
   - Report that you created it by hand and why.
9. **No worktrees.** Never run `git worktree add`, never copy the repo to another folder, never link `node_modules` from elsewhere. A checkout you cannot use as it is, and that the contract does not cover, is a hard stop.
10. **Verify.** `git branch --show-current` shows the new branch, `git rev-parse --short HEAD origin/<base>` shows the base, and `git diff --cached --stat` is empty.

## Hard limits

- No commit, push, MR or PR, and no Jira write, without the user's approval.
- Never open or print `~\.tba\config.json`.
- Do not change the plan while you create the branch.

## Report

- Branch name, made by the script or by hand (and why).
- Base commit, and any `--force-dirty` use with its reason.
- Files still unstaged; confirm nothing is staged.
- Any blocker with the exact next step for the user.
