import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  createCompatibleCrawlTool,
  createCompatibleScrapeTool,
  createCompatibleSearchTool,
} from "./compat.ts";
import { createWebFetchTool } from "./webfetch.ts";
import { createWebSearchTool } from "./websearch.ts";

export default function webToolsExtension(pi: ExtensionAPI) {
  pi.registerTool(createWebFetchTool());
  pi.registerTool(createWebSearchTool());
  pi.registerTool(createCompatibleSearchTool());
  pi.registerTool(createCompatibleScrapeTool());
  pi.registerTool(createCompatibleCrawlTool());
}
