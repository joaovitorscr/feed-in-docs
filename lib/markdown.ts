import { marked } from "marked";

export function isMarkdown(mime: string, url: URL) {
  return (
    mime === "text/markdown" ||
    mime === "text/x-markdown" ||
    (mime === "text/plain" && /\.(?:md|markdown)$/i.test(url.pathname))
  );
}

/** The generated HTML is only input to the server's page parser. It never goes to the browser. */
export function pageHtml({ type, text, url }: { type: string; text: string; url: URL }) {
  if (!isMarkdown(type, url)) return text;

  const body = text.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
  return `<main>${marked.parse(body, { async: false })}</main>`;
}
