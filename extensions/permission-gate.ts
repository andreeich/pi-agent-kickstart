/**
 * Pi Permission Gate Extension
 *
 * Config-driven allow/ask/deny rules for Pi agents.
 * Matching precedence: deny, ask, allow, then the tool/global default.
 * Policies merge from global and project scopes:
 * ~/.pi/permissions.json
 * ~/.pi/agent/permissions.json
 * .pi/permissions.json
 * .pi/permissions.local.json
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, relative } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  redact as baseRedact,
  DEFAULT_PATTERNS,
  type SecretPattern,
} from "secret-sniff";
import { showQuestionDialog } from "../utils/question-dialog.ts";

type Mode = "allow" | "ask" | "deny";

interface PathRules {
  allow?: string[];
  ask?: string[];
  deny?: string[];
}

interface ToolRule {
  default?: Mode;
  allow?: string[];
  ask?: string[];
  deny?: string[];
  paths?: PathRules;
}

interface Policy {
  defaultMode: Mode;
  logPath?: string;
  permissions: {
    tools: Record<string, Mode | ToolRule>;
  };
}

const DEFAULT_POLICY: Policy = {
  defaultMode: "deny",
  permissions: { tools: {} },
};

const MAX_LOG_INPUT_LENGTH = 200;

const envAssignment = (names: string) =>
  new RegExp(`(?:${names})[\\s]*[=:][\\s]*["']?([^\\s"',]{8,})["']?`, "gi");

const EXTRA_SECRET_PATTERNS: SecretPattern[] = [
  {
    id: "env.secret-value",
    regex: envAssignment("SECRET|_KEY|_TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH"),
    label: "secret env value",
  },
  {
    id: "env.connection-string",
    regex: envAssignment("DATABASE_URL|REDIS_URL|CONNECTION_STRING"),
    label: "connection string",
  },
  {
    id: "bearer.header",
    regex: /[Bb]earer\s+[A-Za-z0-9._~+/=-]{20,}/g,
    label: "Bearer token",
  },
];

const ALL_SECRET_PATTERNS: readonly SecretPattern[] = [
  ...DEFAULT_PATTERNS,
  ...EXTRA_SECRET_PATTERNS,
];

function redact(text: string): string {
  return baseRedact(text, { patterns: ALL_SECRET_PATTERNS });
}

const SELF_PROTECTED_PATHS = [
  ".pi/permissions.json",
  ".pi/permissions.local.json",
  ".pi/agent/permissions.json",
  ".pi/agent/permissions.local.json",
  "extensions/permission-gate",
  ".pi/extensions/permission-gate",
];

function isSelfProtected(path: string): boolean {
  return SELF_PROTECTED_PATHS.some((p) => path.includes(p));
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const regexSource = escaped.replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${regexSource}$`, "s");
}

function expandPattern(pattern: string): string {
  return pattern.startsWith("~/") ? join(homedir(), pattern.slice(2)) : pattern;
}

function matchGlob(pattern: string, value: string): boolean {
  if (!value) return false;
  const expanded = expandPattern(pattern);
  const regex = globToRegex(expanded);
  if (regex.test(value)) return true;

  if (expanded !== pattern) {
    if (globToRegex(pattern).test(value)) return true;
  }

  const base = value.split("/").pop() ?? value;
  return regex.test(base);
}

let moduleLogPath = "";

function initLog(cwd: string, policy: Policy): string {
  const dir = policy.logPath
    ? join(cwd, policy.logPath)
    : join(cwd, ".pi", "logs");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  moduleLogPath = join(dir, `permission-gate_${ts}.jsonl`);
  return moduleLogPath;
}

function logDecision(
  tool: string,
  input: string,
  decision: Mode,
  reason?: string,
  targetLogPath?: string,
): void {
  const path = targetLogPath ?? moduleLogPath;
  if (!path) return;
  const entry = {
    ts: new Date().toISOString(),
    tool,
    input: redact(input.slice(0, MAX_LOG_INPUT_LENGTH)),
    decision,
    reason: reason ? redact(reason) : undefined,
  };
  try {
    appendFileSync(path, `${JSON.stringify(entry)}\n`);
  } catch {
    /* best-effort logging */
  }
}

function block(reason: string): BlockResult {
  return { block: true, reason };
}

function ask(reason: string): AskResult {
  return { ask: true, reason };
}

function normalizePath(path: string, cwd: string): string {
  if (!path) return path;
  const expanded = path.startsWith("~/")
    ? join(homedir(), path.slice(2))
    : path;
  const resolved = isAbsolute(expanded)
    ? relative(cwd, expanded)
    : normalize(expanded);
  return resolved.startsWith("..") ? expanded : resolved;
}

function extractInput(
  tool: string,
  input: Record<string, unknown>,
  cwd: string,
): string {
  switch (tool) {
    case "bash":
      return String(input.command ?? "");
    case "read":
    case "write":
    case "edit":
      return normalizePath(String(input.path ?? ""), cwd);
    case "grep":
      return String(input.pattern ?? "");
    case "find":
      return String(input.glob ?? "");
    default:
      return "";
  }
}

