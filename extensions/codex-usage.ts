import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

const CODEX_PROVIDER = "openai-codex";
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const REFRESH_MS = 60_000;
const MIN_REFRESH_INTERVAL_MS = 10_000;

type UsageWindow = {
  used_percent?: unknown;
  limit_window_seconds?: unknown;
  reset_after_seconds?: unknown;
  reset_at?: unknown;
};

type UsagePayload = {
  plan_type?: unknown;
  rate_limit?: {
    limit_reached?: unknown;
    primary_window?: UsageWindow | null;
    secondary_window?: UsageWindow | null;
  } | null;
  credits?: {
    unlimited?: unknown;
    balance?: unknown;
  } | null;
  rate_limit_reset_credits?: {
    available_count?: unknown;
  } | null;
};

type ParsedWindow = {
  usedPercent: number;
  minutes: number | undefined;
  resetAfterSeconds: number | undefined;
};

type ParsedUsage = {
  plan: string | undefined;
  primary: ParsedWindow | undefined;
  secondary: ParsedWindow | undefined;
  credits: string | undefined;
  limitReached: boolean;
  resetCredits: number | undefined;
};

export type CodexUsageState =
  | { kind: "hidden" }
  | { kind: "loading" }
  | { kind: "ready"; usage: ParsedUsage }
  | { kind: "error"; message: string };

export function createCodexUsageTracker(
  pi: ExtensionAPI,
  onChange: () => void,
) {
  let state: CodexUsageState = { kind: "hidden" };
  let timer: ReturnType<typeof setInterval> | undefined;
  let activeContext: ExtensionContext | undefined;
  let lastFetchStartedAt = 0;
  let refreshGeneration = 0;

  const isCodex = (ctx: ExtensionContext) =>
    ctx.model?.provider === CODEX_PROVIDER;

  const publish = (next: CodexUsageState) => {
    state = next;
    onChange();
  };

  const clearTimer = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
  };

  const ensureTimer = (ctx: ExtensionContext) => {
    activeContext = ctx;
    if (timer) return;

    timer = setInterval(() => {
      if (activeContext && isCodex(activeContext)) {
        void refresh(activeContext, "timer");
      }
    }, REFRESH_MS);
  };

  async function refresh(
    ctx: ExtensionContext,
    reason: "startup" | "model" | "response" | "timer",
  ) {
    activeContext = ctx;

    if (!isCodex(ctx)) {
      refreshGeneration += 1;
      clearTimer();
      if (state.kind !== "hidden") publish({ kind: "hidden" });
      return;
    }

    const now = Date.now();
    if (now - lastFetchStartedAt < MIN_REFRESH_INTERVAL_MS) return;
    lastFetchStartedAt = now;
    const generation = ++refreshGeneration;

    if (state.kind !== "ready") publish({ kind: "loading" });

    try {
      const usage = await fetchUsage(ctx);
      if (generation === refreshGeneration) publish({ kind: "ready", usage });
    } catch (error) {
      if (generation === refreshGeneration) {
        publish({ kind: "error", message: errorMessage(error) });
      }
    }

    ensureTimer(ctx);
  }

  pi.on("session_start", (_event, ctx) => {
    void refresh(ctx, "startup");
  });
  pi.on("model_select", (_event, ctx) => {
    lastFetchStartedAt = 0;
    void refresh(ctx, "model");
  });
  pi.on("agent_end", (_event, ctx) => {
    void refresh(ctx, "response");
  });
  pi.on("session_shutdown", () => {
    refreshGeneration += 1;
    activeContext = undefined;
    clearTimer();
  });

  return {
    getState: () => state,
    refresh: (ctx: ExtensionContext) => refresh(ctx, "response"),
  };
}

export function formatCodexUsage(state: CodexUsageState): string | undefined {
  switch (state.kind) {
    case "hidden":
      return undefined;
    case "loading":
      return "codex usage…";
    case "error":
      return `codex usage? ${shorten(state.message)}`;
    case "ready": {
      const details = [
        state.usage.plan,
        formatWindow(state.usage.primary, "5h"),
        state.usage.secondary && formatWindow(state.usage.secondary, "wk"),
        state.usage.limitReached && "limited",
        state.usage.credits && `$${state.usage.credits}`,
        state.usage.resetCredits && `resets:${state.usage.resetCredits}`,
      ].filter((value): value is string => Boolean(value));
      return `codex ${details.join(" · ")}`;
    }
  }
}

async function fetchUsage(ctx: ExtensionContext) {
  const model = ctx.model;
  if (!model) throw new Error("no active model");

  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok) throw new Error(auth.error);
  if (!auth.apiKey) throw new Error("no Codex auth token");

  const accountId = extractAccountId(auth.apiKey);
  const headers = new Headers(auth.headers);
  headers.set("authorization", `Bearer ${auth.apiKey}`);
  headers.set("chatgpt-account-id", accountId);
  headers.set("originator", "pi");
  headers.set("accept", "application/json");

  const response = await fetch(USAGE_URL, { headers, signal: ctx.signal });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`HTTP ${response.status}: ${shorten(text)}`);

  return parseUsagePayload(parseJsonObject(text));
}

