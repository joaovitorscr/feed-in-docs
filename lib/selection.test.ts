import assert from "node:assert/strict";
import { test } from "node:test";

import { estimateTokens, indexSections, selectedText } from "./selection.ts";

test("selection keeps the summary, source ordering, duplicate headings and original newlines", () => {
  const header = "# Acme\r\n\r\n> Summary\r\n\r\n";
  const a = "## Setup\r\n\r\n- [A](https://example.org/a)\r\n\r\n";
  const b = "## Setup\r\n\r\n- [B](https://example.org/b)\r\n\r\n";
  const c = "## API\r\n### Auth\r\n- [C](https://example.org/c)";
  const text = header + a + b + c;
  const sections = indexSections(text);
  assert.equal(selectedText(text, sections, new Set()), text);
  assert.equal(selectedText(text, sections, new Set([sections[1].start])), header + a + c);
  assert.equal(selectedText(text, sections, new Set(sections.map((s) => s.start))), "");
  assert.ok(estimateTokens(header + a + c) < estimateTokens(text));
});

test("fenced examples and subheadings stay in their enclosing section", () => {
  const sample = [
    "# Acme",
    "## A",
    "````md",
    "```",
    "## code",
    "````",
    "~~~",
    "## more",
    "~~~",
    "### Child",
    "## B",
  ].join("\n");
  assert.deepEqual(
    indexSections(sample).map((s) => s.title),
    ["A", "B"],
  );
});

test("unsectioned indexes are preserved and estimates count multibyte text", () => {
  const text = "# Docs\n- [Intro](https://example.org/)";
  assert.equal(selectedText(text, indexSections(text), new Set()), text);
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("📖é"), 2);
});
