import { StringEnum } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { createOperationSignal, normalizeAndValidateUrl } from "./network.ts";
import {
  appendExpandHint,
  appendExpandedPreview,
  getTextContent,
} from "./render.ts";
import { truncateTextOutput } from "./truncation.ts";
import type { NormalizedSearchResult } from "./types.ts";
import { createWebFetchTool } from "./webfetch.ts";
import { createWebSearchTool } from "./websearch.ts";

const SEARCH_SOURCES = ["web", "news", "images"] as const;
const SITEMAP_VALUES = ["include", "skip", "only"] as const;
const DEFAULT_CRAWL_LIMIT = 20;
const MAX_CRAWL_LIMIT = 100;
const DEFAULT_DISCOVERY_DEPTH = 2;
const DEFAULT_CRAWL_TIMEOUT_SECONDS = 120;
const DEFAULT_SCRAPE_TIMEOUT_MS = 30_000;

type SearchSource = (typeof SEARCH_SOURCES)[number];
type SitemapMode = (typeof SITEMAP_VALUES)[number];
type ToolTheme = {
  fg(name: string, value: string): string;
  bold(value: string): string;
};
type ToolResult = {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
};

type SearchParams = {
  query: string;
  limit?: number;
  source?: SearchSource;
  scrapeResults?: boolean;
};

type ScrapeParams = {
  url: string;
  onlyMainContent?: boolean;
  waitFor?: number;
  timeout?: number;
  includeMetadata?: boolean;
};

type CrawlParams = {
  url: string;
  limit?: number;
  maxDiscoveryDepth?: number;
  includePaths?: string[];
  excludePaths?: string[];
  crawlEntireDomain?: boolean;
  allowSubdomains?: boolean;
  sitemap?: SitemapMode;
  onlyMainContent?: boolean;
  timeout?: number;
};

type CrawlDocument = {
  markdown: string;
  metadata: {
    sourceURL: string;
    title?: string;
  };
};

type CrawlOutput = {
  documents: CrawlDocument[];
  requestedUrl: string;
  pagesCrawled: number;
};

const webFetch = createWebFetchTool();
const webSearch = createWebSearchTool();

export function createCompatibleSearchTool() {
  return {
    name: "search",
    label: "Search Web",
    description:
      "Search the public web for current information. Compatible with Firecrawl's search tool; results use the web-tools provider.",
    promptSnippet: "Search the public web for current information and sources.",
    promptGuidelines: [
      "Use search for current web information or source discovery.",
      "Use scrape for the full readable content of one result.",
      "Use crawl for multiple related pages on one website.",
    ],
    parameters: Type.Object({
      query: Type.String({ description: "The web search query." }),
      limit: Type.Optional(
        Type.Number({
          description: "Maximum number of results. Defaults to 5.",
          minimum: 1,
          maximum: 20,
        }),
      ),
      source: Type.Optional(
        StringEnum([...SEARCH_SOURCES], {
          description:
            "Result source. Accepted for compatibility; web-tools currently searches the public web for all source values.",
        }),
      ),
      scrapeResults: Type.Optional(
        Type.Boolean({
          description:
            "Whether to fetch markdown for each result. Defaults to false.",
        }),
      ),
    }),
    async execute(
      toolCallId: string,
      params: SearchParams,
      signal?: AbortSignal,
      onUpdate?: (...args: any[]) => void,
    ) {
      const source = params.source ?? "web";
      const limit = clamp(params.limit ?? 5, 1, 20);
      const result = await webSearch.execute(
        toolCallId,
        { query: params.query, maxResults: limit, depth: "auto" },
        signal,
        onUpdate,
      );
      const results = result.details?.results ?? [];
      const enrichedResults = params.scrapeResults
        ? await scrapeSearchResults(results, signal, onUpdate)
        : results;
      const output = await formatCompatOutput(
        { [source]: enrichedResults },
        "search",
      );

      return {
        content: [{ type: "text" as const, text: output.text }],
        details: {
          query: params.query,
          source,
          provider: result.details?.provider ?? "exa",
          resultCount: enrichedResults.length,
          scrapeResults: params.scrapeResults ?? false,
          truncated: output.truncated,
          fullOutputPath: output.fullOutputPath,
          results: enrichedResults,
        },
      };
    },
    renderCall(args: SearchParams, theme: ToolTheme) {
      return new Text(
        `${theme.fg("toolTitle", theme.bold("search "))}${theme.fg("accent", JSON.stringify(args.query))}`,
        0,
        0,
      );
    },
    renderResult(
      result: ToolResult,
      options: ToolRenderOptions,
      theme: ToolTheme,
    ) {
      return renderCompatResult(result, options, theme, "Searching...");
    },
  };
}

