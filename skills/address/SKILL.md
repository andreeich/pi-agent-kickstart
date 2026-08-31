---
name: address
description: Address GitHub PR review feedback. Triggers on "address PR comments", "remote comments", "resolve remote comments", GitHub review feedback, or an explicit PR review target. Never handles local comments.nvim notes.
---

# Address PR feedback

Remote review feedback is read-only until the user approves exact comments and actions.

## Fetch

For a PR number or URL, read PR metadata and all inline/review-level comments with `gh` or the available read-only GitHub integration. Group feedback by file and thread. Do not post, edit, resolve, or merge.

## Triage

Use `librarian` for repository facts and `review` for correctness. Classify each item:

- 🔴 must-fix: correctness, security, data loss;
- 🟡 should-fix: design, maintainability, clarity;
- 🔵 optional: style or low-risk nit;
- ❓ question: intent or missing context.

Present comment IDs, anchors, classification, proposed local change, and any proposed reply. Use the Question tool to confirm the exact comment IDs/categories to address. Reading feedback is not approval to edit.

## Fix

For each confirmed item:

1. Locate current code by path and line/context.
2. Make the smallest local fix.
3. Run targeted verification.
4. Report `Why`, `What`, `Verify`, and `Next`.

Use `commit` for local commits. Keep unrelated comments in separate coherent changes. After each commit, stop for review.

## Remote response

Draft exact GitHub reply text, new comment target, and thread-resolution action separately. Use the Question tool before each approved remote mutation. Never push, post, reply, resolve, or merge automatically.
