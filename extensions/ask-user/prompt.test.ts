import assert from "node:assert/strict";
import test from "node:test";
import {
  QUESTION_TOOL_PROMPT_GUIDELINES,
  QUESTION_TOOL_PROMPT_SNIPPET,
  QUESTION_TOOL_DESCRIPTION,
} from "./prompt.ts";

test("exposes Question tool terminology", () => {
  assert.match(QUESTION_TOOL_DESCRIPTION, /^Question tool:/);
  assert.match(QUESTION_TOOL_PROMPT_SNIPPET, /Question tool/);
  assert.ok(
    QUESTION_TOOL_PROMPT_GUIDELINES.some((guideline) =>
      guideline.includes("Question tool"),
    ),
  );
});

test("keeps one-question and approval guidance", () => {
  assert.ok(
    QUESTION_TOOL_PROMPT_GUIDELINES.some((guideline) =>
      guideline.includes("one question"),
    ),
  );
  assert.ok(
    QUESTION_TOOL_PROMPT_GUIDELINES.some((guideline) =>
      guideline.includes("wait for approval"),
    ),
  );
});