function loadJsonFile(path: string): Policy | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Policy;
  } catch {
    return null;
  }
}

function mergeToolRules(
  base: Mode | ToolRule | undefined,
  local: Mode | ToolRule,
): Mode | ToolRule {
  if (typeof local === "string") return local;
  if (typeof base === "string" || base === undefined) return local;

  const merged: ToolRule = { ...base, ...local };
  if (base.allow || local.allow) {
    merged.allow = [...(base.allow ?? []), ...(local.allow ?? [])];
  }
  if (base.ask || local.ask) {
    merged.ask = [...(base.ask ?? []), ...(local.ask ?? [])];
  }
  if (base.deny || local.deny) {
    merged.deny = [...(base.deny ?? []), ...(local.deny ?? [])];
  }
  if (base.paths || local.paths) {
    merged.paths = {
      allow: [...(base.paths?.allow ?? []), ...(local.paths?.allow ?? [])],
      ask: [...(base.paths?.ask ?? []), ...(local.paths?.ask ?? [])],
      deny: [...(base.paths?.deny ?? []), ...(local.paths?.deny ?? [])],
    };
  }
  return merged;
}

function mergePolicies(base: Policy | null, local: Policy | null): Policy {
  if (!base && !local) return DEFAULT_POLICY;
  if (!base) return local ?? DEFAULT_POLICY;
  if (!local) return base;

  const merged: Policy = {
    defaultMode: local.defaultMode ?? base.defaultMode,
    permissions: { tools: { ...base.permissions.tools } },
  };

  for (const [tool, localRule] of Object.entries(
    local.permissions?.tools ?? {},
  )) {
    merged.permissions.tools[tool] = mergeToolRules(
      base.permissions.tools[tool],
      localRule,
    );
  }

  return merged;
}

function getPolicyPaths(cwd: string): string[] {
  const homePi = join(homedir(), ".pi");
  return [
    join(homePi, "permissions.json"),
    join(homePi, "permissions.local.json"),
    join(homePi, "agent", "permissions.json"),
    join(homePi, "agent", "permissions.local.json"),
    join(cwd, ".pi", "permissions.json"),
    join(cwd, ".pi", "permissions.local.json"),
  ];
}

function loadPolicy(cwd: string): Policy {
  let policy: Policy | null = null;
  for (const path of getPolicyPaths(cwd)) {
    policy = mergePolicies(policy, loadJsonFile(path));
  }
  return policy ?? DEFAULT_POLICY;
}

function isToolAllowedAtSessionLevel(
  toolName: string,
  policy: Policy,
): boolean {
  const rule = policy.permissions.tools[toolName];
  if (rule === "deny") return false;
  if (rule === "allow") return true;
  if (rule === undefined) return policy.defaultMode !== "deny";
  return true;
}

type BlockResult = { block: true; reason: string };
type AskResult = { ask: true; reason: string };
type EvaluationResult = AskResult | BlockResult | undefined;

function evaluateToolCall(
  toolName: string,
  input: Record<string, unknown>,
  policy: Policy,
  cwd: string,
): EvaluationResult {
  const rule = policy.permissions.tools[toolName];
  const value = extractInput(toolName, input, cwd);

  if (rule === "deny") {
    const reason = `Tool '${toolName}' is denied`;
    logDecision(toolName, value, "deny", reason);
    return block(reason);
  }
  if (rule === "ask") {
    const reason = `Tool '${toolName}' requires approval`;
    logDecision(toolName, value, "ask", reason);
    return ask(reason);
  }
  if (rule === "allow") {
    logDecision(toolName, value, "allow");
    return undefined;
  }

  if (rule === undefined) {
    if (policy.defaultMode === "deny") {
      const reason = `Tool '${toolName}' not in allowlist`;
      logDecision(toolName, value, "deny", reason);
      return block(reason);
    }
    if (policy.defaultMode === "ask") {
      const reason = `Tool '${toolName}' requires approval by default`;
      logDecision(toolName, value, "ask", reason);
      return ask(reason);
    }
    logDecision(toolName, value, "allow", "defaultMode");
    return undefined;
  }

  if (rule.deny?.some((pattern) => matchGlob(pattern, value))) {
    const reason = `'${value}' matches deny pattern for ${toolName}`;
    logDecision(toolName, value, "deny", reason);
    return block(reason);
  }

  if (rule.deny && value.includes("\n")) {
    for (const line of value.split("\n")) {
      const trimmed = line.trim();
      if (trimmed && rule.deny.some((pattern) => matchGlob(pattern, trimmed))) {
        const reason = `Line '${trimmed}' matches deny pattern for ${toolName}`;
        logDecision(toolName, value, "deny", reason);
        return block(reason);
      }
    }
  }

  if (rule.paths?.deny?.some((pattern) => matchGlob(pattern, value))) {
    const reason = `Path '${value}' is protected`;
    logDecision(toolName, value, "deny", reason);
    return block(reason);
  }

  if (rule.ask?.some((pattern) => matchGlob(pattern, value))) {
    const reason = `'${value}' matches ask pattern for ${toolName}`;
    logDecision(toolName, value, "ask", reason);
    return ask(reason);
  }

  if (rule.ask && value.includes("\n")) {
    for (const line of value.split("\n")) {
      const trimmed = line.trim();
      if (trimmed && rule.ask.some((pattern) => matchGlob(pattern, trimmed))) {
        const reason = `Line '${trimmed}' matches ask pattern for ${toolName}`;
        logDecision(toolName, value, "ask", reason);
        return ask(reason);
      }
    }
  }

  if (rule.paths?.ask?.some((pattern) => matchGlob(pattern, value))) {
    const reason = `Path '${value}' requires approval`;
    logDecision(toolName, value, "ask", reason);
    return ask(reason);
  }

  if (rule.allow?.some((pattern) => matchGlob(pattern, value))) {
    logDecision(toolName, value, "allow", "allow pattern");
    return undefined;
  }
  if (rule.paths?.allow?.some((pattern) => matchGlob(pattern, value))) {
    logDecision(toolName, value, "allow", "path allow pattern");
    return undefined;
  }

  const toolDefault = rule.default ?? policy.defaultMode;
  if (toolDefault === "deny") {
    const reason = `'${value}' not in allowlist for ${toolName}`;
    logDecision(toolName, value, "deny", reason);
    return block(reason);
  }
  if (toolDefault === "ask") {
    const reason = value
      ? `'${value}' requires approval for ${toolName}`
      : `Tool '${toolName}' requires approval`;
    logDecision(toolName, value, "ask", reason);
    return ask(reason);
  }
  logDecision(toolName, value, "allow", "tool default");
  return undefined;
}

