const encoder = new TextEncoder();

/** A rough, model-independent estimate for Markdown. Include URLs, formatting and the preamble. */
export function estimateTokens(text: string) {
  return Math.ceil(encoder.encode(text).byteLength / 4);
}

/** Use source offsets so repeated headings are independent and unchanged sections keep their exact text. */
export function indexSections(text: string) {
  const headings: { start: number; title: string }[] = [];
  let fence = "";
  for (const match of text.matchAll(/^ {0,3}(##[ \t]+.*|`{3,}.*|~{3,}.*)$/gm)) {
    const line = match[1];
    if (fence) {
      if (line.startsWith(fence) && /^(`+|~+)\s*$/.test(line)) fence = "";
    } else if (line.startsWith("##")) {
      headings.push({ start: match.index, title: line.slice(2).trim() || "Untitled" });
    } else {
      fence = line.match(/^(`+|~+)/)![0];
    }
  }
  return headings.map(({ start, title }, index) => {
    const body = text.slice(start, headings[index + 1]?.start);
    return { start, title, body, tokens: estimateTokens(body) };
  });
}

export function selectedText(
  text: string,
  sections: ReturnType<typeof indexSections>,
  excluded: ReadonlySet<number>,
) {
  if (!excluded.size) return text;
  const included = sections.filter((section) => !excluded.has(section.start));
  if (!included.length) return "";
  return text.slice(0, sections[0].start) + included.map((section) => section.body).join("");
}
