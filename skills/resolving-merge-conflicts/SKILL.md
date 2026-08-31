---
name: resolving-merge-conflicts
description: Resolve in-progress Git merge, rebase, or cherry-pick conflicts while preserving intended history and avoiding unrelated ref rewrites. Use when Git reports conflicts or when reconciling stacked branches.
---

# Resolving Merge Conflicts

A conflict-free result can still have the wrong history. Validate the commit graph and ref effects before resolving file hunks.

## 1. Freeze and inspect

Do not start from a dirty worktree. Record the original state before changing anything:

```bash
git status
git rev-parse HEAD
git worktree list
git branch -vv
git log --graph --decorate --oneline --all -30
git config --get rebase.updateRefs
```

Identify:

- operation in progress: merge, rebase, or cherry-pick
- current branch and original HEAD
- intended target/base branch
- branch that owns each commit
- other worktrees and local refs that must remain untouched

For a rebase, preview the exact commits that would be replayed:

```bash
git merge-base HEAD <target>
git log --reverse --oneline <old-base>..HEAD
```

Every replayed commit must belong in the resulting branch. If unrelated commits appear, do not start or continue that rebase.

## 2. Choose the correct history operation

Do not default to `git rebase <dependency>` for stacked branches.

- **Simple rebase:** use only when the target contains the current branch's old base and the replay set contains only branch-owned commits.
- **Explicit rebase:** use `git rebase --onto <new-base> <old-base> <branch>` when the owned commit range is known.
- **Merge dependency:** if the current branch already contains newer `main` commits but its dependency was cut from older `main`, merge the dependency into the current branch. A naive rebase onto the dependency can replay unrelated commits already merged into `main`.
- **Reconstruct:** when ancestry is tangled, start from a known clean base, merge the dependency, then cherry-pick only branch-owned commits.

Disable automatic updates to other branch refs unless rewriting the whole stack is explicitly intended:

```bash
git -c rebase.updateRefs=false rebase ...
```

Never use `--update-refs` by default. If it is enabled in config, override it for the command.

## 3. Verify sources and intent

For each conflict, inspect the full file and both source commits. Read commit messages, relevant tickets/PRs, and call sites. For low-level inspection:

```bash
git show :1:path/to/file  # merge base
git show :2:path/to/file  # operation's "ours"
git show :3:path/to/file  # operation's "theirs"
```

During a rebase, "ours" is usually the target/base and "theirs" is the commit being replayed—the opposite of many developers' intuition. Verify rather than assuming.

Preserve both compatible intents. If incompatible, choose the behavior matching the integration goal and record the trade-off. Do not invent unrelated behavior.

Stage resolved paths explicitly. Continue one commit at a time, checking `git status` after each continuation.

## 4. Abort when the strategy is wrong

Abort and restart if:

- the replay set contains unrelated commits
- unexpected branches or refs would move
- conflicts reveal the chosen base/topology is wrong
- the resulting ancestry would omit required `main` or dependency history

Use the operation-specific abort command, then verify the original HEAD and refs. Aborting is correct when the operation is structurally wrong; do not abort merely to avoid legitimate file conflicts.

## 5. Validate the result

After completion:

```bash
git status
git branch -vv
git log --graph --decorate --oneline -30
git diff --check
```

Compare the resulting commit set and patch series with the recorded original state. Use `git range-diff` when rebasing. Confirm:

- only intended commits were replayed
- unrelated local refs did not move
- target/main and dependency ancestry are preserved
- no conflict markers remain
- the worktree is clean

Run the project's smallest sufficient typecheck, tests, lint/format, and build checks. Review the final diff for scope, generated files, secrets, symlinks, and contradictions.