async function promptForPermission(
  toolName: string,
  input: string,
  reason: string,
  ctx: ExtensionContext,
): Promise<BlockResult | undefined> {
  const deny = (message: string) => {
    logDecision(toolName, input, "deny", message);
    return block(message);
  };

  if (!ctx.hasUI) {
    return deny(
      `Permission required but no interactive UI is available: ${reason}`,
    );
  }
  if (ctx.signal?.aborted) {
    return deny(`Permission request cancelled: ${reason}`);
  }

  const question = input
    ? `${reason}\n\n${toolName}: ${input}`
    : `${reason}\n\nAllow this tool call?`;
  const allowLabel = "Allow once";
  let allowed = false;

  try {
    if (ctx.mode === "tui") {
      const result = await showQuestionDialog(ctx.ui, {
        title: "Permission required",
        question,
        options: [
          {
            label: allowLabel,
            description: "Run this tool call",
          },
          {
            label: "Deny",
            description: "Block this tool call",
          },
        ],
        signal: ctx.signal,
      });
      allowed = result?.answer === allowLabel;
    } else {
      const allowChoice = `${allowLabel} — Run this tool call`;
      const choice = await ctx.ui.select(
        `Permission required\n\n${question}`,
        [allowChoice, "Deny — Block this tool call"],
        { signal: ctx.signal },
      );
      allowed = choice === allowChoice;
    }
  } catch {
    return deny(`Permission prompt failed: ${reason}`);
  }

  if (!allowed) {
    const outcome = ctx.signal?.aborted ? "cancelled" : "denied by user";
    return deny(`Permission ${outcome}: ${reason}`);
  }

  logDecision(toolName, input, "allow", `Approved by user: ${reason}`);
  return undefined;
}

export default function (pi: ExtensionAPI) {
  let policy: Policy = DEFAULT_POLICY;
  let projectCwd = "";

  pi.on("session_start", async (_event, ctx) => {
    projectCwd = ctx.cwd;
    policy = loadPolicy(projectCwd);
    initLog(projectCwd, policy);
  });

  pi.on("before_agent_start", async (_event, _ctx) => {
    const allowed = pi
      .getAllTools()
      .map((tool) => tool.name)
      .filter((name) => isToolAllowedAtSessionLevel(name, policy));
    pi.setActiveTools(allowed);
  });

  pi.on("tool_call", async (event, ctx) => {
    const input = extractInput(event.toolName, event.input, projectCwd);
    if (input && isSelfProtected(input)) {
      const reason = "Permission gate config and extensions are self-protected";
      logDecision(event.toolName, input, "deny", reason);
      return block(reason);
    }

    const result = evaluateToolCall(
      event.toolName,
      event.input,
      policy,
      projectCwd,
    );
    if (!result || "block" in result) return result;

    return promptForPermission(event.toolName, input, result.reason, ctx);
  });
}

export type {
  AskResult,
  BlockResult,
  EvaluationResult,
  Mode,
  PathRules,
  Policy,
  ToolRule,
};
export {
  DEFAULT_POLICY,
  evaluateToolCall,
  expandPattern,
  extractInput,
  globToRegex,
  initLog,
  isSelfProtected,
  isToolAllowedAtSessionLevel,
  getPolicyPaths,
  loadJsonFile,
  loadPolicy,
  logDecision,
  MAX_LOG_INPUT_LENGTH,
  matchGlob,
  mergePolicies,
  mergeToolRules,
  normalizePath,
  promptForPermission,
  redact,
  SELF_PROTECTED_PATHS,
};
