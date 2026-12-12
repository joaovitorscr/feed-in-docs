export const PROGRESS_TYPE = "application/x-ndjson";

export type Progress =
  | { stage: "starting" | "checking" | "sitemaps" | "composing" | "saving" }
  | { stage: "pages"; read: number; pending: number; failed: number };

export type ReportProgress = (progress: Progress) => void;

type Event<T> = { progress: Progress } | { result: T } | { error: string };

/** Network chunks can split a code point or contain several events. Only a terminal event completes a run. */
export async function readProgress<T>(stream: ReadableStream<Uint8Array>, report: ReportProgress) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = decoder.decode(value, { stream: true }).split("\n");
      lines[0] = pending + lines[0];
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const event: Event<T> = JSON.parse(line);
        if ("error" in event) throw new Error(event.error);
        if ("result" in event) return event.result;
        report(event.progress);
      }
    }
    throw new Error("The connection closed before the index was ready. Please try again.");
  } finally {
    await reader.cancel().catch(() => {});
  }
}
