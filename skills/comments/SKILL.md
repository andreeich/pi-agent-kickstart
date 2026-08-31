---
name: comments
description: Resolve local comments.nvim notes. Triggers on "read comments", "comments.nvim", "local comments", or "resolve local comments". Never handles GitHub PR feedback or remote review threads.
---

# Local comments

comments.nvim stores user notes in `<cwd>/.comments/comments.json`. These notes are local context, not GitHub review feedback.

A pending note is a task, not a report. Never end the turn with only a pending-comment list. After reading the file, the next action must inspect and change the target, answer the question in the session, or call `question_tool` when a decision is required.

## Schema

```json
{
  "version": 1,
  "comments": [
    {
      "id": "uuid-v4",
      "relpath": "src/foo.ts",
      "line": 42,
      "line_text": "  const value = read()",
      "text": "Explain or change this",
      "created_at": "2026-05-19T12:00:00Z"
    }
  ]
}
```

Preserve `version`, field names, IDs, array order, and unknown future fields. Never invent line numbers.

## Fetch

1. Read `.comments/comments.json` at cwd root. Process all entries unless the user names a subset.
2. Present one concise list of pending notes with file, line, and comment text, then begin work immediately in the same turn. The list is progress output, not completion; never send a standalone `Pending comment:` response or wait for confirmation or a second resolution command.

## Triage

For each note, read `relpath`, match `line_text` exactly before falling back to the persisted `line`, and inspect enough surrounding code and tests to understand the request. If neither identifies a plausible anchor, ask one Question tool question before guessing.

Classify each anchored note as actionable or a question:

- **Actionable:** make the smallest local change, then verify it.
- **Question:** answer from repository evidence in the assistant session. Do not write the answer into source code, comments, docstrings, documentation, tests, commit messages, or `.comments/comments.json`. If the answer requires a user decision, ask one Question tool question with numbered options, then continue.

## Fix

1. After a note is addressed, remove only that entry by `id`. Never remove an unaddressed note. Preserve the JSON schema, array order, and unknown fields.
2. Run the smallest relevant verification and review the complete diff after all notes are addressed.
3. Use the `commit` skill to commit agent-owned local changes. Do not create an empty commit or stage unrelated dirty changes.

## Report

Report every note as `comment → change or answer`, with question answers written in the session only. Include changed files, verification, commit hash/message, and unresolved notes. Do not post or resolve anything remotely.
