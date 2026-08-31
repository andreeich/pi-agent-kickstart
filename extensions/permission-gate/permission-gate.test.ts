import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeShellCommand,
  evaluateToolCall,
  extractInput,
  getToolRule,
  isTemporaryRemovalCommand,
  isToolAllowedAtSessionLevel,
  matchGlob,
  type EvaluationResult,
  type Policy,
} from "./index.ts";

const policy: Policy = {
  defaultMode: "allow",
  permissions: {
    tools: {
      bash: {
        default: "allow",
        ask: [
          "*git*push*",
          "*git*commit*",
          "*remote*comment*",
          "*remote*merge*",
          "*rmdir*",
          "*fs.rm*",
          "*fs.promises.rm*",
        ],
      },
      "*save_*": "ask",
      "*create-*": "ask",
    },
  },
};

function assertAsks(result: EvaluationResult): void {
  assert.ok(result && "ask" in result);
}

const temporaryRemovalPolicy: Policy = {
  defaultMode: "allow",
  permissions: {
    tools: {
      bash: {
        default: "allow",
        temporaryPaths: ["/tmp", "/private/tmp", "$TMPDIR"],
        ask: ["*rm -rf*"],
      },
    },
  },
};

test("allows rm -rf inside configured temporary roots", () => {
  for (const command of [
    "rm -rf /tmp/pi-test",
    "rm -rf -- /private/tmp/pi-test",
    "rm -rf /tmp/pi-test && mkdir -p /tmp/pi-test",
    "set -e\nrm -rf /tmp/pi-test && mkdir -p /tmp/pi-test",
    `rm -rf ${tmpdir()}/pi-test`,
    "rm -rf $TMPDIR/pi-test",
  ]) {
    assert.equal(
      evaluateToolCall("bash", { command }, temporaryRemovalPolicy, "."),
      undefined,
    );
  }
});

test("keeps non-temporary and compound rm -rf commands gated", () => {
  for (const command of [
    "rm -rf ./build",
    "rm -rf /tmp/pi-test ./build",
    "rm -rf /tmp/$HOME",
    "rm -rf /tmp/pi-test && rm -rf ./build",
    "rm -rf /tmp",
  ]) {
    assertAsks(
      evaluateToolCall("bash", { command }, temporaryRemovalPolicy, "."),
    );
  }
});

test("evaluates every command in a compound bash call", () => {
  const command =
    "rm -rf /tmp/pi-test && git worktree remove --force repo && git branch -D feature";
  const result = evaluateToolCall(
    "bash",
    { command },
    {
      defaultMode: "allow",
      permissions: {
        tools: {
          bash: {
            default: "allow",
            temporaryPaths: ["/tmp"],
            ask: ["*git worktree remove*", "*git branch -D*"],
          },
        },
      },
    },
    ".",
  );

  assert.ok(result && "ask" in result);
  assert.match(result.reason, /git worktree remove/);
  assert.match(result.reason, /git branch -D/);
});

test("deny wins over ask across compound commands", () => {
  const result = evaluateToolCall(
    "bash",
    { command: "git branch -D feature && git reset --hard" },
    {
      defaultMode: "allow",
      permissions: {
        tools: {
          bash: {
            default: "allow",
            deny: ["*git reset --hard*"],
            ask: ["*git branch -D*"],
          },
        },
      },
    },
    ".",
  );

  assert.ok(result && "block" in result);
  assert.match(result.reason, /git reset --hard/);
});

test("allows a compound call only when every command is allowed", () => {
  assert.equal(
    evaluateToolCall(
      "bash",
      { command: "rm -rf /tmp/pi-test && mkdir -p /tmp/pi-test" },
      temporaryRemovalPolicy,
      ".",
    ),
    undefined,
  );
  assert.equal(
    isTemporaryRemovalCommand("rm -rf /tmp/pi-test && mkdir -p /tmp/pi-test", [
      "/tmp",
    ]),
    false,
  );
});

test("aggregates all matching tool rules", () => {
  const result = evaluateToolCall(
    "git_branch_tool",
    { command: "git branch -D feature" },
    {
      defaultMode: "allow",
      permissions: {
        tools: {
          "*git*": "allow",
          "*branch*": "ask",
        },
      },
    },
    ".",
  );

  assert.ok(result && "ask" in result);
});

test("asks for ambiguous shell syntax", () => {
  assert.equal(
    analyzeShellCommand("rm -rf /tmp/pi-test && git branch -D feature").kind,
    "parsed",
  );
  assert.equal(
    analyzeShellCommand('echo "$(git branch -D feature)"').kind,
    "ambiguous",
  );
  assertAsks(
    evaluateToolCall(
      "bash",
      { command: "rm -rf /tmp/pi-test > /tmp/output" },
      temporaryRemovalPolicy,
      ".",
    ),
  );
});

test("matches git commands with global options before the subcommand", () => {
  assert.equal(
    matchGlob("*git*push*", "git -C repo push --set-upstream origin main"),
    true,
  );
  assert.equal(
    matchGlob("*git*commit*", "git -C repo commit -m message"),
    true,
  );
  assertAsks(
    evaluateToolCall("bash", { command: "git -C repo push" }, policy, "."),
  );
  assertAsks(
    evaluateToolCall(
      "bash",
      { command: "git -C repo commit -m message" },
      policy,
      ".",
    ),
  );
});

test("allows local merge and rebase but gates remote merge", () => {
  assert.equal(
    evaluateToolCall("bash", { command: "git merge feature" }, policy, "."),
    undefined,
  );
  assert.equal(
    evaluateToolCall("bash", { command: "git rebase main" }, policy, "."),
    undefined,
  );
  assertAsks(
    evaluateToolCall("bash", { command: "remote merge 820" }, policy, "."),
  );
});

test("gates remote comment commands", () => {
  assertAsks(
    evaluateToolCall(
      "bash",
      { command: "remote comment 820 --body text" },
      policy,
      ".",
    ),
  );
});

test("matches mutating MCP tools by wildcard name", () => {
  assert.equal(getToolRule("record_save_comment", policy), "ask");
  assert.equal(getToolRule("document-create-comment", policy), "ask");
  assertAsks(
    evaluateToolCall("record_save_comment", { body: "text" }, policy, "."),
  );
  assertAsks(
    evaluateToolCall(
      "document-create-comment",
      { markdown: "text" },
      policy,
      ".",
    ),
  );
  assert.equal(
    isToolAllowedAtSessionLevel("record_save_comment", policy),
    true,
  );
});

test("gates mutations routed through the MCP proxy", () => {
  assertAsks(
    evaluateToolCall(
      "mcp",
      {
        tool: "record_save_issue",
        args: JSON.stringify({ title: "text", team: "team" }),
      },
      policy,
      ".",
    ),
  );
  assert.equal(
    evaluateToolCall(
      "mcp",
      {
        tool: "record_list_issues",
        args: JSON.stringify({ query: "text" }),
      },
      policy,
      ".",
    ),
    undefined,
  );
});

test("serializes non-built-in tool input for evaluation and logging", () => {
  assert.equal(
    extractInput("record_save_comment", { body: "text" }, "."),
    '{"body":"text"}',
  );
});

test("deny rules take precedence over ask rules", () => {
  const denyPolicy: Policy = {
    ...policy,
    permissions: {
      tools: {
        bash: {
          default: "allow",
          deny: ["*dangerous operation*"],
          ask: ["*dangerous operation*"],
        },
      },
    },
  };
  const result = evaluateToolCall(
    "bash",
    { command: "dangerous operation resource" },
    denyPolicy,
    ".",
  );
  assert.ok(result && "block" in result);
});