export function createCompatibleScrapeTool() {
  return {
    name: "scrape",
    label: "Scrape Page",
    description:
      "Fetch one public URL as readable markdown. Compatible with Firecrawl's scrape tool.",
    promptSnippet: "Fetch one URL as readable markdown.",
    promptGuidelines: [
      "Use scrape for the full readable markdown content of one known URL.",
      "Use crawl when content is needed from multiple related pages.",
    ],
    parameters: Type.Object({
      url: Type.String({ description: "The URL to scrape." }),
      onlyMainContent: Type.Optional(
        Type.Boolean({
          description: "Return only the main page content. Defaults to true.",
        }),
      ),
      waitFor: Type.Optional(
        Type.Number({
          description:
            "Milliseconds to wait before fetching. Direct web-tools fetch does not execute JavaScript.",
          minimum: 0,
        }),
      ),
      timeout: Type.Optional(
        Type.Number({
          description: "Request timeout in milliseconds. Defaults to 30000.",
          minimum: 1,
        }),
      ),
      includeMetadata: Type.Optional(
        Type.Boolean({
          description: "Append fetch metadata to the markdown output.",
        }),
      ),
    }),
    async execute(
      toolCallId: string,
      params: ScrapeParams,
      signal?: AbortSignal,
      onUpdate?: (...args: any[]) => void,
    ) {
      const waitFor = Math.max(0, Math.round(params.waitFor ?? 0));
      const timeout = Math.max(
        1,
        Math.round(params.timeout ?? DEFAULT_SCRAPE_TIMEOUT_MS),
      );
      const composed = createOperationSignal(timeout + waitFor, signal);

      try {
        await delay(waitFor, composed.signal);
        const result = await webFetch.execute(
          toolCallId,
          {
            url: params.url,
            format: "markdown",
            timeout: clamp(Math.ceil(timeout / 1_000), 1, 120),
          },
          composed.signal,
          onUpdate,
        );
        const markdown = getTextContent(result.content);
        const details = result.details;
        const metadata = {
          requestedUrl: details?.requestedUrl ?? params.url,
          finalUrl: details?.finalUrl ?? params.url,
          mime: details?.mime,
          status: details?.status,
          bytes: details?.bytes,
          onlyMainContent: params.onlyMainContent ?? true,
        };
        const outputText = params.includeMetadata
          ? `${markdown}\n\nMetadata:\n${JSON.stringify(metadata, null, 2)}`
          : markdown;
        const output = await truncateTextOutput(outputText, {
          tempPrefix: "pi-scrape-",
          fileName: "output.md",
        });

        return {
          content: [{ type: "text" as const, text: output.text }],
          details: {
            ...metadata,
            truncated: output.truncated,
            fullOutputPath: output.fullOutputPath,
          },
        };
      } finally {
        composed.cleanup();
      }
    },
    renderCall(args: ScrapeParams, theme: ToolTheme) {
      return new Text(
        `${theme.fg("toolTitle", theme.bold("scrape "))}${theme.fg("accent", args.url)}`,
        0,
        0,
      );
    },
    renderResult(
      result: ToolResult,
      options: ToolRenderOptions,
      theme: ToolTheme,
    ) {
      return renderCompatResult(result, options, theme, "Scraping...");
    },
  };
}

