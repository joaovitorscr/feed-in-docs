import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "../app/api/generate/route.ts";
import { generateLlmsTxt } from "./generate.ts";
import { PROGRESS_TYPE, readProgress, type Progress } from "./progress.ts";

test("network chunks may split UTF-8 and combine events", async () => {
  const bytes = new TextEncoder().encode(
    '{"progress":{"stage":"starting"}}\n{"result":{"text":"文"}}\n',
  );
  const split = bytes.indexOf(0xe6) + 1;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, split));
      controller.enqueue(bytes.slice(split));
      controller.close();
    },
  });
  const updates: Progress[] = [];
  assert.deepEqual(await readProgress(stream, (event) => updates.push(event)), { text: "文" });
  assert.deepEqual(updates, [{ stage: "starting" }]);
  await assert.rejects(
    readProgress(new Response("partial").body!, () => {}),
    /connection closed/,
  );
});

test("a progress request streams errors and normal API callers still get HTTP errors", async () => {
  const send = (accept: string) =>
    POST(
      new Request("https://example.com/api/generate", {
        method: "POST",
        headers: { accept },
        body: JSON.stringify({ url: "invalid" }),
      }),
    );
  const response = await send(PROGRESS_TYPE);
  assert.equal(response.headers.get("Content-Type"), PROGRESS_TYPE);
  await assert.rejects(
    readProgress(response.body!, () => {}),
    /valid documentation URL/,
  );
  assert.equal((await send("application/json")).status, 400);
});

test("page counts reflect newly discovered links and failed requests", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const body = new Map([
      ["/docs", '<a href="/docs/guide">Guide</a>'],
      ["/docs/guide", '<a href="/docs/missing">More</a>'],
    ]).get(url.pathname);
    return body
      ? new Response(body, { headers: { "Content-Type": "text/html" } })
      : new Response(null, { status: 404 });
  });
  const updates: Progress[] = [];
  const result = await generateLlmsTxt("https://192.0.2.1/docs", {
    onProgress: (event) => updates.push(event),
  });
  assert.equal(result.count, 2);
  const pages = updates.filter((event) => event.stage === "pages");
  assert.deepEqual(pages[0], { stage: "pages", read: 1, pending: 1, failed: 0 });
  assert.deepEqual(pages.at(-1), { stage: "pages", read: 2, pending: 0, failed: 1 });
  assert.equal(updates.at(-1)?.stage, "composing");
});

test("cancelling the stream aborts in-flight requests without starting the next page", async (t) => {
  const pending: AbortSignal[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, { signal }: { signal: AbortSignal }) => {
    if (url.pathname === "/docs")
      return new Response(
        Array.from({ length: 12 }, (_, i) => `<a href="/docs/${i}">Page</a>`).join(""),
        { headers: { "Content-Type": "text/html" } },
      );
    if (!url.pathname.startsWith("/docs/")) return new Response(null, { status: 404 });
    pending.push(signal);
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  });
  const response = await POST(
    new Request("https://example.com/api/generate", {
      method: "POST",
      headers: { accept: PROGRESS_TYPE },
      body: JSON.stringify({ url: "https://192.0.2.1/docs", crawl: true }),
    }),
  );
  const reader = response.body!.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    assert.ok(!done);
    if (new TextDecoder().decode(value).includes('"pages"')) break;
  }
  await reader.cancel();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending.length, 8);
  assert.ok(pending.every((signal) => signal.aborted));
});
