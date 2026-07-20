---
description: Review an existing GitHub pull request
---

Review pull request: $@

## Step 1: Fetch the change

```bash
gh pr view $@ --json title,body,headRefName,baseRefName,files,additions,deletions,url,number
gh pr diff $@
```

Extract the intent, changed files, and relevant tests. Review only the changed lines unless surrounding code is required to establish correctness.

## Step 2: Review

Look for:

- 🔴 correctness, security, data-loss, and regression risks
- 🟡 design, maintainability, testing, and performance concerns
- 🔵 minor style or documentation issues
- ❓ questions or assumptions requiring clarification

Check for accidental reverts, unrelated changes, generated files, secrets, and verification gaps.

## Step 3: Report

Present findings by severity. For every finding include location, problem, and concrete fix. If there are no findings, say so and mention remaining verification gaps. Do not post comments or modify code unless explicitly asked.