export function createCompatibleCrawlTool() {
  return {
    name: "crawl",
    label: "Crawl Website",
    description:
      "Crawl multiple related pages from a public website and return markdown documents. Compatible with Firecrawl's crawl tool.",
    promptSnippet: "Crawl multiple pages from one public website.",
    promptGuidelines: [
      "Use crawl for multiple related pages on one website.",
      "Keep limits low; use scrape for one known URL.",
    ],
    parameters: Type.Object({
      url: Type.String({ description: "The starting URL to crawl." }),
      limit: Type.Optional(
        Type.Number({
          description: "Maximum pages to crawl. Defaults to 20; maximum 100.",
          minimum: 1,
          maximum: 100,
        }),
      ),
      maxDiscoveryDepth: Type.Optional(
        Type.Number({
          description: "Maximum link-discovery depth from the starting URL.",
          minimum: 0,
        }),
      ),
      includePaths: Type.Optional(
        Type.Array(Type.String(), {
          description: "URL pathname regex patterns to include.",
        }),
      ),
      excludePaths: Type.Optional(
        Type.Array(Type.String(), {
          description: "URL pathname regex patterns to exclude.",
        }),
      ),
      crawlEntireDomain: Type.Optional(
        Type.Boolean({
          description: "Allow paths outside the starting pathname.",
        }),
      ),
      allowSubdomains: Type.Optional(
        Type.Boolean({ description: "Allow crawling subdomains." }),
      ),
      sitemap: Type.Optional(
        StringEnum([...SITEMAP_VALUES], {
          description: "Whether to include, skip, or only use sitemap URLs.",
        }),
      ),
      onlyMainContent: Type.Optional(
        Type.Boolean({
          description: "Extract only the main content. Defaults to true.",
        }),
      ),
      timeout: Type.Optional(
        Type.Number({
          description: "Maximum crawl time in seconds. Defaults to 120.",
          minimum: 1,
          maximum: 600,
        }),
      ),
    }),
    async execute(
      toolCallId: string,
      params: CrawlParams,
      signal?: AbortSignal,
      onUpdate?: (...args: any[]) => void,
    ) {
      const timeoutSeconds = clamp(
        params.timeout ?? DEFAULT_CRAWL_TIMEOUT_SECONDS,
        1,
        600,
      );
      const composed = createOperationSignal(timeoutSeconds * 1_000, signal);

      try {
        const output = await crawlWebsite(
          toolCallId,
          params,
          composed.signal,
          onUpdate,
        );
        const formatted = await formatCompatOutput(output, "crawl");
        return {
          content: [{ type: "text" as const, text: formatted.text }],
          details: {
            ...output,
            truncated: formatted.truncated,
            fullOutputPath: formatted.fullOutputPath,
          },
        };
      } finally {
        composed.cleanup();
      }
    },
    renderCall(args: CrawlParams, theme: ToolTheme) {
      return new Text(
        `${theme.fg("toolTitle", theme.bold("crawl "))}${theme.fg("accent", args.url)}`,
        0,
        0,
      );
    },
    renderResult(
      result: ToolResult,
      options: ToolRenderOptions,
      theme: ToolTheme,
    ) {
      return renderCompatResult(result, options, theme, "Crawling...");
    },
  };
}

type ToolRenderOptions = { expanded: boolean; isPartial: boolean };

function renderCompatResult(
  result: ToolResult,
  options: ToolRenderOptions,
  theme: ToolTheme,
  partialText: string,
) {
  if (options.isPartial) {
    return new Text(theme.fg("warning", partialText), 0, 0);
  }
  if (result.isError) {
    return new Text(
      theme.fg(
        "error",
        `✗ ${getTextContent(result.content) || "Operation failed"}`,
      ),
      0,
      0,
    );
  }

  const details = result.details;
  const resultCount =
    isRecord(details) && typeof details.resultCount === "number"
      ? details.resultCount
      : isRecord(details) && typeof details.pagesCrawled === "number"
        ? details.pagesCrawled
        : undefined;
  let text = theme.fg(
    "success",
    `✓ ${resultCount === undefined ? "Completed" : `${resultCount} results`}`,
  );
  if (isRecord(details) && details.truncated === true) {
    text += theme.fg("warning", " [truncated]");
  }
  text = appendExpandHint(text, options.expanded);

  if (options.expanded) {
    text = appendExpandedPreview(text, getTextContent(result.content), theme, {
      maxLines: 16,
      maxColumns: 220,
    });
    if (isRecord(details) && typeof details.fullOutputPath === "string") {
      text += `\n${theme.fg("dim", `Full output: ${details.fullOutputPath}`)}`;
    }
  }
  return new Text(text, 0, 0);
}

