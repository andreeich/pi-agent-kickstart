import assert from "node:assert/strict";
import test from "node:test";
import {
  createCompatibleCrawlTool,
  createCompatibleScrapeTool,
  createCompatibleSearchTool,
} from "./compat.ts";

test("preserves Firecrawl-compatible tool names", () => {
  assert.deepEqual(
    [
      createCompatibleSearchTool(),
      createCompatibleScrapeTool(),
      createCompatibleCrawlTool(),
    ].map((tool) => tool.name),
    ["search", "scrape", "crawl"],
  );
});

test("preserves Firecrawl-compatible parameter schemas", () => {
  const search = createCompatibleSearchTool();
  const scrape = createCompatibleScrapeTool();
  const crawl = createCompatibleCrawlTool();

  assert.deepEqual(Object.keys(search.parameters.properties), [
    "query",
    "limit",
    "source",
    "scrapeResults",
  ]);
  assert.deepEqual(Object.keys(scrape.parameters.properties), [
    "url",
    "onlyMainContent",
    "waitFor",
    "timeout",
    "includeMetadata",
  ]);
  assert.deepEqual(Object.keys(crawl.parameters.properties), [
    "url",
    "limit",
    "maxDiscoveryDepth",
    "includePaths",
    "excludePaths",
    "crawlEntireDomain",
    "allowSubdomains",
    "sitemap",
    "onlyMainContent",
    "timeout",
  ]);
});
