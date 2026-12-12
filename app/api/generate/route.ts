import { SAVE_BUDGET_MS } from "@/lib/limits";
import { generateAndSave } from "@/lib/links";
import { PROGRESS_TYPE, type ReportProgress } from "@/lib/progress";
import { isScopeMode, type ScopeMode } from "@/lib/scope";

export const runtime = "nodejs";

// A literal, because Next reads it statically. It must stay at least 5 s above
// RUN_BUDGET_MS + SAVE_BUDGET_MS in lib/limits.ts (240 s + 20 s), so the crawl's own
// deadline answers before the platform's timeout does, and equal MAX_DURATION_MS there.
export const maxDuration = 300;

function errorMessage(error: unknown) {
  if (
    error instanceof Error &&
    ["TimeoutError", "AbortError", "DeadlineError"].includes(error.name)
  ) {
    return "This website took too long to respond. Try again in a moment.";
  }
  // undici reports every connection and TLS failure as `TypeError: fetch failed`.
  if (error instanceof TypeError) {
    return "Could not connect to this website. Check the URL and try again.";
  }
  return error instanceof Error ? error.message : "Could not read this documentation website.";
}

export async function POST(request: Request) {
  let url: unknown;
  let crawl: unknown;
  let scope: unknown;
  try {
    ({ url, crawl, scope = "auto" } = await request.json());
  } catch {
    return Response.json({ error: "Enter a documentation URL." }, { status: 400 });
  }
  if (typeof url !== "string" || url.length > 2048) {
    return Response.json({ error: "Enter a valid documentation URL." }, { status: 400 });
  }
  if (!isScopeMode(scope)) {
    return Response.json({ error: 'Choose "auto", "path" or "site" for scope.' }, { status: 400 });
  }
  const options = { url, scope, crawl: crawl === true, origin: new URL(request.url).origin };
  if (!request.headers.get("accept")?.includes(PROGRESS_TYPE)) {
    const { body, status } = await generate(options, request.signal);
    return Response.json(body, { status });
  }

  const disconnected = new AbortController();
  const signal = AbortSignal.any([request.signal, disconnected.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      function send(event: object) {
        if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      }
      void generate(options, signal, (progress) => send({ progress })).then(({ body }) => {
        send("error" in body ? body : { result: body });
        if (!disconnected.signal.aborted) controller.close();
      });
    },
    cancel() {
      disconnected.abort();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": PROGRESS_TYPE,
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

async function generate(
  { url, scope, crawl, origin }: { url: string; scope: ScopeMode; crawl: boolean; origin: string },
  signal: AbortSignal,
  onProgress?: ReportProgress,
) {
  try {
    const outcome = await generateAndSave(url, crawl ? "crawl" : "auto", {
      scope,
      signal,
      onProgress,
      // One deadline for every storage call in this request (the text, then its record),
      // starting when the crawl ends.
      storage: () => AbortSignal.timeout(SAVE_BUDGET_MS),
    });
    // A protected manual run still returns its text with no link.
    if (outcome.status === "rejected") {
      return {
        status: 413,
        body: {
          error: "This index is too large. Choose This path and enter a smaller section’s URL.",
        },
      };
    }
    const { source: _, ...result } = outcome.result;
    const link = outcome.id ? `${origin}/l/${outcome.id}/llms.txt` : null;
    return {
      status: 200,
      body: { ...result, link, linkProtected: outcome.status === "protected" },
    };
  } catch (error) {
    return { status: 400, body: { error: errorMessage(error) } };
  }
}
