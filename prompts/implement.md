---
description: Implement a feature or fix — explore, plan, work, review
---

Implement: $@

## Step 1: Understand

Restate the requested behavior, constraints, and acceptance criteria. Inspect the repository before proposing changes. Identify relevant files, modules, tests, and existing patterns.

## Step 2: Plan

Produce a short implementation plan covering:

- interface and behavior changes
- files to change or add
- tests and verification
- risks, compatibility, and migration concerns

Ask only questions that block implementation. Otherwise proceed with the smallest sound interpretation.

## Step 3: Implement

Make focused changes. Preserve existing conventions. Keep unrelated cleanup out of scope. Add or update tests when behavior changes.

## Step 4: Verify

Run the smallest useful checks for the touched scope, then broader checks when practical. Report failures with their cause and whether they predate the changes.

## Step 5: Review

Review the final diff for correctness, security, accidental scope expansion, secrets, generated files, and portability. Summarize the result. Do not commit or push unless explicitly asked.
