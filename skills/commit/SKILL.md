---
name: commit
description: >
  Local commit scope and message protocol. Conventional Commits format. Use when user says
  "write a commit", "commit message", "generate commit", "commit", or invokes /commit.
  Auto-triggers when staging agent-owned changes.
---

Write commit messages terse and exact. Conventional Commits format. No fluff. Why over what.

## Rules

**Subject line:**
- `<type>(<ticket>): <imperative summary>` — `<ticket>` optional
- Types: `feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `chore`, `build`, `ci`, `style`, `revert`
- Imperative mood: "add", "fix", "remove" — not "added", "adds", "adding"
- ≤50 chars when possible, hard cap 72
- No trailing period
- Match project convention for capitalization after the colon
- Ticket from branch name

**Body (only if needed):**
- Skip entirely when subject is self-explanatory
- Add body only for: non-obvious *why*, breaking changes, migration notes, linked issues
- Wrap at 72 chars
- Bullets `-` not `*`
- Reference issues/PRs at end: `Closes #42`, `Refs #17`

**What NEVER goes in:**
- "This commit does X", "I", "we", "now", "currently" — the diff says what
- "As requested by..." — use Co-authored-by trailer
- Any self-reference, agent mention, authorship note, signature, or tool attribution
- "Generated with Claude Code" or any AI attribution
- Emoji (unless project convention requires)

## Examples

Diff: new endpoint for user profile with body explaining the why
- ❌ "feat: add a new endpoint to get user profile information from the database"
- ✅
  ```
  feat(job-123): add GET /users/:id/profile

  Mobile client needs profile data without the full user payload
  to reduce LTE bandwidth on cold-launch screens.

  Closes #128
  ```

Diff: breaking API change
- ✅
  ```
  feat(fun-123)!: rename /v1/orders to /v1/checkout

  BREAKING CHANGE: clients on /v1/orders must migrate to /v1/checkout
  before 2026-06-01. Old route returns 410 after that date.
  ```

## Auto-Clarity

Always include body for: breaking changes, security fixes, data migrations, anything reverting a prior commit. Never compress these into subject-only — future debuggers need the context.

## Commit Behavior

- Local commits do not require an approval question after exact scope, verification, and message are shown.
- Stage only agent-owned scope; never absorb pre-existing user changes.
- Before every commit, show: staged file list, concise diff summary, verification results, and the exact proposed message.
- Run `git commit` after verification and scope preparation without calling the Question tool.
- After every commit, report the hash, summary, verification, and next steps, then stop for review.
- Never stage files unless user asked or approved the exact commit scope.
- Do not amend unless user asked.

## Boundaries

When not committing, output the message as a code block ready to paste. "stop commit" or "normal mode": revert to verbose commit style.

Remote actions are never implied by a commit: ask separately before `git push`, PR creation, PR comments/replies, or review-thread resolution.
