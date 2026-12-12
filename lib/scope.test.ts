import assert from "node:assert/strict";
import { test } from "node:test";

import { publishedLlmsTxt } from "./published.ts";
import { inScope, scopeRule, widenScope } from "./scope.ts";

const url = (path: string) => new URL(path, "https://example.com");

test("one URL can cover the docs section, a single folder or the whole site", () => {
  const start = url("/docs/api/");
  assert.equal(scopeRule(start, "auto").path, "/docs/");
  assert.equal(scopeRule(start, "path").path, "/docs/api/");
  assert.equal(scopeRule(start, "site").path, "/");
  assert.equal(scopeRule(url("/docs/3.2/api"), "auto").path, "/docs/3.2/");
});

test("This path includes the folder and descendants, excluding similar names", () => {
  for (const path of ["/docs/api", "/docs/api/", "/docs/api/index.html?q=1#intro"]) {
    const rule = scopeRule(url(path), "path");
    const scope = widenScope(rule, 1);
    assert.equal(scope, "/docs/api/");
    assert.ok(inScope(url("/docs/api"), scope));
    assert.ok(inScope(url("/docs/api/auth"), scope));
    assert.ok(!inScope(url("/docs/api-client"), scope));
    assert.ok(!inScope(url("/docs/"), scope));
  }
});

test("a redirect can change the automatic section but cannot move an explicit path", () => {
  const start = url("/guide");
  assert.equal(scopeRule(start, "auto", url("/en/docs/intro")).path, "/en/docs/");
  assert.equal(scopeRule(start, "path", url("/guide/intro")).path, "/guide/");
  assert.throws(() => scopeRule(start, "path", url("/")), /outside the selected path/);
});

test("only Auto widens a sparse folder in a crawl or a published index", () => {
  const start = url("/en/guide/");
  const auto = scopeRule(start, "auto");
  const path = scopeRule(start, "path");
  assert.equal(widenScope(auto, 1), "/en/");
  assert.equal(widenScope(auto, 5), "/en/guide/");
  assert.equal(widenScope(path, 1), "/en/guide/");

  const file = url("/llms.txt");
  const body = [
    "# Acme",
    "- [Intro](/en/guide/intro)",
    "- [Other site](https://other.example/en/guide/intro)",
    ...["a", "b", "c", "d"].map((name) => `- [${name}](/en/${name})`),
  ].join("\n");
  assert.equal(publishedLlmsTxt(body, file, auto)?.count, 5);
  const limited = publishedLlmsTxt(body, file, path);
  assert.equal(limited?.scope, "/en/guide/");
  assert.equal(limited?.text, "# Acme\n\n- [Intro](https://example.com/en/guide/intro)\n");
  assert.equal(publishedLlmsTxt(body, file, scopeRule(url("/en/missing"), "path")), null);
});