async function scrapeSearchResults(
  results: NormalizedSearchResult[],
  signal: AbortSignal | undefined,
  onUpdate: ((...args: any[]) => void) | undefined,
) {
  const output = [];
  for (const result of results) {
    try {
      const fetched = await webFetch.execute(
        `search-${result.url}`,
        { url: result.url, format: "markdown", timeout: 30 },
        signal,
        onUpdate,
      );
      output.push({
        ...result,
        markdown: getTextContent(fetched.content),
      });
    } catch (error) {
      output.push({
        ...result,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return output;
}

async function crawlWebsite(
  toolCallId: string,
  params: CrawlParams,
  signal: AbortSignal,
  onUpdate: ((...args: any[]) => void) | undefined,
): Promise<CrawlOutput> {
  const startUrl = normalizeAndValidateUrl(params.url);
  const limit = clamp(params.limit ?? DEFAULT_CRAWL_LIMIT, 1, MAX_CRAWL_LIMIT);
  const maxDepth = Math.max(
    0,
    Math.round(params.maxDiscoveryDepth ?? DEFAULT_DISCOVERY_DEPTH),
  );
  const includePaths = compilePathPatterns(params.includePaths);
  const excludePaths = compilePathPatterns(params.excludePaths);
  const sitemap = params.sitemap ?? "skip";
  const sitemapUrls =
    sitemap === "skip" ? [] : await discoverSitemap(startUrl, signal);
  const initialUrls =
    sitemap === "only" && sitemapUrls.length > 0
      ? sitemapUrls
      : [startUrl, ...(sitemap === "include" ? sitemapUrls : [])];
  const queue = initialUrls.map((url) => ({ url, depth: 0 }));
  const visited = new Set<string>();
  const documents: CrawlDocument[] = [];

  while (queue.length > 0 && documents.length < limit) {
    const current = queue.shift();
    if (!current) break;
    const normalizedUrl = normalizeCrawlUrl(current.url);
    if (!normalizedUrl || visited.has(normalizedUrl.href)) continue;
    if (
      !isAllowedUrl(normalizedUrl, startUrl, params, includePaths, excludePaths)
    ) {
      continue;
    }
    visited.add(normalizedUrl.href);
    onUpdate?.({
      content: [
        {
          type: "text",
          text: `Crawling ${documents.length + 1}/${limit}: ${normalizedUrl.href}`,
        },
      ],
      details: { pagesCrawled: documents.length, limit },
    });

    const fetched = await webFetch.execute(
      `${toolCallId}-${documents.length}`,
      {
        url: normalizedUrl.href,
        format: "markdown",
        timeout: 120,
      },
      signal,
      undefined,
    );
    const markdown = getTextContent(fetched.content);
    const finalUrl = fetched.details?.finalUrl ?? normalizedUrl.href;
    documents.push({
      markdown,
      metadata: {
        sourceURL: finalUrl,
        title: firstHeading(markdown),
      },
    });

    if (current.depth >= maxDepth) continue;
    for (const link of extractLinks(markdown, finalUrl)) {
      if (!visited.has(link.href)) {
        queue.push({ url: link, depth: current.depth + 1 });
      }
    }
  }

  return {
    documents,
    requestedUrl: startUrl.href,
    pagesCrawled: documents.length,
  };
}

function compilePathPatterns(patterns: string[] | undefined) {
  return (patterns ?? []).map((pattern) => new RegExp(pattern));
}

function isAllowedUrl(
  url: URL,
  startUrl: URL,
  params: CrawlParams,
  includePaths: RegExp[],
  excludePaths: RegExp[],
) {
  const sameHost =
    url.hostname === startUrl.hostname ||
    (params.allowSubdomains === true &&
      url.hostname.endsWith(`.${startUrl.hostname}`));
  if (!sameHost) return false;

  if (params.crawlEntireDomain !== true) {
    const basePath = startUrl.pathname.endsWith("/")
      ? startUrl.pathname
      : `${startUrl.pathname}/`;
    if (
      url.pathname !== startUrl.pathname &&
      !url.pathname.startsWith(basePath)
    ) {
      return false;
    }
  }

  if (
    includePaths.length > 0 &&
    !includePaths.some((pattern) => pattern.test(url.pathname))
  ) {
    return false;
  }
  if (excludePaths.some((pattern) => pattern.test(url.pathname))) return false;
  return true;
}

function extractLinks(markdown: string, baseUrl: string) {
  const links: URL[] = [];
  const markdownLinks = /\]\((?:<)?([^)>\s]+)(?:>)?(?:\s+"[^"]*")?\)/g;
  const angleLinks = /<(https?:\/\/[^>]+)>/g;
  for (const match of markdown.matchAll(markdownLinks))
    addLink(match[1], baseUrl, links);
  for (const match of markdown.matchAll(angleLinks))
    addLink(match[1], baseUrl, links);
  return links;
}

function addLink(value: string | undefined, baseUrl: string, links: URL[]) {
  if (!value) return;
  try {
    const url = new URL(value, baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    url.hash = "";
    links.push(url);
  } catch {
    // Ignore malformed links.
  }
}

async function discoverSitemap(startUrl: URL, signal: AbortSignal) {
  const sitemapUrl = new URL("/sitemap.xml", startUrl);
  try {
    const result = await webFetch.execute(
      `sitemap-${startUrl.href}`,
      { url: sitemapUrl.href, format: "text", timeout: 30 },
      signal,
      undefined,
    );
    const text = getTextContent(result.content);
    return [...text.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)]
      .map((match) => {
        try {
          return new URL(match[1], sitemapUrl);
        } catch {
          return undefined;
        }
      })
      .filter((url): url is URL => url !== undefined);
  } catch {
    return [];
  }
}

function normalizeCrawlUrl(url: URL) {
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  url.hash = "";
  return url;
}

function firstHeading(markdown: string) {
  return markdown.match(/^#\s+(.+)$/m)?.[1]?.trim();
}

async function formatCompatOutput(value: unknown, operation: string) {
  const output = JSON.stringify(value, null, 2);
  const truncated = await truncateTextOutput(output, {
    tempPrefix: `pi-${operation}-`,
    fileName: "output.json",
  });
  return {
    text: truncated.text,
    truncated: truncated.truncated,
    fullOutputPath: truncated.fullOutputPath,
  };
}

function delay(ms: number, signal: AbortSignal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Operation cancelled"),
      );
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