function parseUsagePayload(value: Record<string, unknown>) {
  const payload = value as UsagePayload;
  const rateLimit = objectOrUndefined(payload.rate_limit);
  const credits = objectOrUndefined(payload.credits);
  const resetCredits = objectOrUndefined(payload.rate_limit_reset_credits);

  return {
    plan: stringOrUndefined(payload.plan_type),
    primary: parseWindow(objectOrUndefined(rateLimit?.primary_window)),
    secondary: parseWindow(objectOrUndefined(rateLimit?.secondary_window)),
    credits: parseCredits(credits),
    limitReached: rateLimit?.limit_reached === true,
    resetCredits: numberOrUndefined(resetCredits?.available_count),
  } satisfies ParsedUsage;
}

function parseWindow(value: Record<string, unknown> | undefined) {
  if (!value) return undefined;
  const usedPercent = numberOrUndefined(value.used_percent);
  if (usedPercent === undefined) return undefined;

  const seconds = numberOrUndefined(value.limit_window_seconds);
  const resetAt = numberOrUndefined(value.reset_at);
  const resetAfterSeconds =
    numberOrUndefined(value.reset_after_seconds) ??
    (resetAt ? resetAt - Math.floor(Date.now() / 1_000) : undefined);
  return {
    usedPercent,
    minutes: seconds && seconds > 0 ? Math.ceil(seconds / 60) : undefined,
    resetAfterSeconds:
      resetAfterSeconds && resetAfterSeconds > 0
        ? resetAfterSeconds
        : undefined,
  } satisfies ParsedWindow;
}

function parseCredits(value: Record<string, unknown> | undefined) {
  if (!value) return undefined;
  if (value.unlimited === true) return "∞";

  if (typeof value.balance === "string" && value.balance.length > 0) {
    return value.balance;
  }
  if (typeof value.balance === "number" && Number.isFinite(value.balance)) {
    return value.balance.toFixed(2);
  }
  return undefined;
}

function formatWindow(window: ParsedWindow | undefined, fallbackLabel: string) {
  if (!window) return undefined;
  const label = window.minutes ? formatMinutes(window.minutes) : fallbackLabel;
  const reset = window.resetAfterSeconds
    ? ` (${formatDuration(window.resetAfterSeconds)})`
    : "";
  return `${label}:${Math.round(window.usedPercent)}%${reset}`;
}

function formatMinutes(minutes: number) {
  if (minutes >= 60 * 24 * 6) return "wk";
  if (minutes >= 60) return `${Math.round(minutes / 60)}h`;
  return `${minutes}m`;
}

function formatDuration(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  if (minutes >= 60 * 24) {
    const days = Math.floor(minutes / (60 * 24));
    const hours = Math.floor((minutes % (60 * 24)) / 60);
    return hours ? `${days}d ${hours}h` : `${days}d`;
  }
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h`;
  return `${minutes}m`;
}

function extractAccountId(token: string) {
  const parts = token.split(".");
  const payload = parts[1];
  if (parts.length !== 3 || !payload) throw new Error("invalid Codex token");

  const decoded = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as unknown;
  const auth = objectOrUndefined(
    objectOrUndefined(decoded)?.["https://api.openai.com/auth"],
  );
  const accountId = stringOrUndefined(auth?.chatgpt_account_id);
  if (!accountId) throw new Error("Codex token missing account id");
  return accountId;
}

function parseJsonObject(text: string) {
  const parsed = JSON.parse(text) as unknown;
  const object = objectOrUndefined(parsed);
  if (!object) throw new Error("usage response is not an object");
  return object;
}

function objectOrUndefined(
  value: unknown,
): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function numberOrUndefined(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function stringOrUndefined(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function shorten(value: string) {
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed.length > 120 ? `${trimmed.slice(0, 117)}…` : trimmed;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

const CODEX_USAGE_WIDGET_ID = "zz-codex-usage";

export default function codexUsage(pi: ExtensionAPI) {
  let activeContext: ExtensionContext | undefined;
  const tracker = createCodexUsageTracker(pi, () => {
    if (activeContext) updateWidget(activeContext);
  });

  const updateWidget = (ctx: ExtensionContext) => {
    const status = formatCodexUsage(tracker.getState());
    ctx.ui.setStatus(
      CODEX_USAGE_WIDGET_ID,
      status ? ctx.ui.theme.fg("dim", status) : undefined,
    );
  };

  const rememberContext = (_event: unknown, ctx: ExtensionContext) => {
    activeContext = ctx;
    updateWidget(ctx);
  };

  pi.on("session_start", rememberContext);
  pi.on("model_select", rememberContext);
  pi.on("agent_end", rememberContext);
  pi.on("session_shutdown", () => {
    activeContext?.ui.setStatus(CODEX_USAGE_WIDGET_ID, undefined);
    activeContext?.ui.setWidget(CODEX_USAGE_WIDGET_ID, undefined);
    activeContext = undefined;
  });
}
