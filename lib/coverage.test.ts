import assert from "node:assert/strict";
import { test } from "node:test";
import { generateLlmsTxt } from "./generate.ts";
import { replacementRisk } from "./index-quality.ts";

test("partial runs, lost pages and large drops preserve the previous copy", () => {
  const old = { count: 4, truncated: false };
  const next = { count: 3, truncated: false, failed: 0 };
  assert.equal(replacementRisk(next, old), null);
  assert.equal(replacementRisk({ ...next, truncated: true }, old), "newly-truncated");
  assert.equal(replacementRisk({ ...next, failed: 1 }, old), "missing-pages");
  assert.equal(replacementRisk({ ...next, count: 1 }, old), "shrank");
  assert.equal(replacementRisk({ ...next, truncated: true }), "newly-truncated");
  assert.equal(replacementRisk({ ...next, count: 2 }, old), null);
});

test("Markdown seeds and linked pages use the normal crawl, dedupe and scope rules", async (t) => {
  const origin = "https://192.0.2.1";
  const visited: string[] = [];
  t.mock.method(globalThis, "fetch", (url: URL) => {
    const { pathname } = url;
    visited.push(pathname);
    if (pathname === "/docs/start.md")
      return new Response(
        "---\ntitle: internal\n---\n# Getting **started**\n\nInstall the CLI.\n\n[API](./api.md#intro) [Same](./api.md) [Other](/blog)\n\n```\n[code](/docs/fake)\n```",
        { headers: { "Content-Type": "text/markdown; charset=utf-8" } },
      );
    if (pathname === "/docs/api.md")
      return new Response("# API\n\nUse the [SDK](sdk).", {
        headers: { "Content-Type": "text/plain" },
      });
    if (pathname === "/docs/sdk")
      return new Response("<h1>SDK</h1><a href='/docs/last'>More</a>", {
        headers: { "Content-Type": "text/html" },
      });
    if (pathname === "/docs/last")
      return new Response("# Last", { headers: { "Content-Type": "text/x-markdown" } });
    return new Response(null, { status: 404 });
  });
  const result = await generateLlmsTxt(origin + "/docs/start.md", { crawl: true });
  assert.equal(result.count, 4);
  assert.equal(result.failed, 0);
  assert.ok(
    result.text.includes("[Getting started](" + origin + "/docs/start.md): Install the CLI."),
  );
  assert.ok(result.text.includes("[API](" + origin + "/docs/api.md): Use the SDK."));
  assert.deepEqual(
    visited.filter((p) => p.startsWith("/docs/")),
    ["/docs/start.md", "/docs/api.md", "/docs/sdk", "/docs/last"],
  );
  assert.ok(!visited.includes("/blog"));
});
