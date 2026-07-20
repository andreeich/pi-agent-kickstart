---
description: Address GitHub pull-request review comments
---

Address review comments for pull request: $@

## Step 1: Fetch comments

```bash
gh pr view $@ --json number,headRefName,baseRefName,url
gh api repos/{owner}/{repo}/pulls/$@/comments --jq '.[] | {id, path, line, body, user: .user.login}'
gh api repos/{owner}/{repo}/pulls/$@/reviews --jq '.[] | {id, body, state, user: .user.login}'
```

Extract inline and review-level comments. Group them by file and thread.

## Step 2: Triage

Classify each comment as:

- 🔴 must-fix — correctness, security, or regression
- 🟡 should-fix — design, maintainability, or clarity
- 🔵 optional — style or minor cleanup
- ❓ question — needs clarification

Present the triage and wait for confirmation before changing code. If the user specified comment IDs or topics, limit the scope to those items.

## Step 3: Fix

For each confirmed comment:

1. Locate the relevant code.
2. Implement the smallest coherent fix.
3. Run targeted checks for the touched scope.

## Step 4: Report

Summarize changes and verification. Do not commit or push unless explicitly asked.
