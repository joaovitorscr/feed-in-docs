"use client";

import { FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  CircleQuestionMark,
  Clipboard,
  Download,
  Link2,
  RotateCcw,
  ScanText,
  FileStack,
  TimerOff,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { FeedbackForm } from "@/components/feedback-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldTitle,
  FieldLegend,
  FieldSet,
  FieldContent,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MAX_SITEMAP_FILES, RUN_BUDGET_LABEL } from "@/lib/limits";
import { PROGRESS_TYPE, readProgress, type Progress, type ReportProgress } from "@/lib/progress";
import { isScopeMode, scopeRule, type ScopeMode } from "@/lib/scope";
import { estimateTokens, indexSections, selectedText } from "@/lib/selection";
import { cn } from "@/lib/utils";

/**
 * POST /api/generate's response. `unread` counts pages found but not read before the time limit.
 * In `published` mode, `text` is the site's own llms.txt at `publishedUrl`, limited to `scope`
 * when `filtered`, and `count` is its links.
 */
type Result = {
  text: string;
  count: number;
  failed: number;
  truncated: boolean;
  timedOut: boolean;
  unread: number;
  unreadIsLowerBound: boolean;
  mode: "published" | "crawled";
  publishedUrl: string | null;
  filtered: boolean;
  scope: string;
  link: string | null;
  linkProtected?: boolean;
};
type Phase = "idle" | "loading" | "result";
type CopyTarget = "link" | "text";
type CopyFeedback = { target: CopyTarget; ok: boolean };

const EXAMPLES = [
  { label: "Next.js", url: "https://nextjs.org/docs" },
  { label: "Tailwind CSS", url: "https://tailwindcss.com/docs" },
  { label: "AI SDK", url: "https://ai-sdk.dev/docs" },
];

const SCOPE_LABELS = {
  auto: "Auto",
  path: "This path",
  site: "Whole site",
} satisfies Record<ScopeMode, string>;

/** Auto starts at the suggested folder. Redirects and sparse sections can change it. */
function scopeHint(input: string, mode: ScopeMode) {
  if (mode === "site") return "Include pages anywhere on the same site, even outside the docs.";
  const fallback =
    mode === "path"
      ? "Include only the page you enter and the pages below it."
      : "Detect the docs section from your URL.";
  if (!URL.canParse(input)) return fallback;
  const url = new URL(input);
  if (url.protocol !== "http:" && url.protocol !== "https:") return fallback;
  const { path } = scopeRule(url, mode);
  if (mode === "auto") return `We’ll start with ${path} and adjust the scope if needed.`;
  return path === "/"
    ? "This is the site root, so all paths are included."
    : `Only ${path} and the pages below it.`;
}

const STAGE_LABELS = {
  starting: "Opening the documentation",
  checking: "Checking for a published llms.txt",
  sitemaps: "Reading sitemaps",
  pages: "Reading documentation pages",
  composing: "Building the index",
  saving: "Saving your link",
} satisfies Record<Progress["stage"], string>;

/** Kept visible by MiddleTruncate: the end of a URL is what tells two docs sections apart. */
const URL_TAIL_LENGTH = 16;

/** Lets labels wrap inside the button when a large text setting outgrows the column. */
const ACTION_CLASS = "h-auto min-h-12 whitespace-normal";

const numberFormat = new Intl.NumberFormat();

function formatElapsed(totalSeconds: number) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

/**
 * Vercel's own failures are plain text, so these statuses have no JSON error to show. The route
 * stops its crawl before `maxDuration`, so a 504 means a deploy without it or with a lower cap.
 */
function statusMessage(status: number) {
  if (status === 413)
    return "This index is too large. Choose This path and enter a smaller section’s URL.";
  if (status === 504)
    return "The crawl took too long. Choose This path and enter a smaller section’s URL.";
  return "Could not generate llms.txt. Try again in a moment.";
}

/** Pass `crawl` to skip the site's own llms.txt and read the pages instead. */
async function requestLlmsTxt(
  url: string,
  crawl: boolean,
  scope: ScopeMode,
  signal: AbortSignal,
  onProgress: ReportProgress,
): Promise<Result> {
  let response: Response;
  try {
    response = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: PROGRESS_TYPE },
      signal,
      body: JSON.stringify({ url, scope, crawl }),
    });
  } catch {
    throw new Error("Could not reach Feed in Docs. Check your connection and try again.");
  }
  if (
    response.ok &&
    response.body &&
    response.headers.get("content-type")?.includes(PROGRESS_TYPE)
  ) {
    return readProgress<Result>(response.body, onProgress);
  }
  const body = await response.text();
  let data: (Result & { error?: string }) | null = null;
  try {
    data = JSON.parse(body);
  } catch {
    /* Reported below from the status code. */
  }
  if (!response.ok || !data) throw new Error(data?.error || statusMessage(response.status));
  return data;
}

async function writeToClipboard(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const helper = document.createElement("textarea");
    helper.value = value;
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.appendChild(helper);
    helper.select();
    const copied = document.execCommand("copy");
    helper.remove();
    return copied;
  }
}

/** The interactive tool. It sits in its own client module so the page can stay a server component. */
export function Generator() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [scope, setScope] = useState<ScopeMode>("auto");
  const [progress, setProgress] = useState<Progress>({ stage: "starting" });
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setPhase(result ? "result" : "idle");
  }

  async function run(url: string, crawl: boolean) {
    const controller = new AbortController();
    active.current = controller;
    setError("");
    setSourceUrl(url);
    setProgress({ stage: "starting" });
    setPhase("loading");
    try {
      const next = await requestLlmsTxt(url, crawl, scope, controller.signal, (update) => {
        if (!controller.signal.aborted) setProgress(update);
      });
      if (controller.signal.aborted) return;
      setResult(next);
      setPhase("result");
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "Could not generate llms.txt.");
      setResult(null);
      setPhase("idle");
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phase !== "idle") return;
    // Read from the form, not state: browsers restore this field on refresh before React hydrates.
    void run(String(new FormData(event.currentTarget).get("url") ?? ""), false);
  }

  function reset() {
    setResult(null);
    setError("");
    setPhase("idle");
  }

  return (
    <Card variant="panel" className="mx-auto w-full max-w-page">
      {phase === "result" && result ? (
        <ResultStage
          result={result}
          sourceUrl={sourceUrl}
          onReset={reset}
          onCrawl={() => run(sourceUrl, true)}
        />
      ) : phase === "idle" ? (
        <IdleStage
          defaultUrl={sourceUrl}
          scope={scope}
          onScopeChange={setScope}
          error={error}
          onSubmit={generate}
        />
      ) : (
        <LoadingStage url={sourceUrl} scope={scope} progress={progress} onCancel={cancel} />
      )}
    </Card>
  );
}

function IdleStage({
  defaultUrl,
  scope,
  onScopeChange,
  error,
  onSubmit,
}: {
  defaultUrl: string;
  scope: ScopeMode;
  onScopeChange: (scope: ScopeMode) => void;
  error: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState(defaultUrl);

  function pickExample(example: string) {
    if (!inputRef.current) return;
    inputRef.current.value = example;
    setPreviewUrl(example);
    inputRef.current.focus();
  }

  return (
    <CardContent className="mx-auto flex w-full max-w-3xl flex-col items-center gap-8 text-center motion-safe:rise">
      <div className="flex w-full flex-col items-center gap-4">
        <h1 className="type-display text-balance wrap-anywhere">
          Docs in. <br />
          llms.txt out.
        </h1>
        <p className="max-w-xl type-body-lg text-muted-foreground">
          Paste a documentation URL to get an index for your agent. We&apos;ll use the site&apos;s
          own llms.txt or build one from the pages we find.
        </p>
      </div>

      <form onSubmit={onSubmit} className="w-full">
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="docs-url" className="sr-only">
              Documentation URL
            </FieldLabel>
            <InputGroup className="h-16">
              <InputGroupInput
                ref={inputRef}
                id="docs-url"
                name="url"
                type="url"
                required
                placeholder="https://example.com/docs"
                defaultValue={defaultUrl}
                onChange={(event) => setPreviewUrl(event.currentTarget.value)}
                onFocus={(event) => setPreviewUrl(event.currentTarget.value)}
                autoComplete="url"
                className="max-sm:pl-3"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  type="submit"
                  variant="default"
                  size="sm"
                  className="max-sm:size-12 max-sm:px-0!"
                >
                  <span className="sr-only sm:not-sr-only">Generate llms.txt</span>
                  <ArrowRight data-icon="inline-end" />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </Field>
          <Field className="gap-2">
            <div className="flex flex-wrap items-center justify-center gap-3">
              <FieldTitle id="scope-label">Scope</FieldTitle>
              <ToggleGroup
                aria-labelledby="scope-label"
                aria-describedby="scope-hint"
                variant="outline"
                size="sm"
                spacing={0}
                className="max-w-full items-stretch"
                value={[scope]}
                onValueChange={([value]) => {
                  if (isScopeMode(value)) onScopeChange(value);
                }}
              >
                {Object.entries(SCOPE_LABELS).map(([value, label]) => (
                  <ToggleGroupItem
                    key={value}
                    value={value}
                    className="h-auto min-h-10 shrink wrap-anywhere whitespace-normal"
                  >
                    {label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
            <FieldDescription id="scope-hint" className="text-center wrap-anywhere">
              {scopeHint(previewUrl, scope)}
            </FieldDescription>
          </Field>
          <div className="flex flex-wrap items-center justify-center gap-2 text-muted-foreground">
            <span>No page cap, no account needed. Crawls stop after {RUN_BUDGET_LABEL}. Try:</span>
            {EXAMPLES.map((example) => (
              <Button
                key={example.url}
                type="button"
                variant="secondary"
                size="xs"
                onClick={() => pickExample(example.url)}
              >
                {example.label}
              </Button>
            ))}
          </div>
        </FieldGroup>
      </form>

      {error && (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </CardContent>
  );
}

function LoadingStage({
  url,
  scope,
  progress,
  onCancel,
}: {
  url: string;
  scope: ScopeMode;
  progress: Progress;
  onCancel: () => void;
}) {
  const elapsedRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const startedAt = Date.now();
    const id = window.setInterval(() => {
      if (elapsedRef.current) {
        elapsedRef.current.textContent = formatElapsed(Math.round((Date.now() - startedAt) / 1000));
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <CardContent className="mx-auto flex w-full max-w-2xl flex-col gap-6 motion-safe:rise">
      <div className="flex min-w-0 flex-col gap-2 text-center">
        <h2 className="type-headline-lg wrap-anywhere">Indexing your docs</h2>
        <MiddleTruncate text={url} className="text-muted-foreground" />
        <p>Scope · {SCOPE_LABELS[scope]}</p>
      </div>

      <div className="flex flex-col items-center gap-4">
        <p role="status" className="text-center type-headline-md">
          {STAGE_LABELS[progress.stage]}
        </p>
        {progress.stage === "pages" && (
          <>
            <dl className="grid w-full grid-cols-3 gap-2 text-center">
              {[
                { label: "Pages read", value: progress.read },
                { label: "Pending", value: progress.pending },
                { label: "Unreadable", value: progress.failed },
              ].map(({ label, value }) => (
                <div
                  key={label}
                  className="flex min-w-0 flex-col-reverse justify-end gap-1 rounded-2xl bg-background px-2 py-4 wrap-anywhere"
                >
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="type-headline-md tabular-nums">{numberFormat.format(value)}</dd>
                </div>
              ))}
            </dl>
            <p className="text-center text-muted-foreground">
              The queue can grow as we discover more links.
            </p>
          </>
        )}
      </div>

      <p className="text-center text-muted-foreground">
        <span ref={elapsedRef} className="tabular-nums">
          0s
        </span>{" "}
        so far. Large sites stop after {RUN_BUDGET_LABEL}.
      </p>

      {progress.stage !== "saving" && (
        <Button type="button" variant="outline" className="self-center" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </CardContent>
  );
}

/** Pass `href` to make the URL a link. It opens a new tab because the result only lives in state. */
function MiddleTruncate({
  text,
  prefix,
  href,
  className,
}: {
  text: string;
  prefix?: string;
  href?: string;
  className?: string;
}) {
  const characters = Array.from(text);
  const start = characters.slice(0, -URL_TAIL_LENGTH).join("");
  const end = characters.slice(-URL_TAIL_LENGTH).join("");
  const label = (
    <>
      <span className="truncate">{start}</span>
      <span className="shrink-0">{end}</span>
    </>
  );
  return (
    <p title={text} className={cn("flex w-full min-w-0 justify-center gap-1", className)}>
      {prefix && <span className="shrink-0">{prefix}</span>}
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="flex min-w-0 underline underline-offset-3 hover:text-foreground"
        >
          {label}
        </a>
      ) : (
        <span className="flex min-w-0">{label}</span>
      )}
    </p>
  );
}

function pages(count: number) {
  return `${numberFormat.format(count)} ${count === 1 ? "page" : "pages"}`;
}

function links(count: number) {
  return `${numberFormat.format(count)} ${count === 1 ? "link" : "links"}`;
}

/** What a crawl that hit the time limit left out, and how to get the rest. */
function TruncatedNotice({ result }: { result: Result }) {
  const unread = `${result.unreadIsLowerBound ? "at least " : ""}${numberFormat.format(result.unread)}`;
  return (
    <Alert>
      {result.timedOut ? <TimerOff /> : <FileStack />}
      <AlertTitle>
        {result.timedOut
          ? `Stopped after ${RUN_BUDGET_LABEL}.`
          : `Stopped after ${MAX_SITEMAP_FILES} sitemap files.`}
      </AlertTitle>
      <AlertDescription>
        {pages(result.count)} listed
        {result.unread > 0
          ? `, ${unread} more found but not read.`
          : ", and the sitemaps weren't fully read."}{" "}
        {result.timedOut &&
          "For a smaller index, choose This path and enter a specific section’s URL."}
      </AlertDescription>
    </Alert>
  );
}

/** A result count whose tooltip says what it measures. */
function CountBadge({
  variant,
  hint,
  children,
}: {
  variant: "brand" | "secondary";
  hint: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        aria-description={hint}
        className={cn(badgeVariants({ variant }), "cursor-help")}
      >
        <CircleQuestionMark data-icon="inline-start" />
        {children}
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

function CopyButton({
  target,
  label,
  icon: Icon,
  variant,
  feedback,
  disabled,
  onCopy,
}: {
  target: CopyTarget;
  label: string;
  icon: LucideIcon;
  variant: "default" | "outline";
  feedback: CopyFeedback | null;
  disabled?: boolean;
  onCopy: (target: CopyTarget) => void;
}) {
  const active = feedback?.target === target ? feedback : null;
  const StateIcon = active ? (active.ok ? Check : TriangleAlert) : Icon;
  return (
    <Button
      type="button"
      variant={variant}
      className={cn(ACTION_CLASS, "lg:min-w-42")}
      disabled={disabled}
      onClick={() => onCopy(target)}
    >
      <StateIcon data-icon="inline-start" />
      {active ? (active.ok ? "Copied" : "Copy failed") : label}
    </Button>
  );
}

function tokenLabel(count: number) {
  return `≈${numberFormat.format(count)} ${count === 1 ? "token" : "tokens"}`;
}

function SectionPicker({
  sections,
  excluded,
  onChange,
}: {
  sections: ReturnType<typeof indexSections>;
  excluded: ReadonlySet<number>;
  onChange: (next: Set<number>) => void;
}) {
  function toggle(start: number, checked: boolean) {
    const next = new Set(excluded);
    if (checked) next.delete(start);
    else next.add(start);
    onChange(next);
  }

  return (
    <FieldSet aria-live="off" className="min-w-0 gap-2">
      <FieldLegend className="sr-only">Sections to export</FieldLegend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldTitle>
          Sections · {sections.length - excluded.size} of {sections.length} selected
        </FieldTitle>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() =>
            onChange(excluded.size ? new Set() : new Set(sections.map((s) => s.start)))
          }
        >
          {excluded.size ? "Select all" : "Clear all"}
        </Button>
      </div>
      <FieldGroup className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto p-1 sm:grid-cols-2 lg:grid-cols-4">
        {sections.map(({ title, start, tokens }) => (
          <FieldLabel key={start} className="min-w-0">
            <Field orientation="horizontal">
              <Checkbox
                checked={!excluded.has(start)}
                onCheckedChange={(checked) => toggle(start, checked)}
              />
              <FieldContent className="min-w-0">
                <FieldTitle className="max-w-full wrap-anywhere">{title}</FieldTitle>
                <FieldDescription>{tokenLabel(tokens)}</FieldDescription>
              </FieldContent>
            </Field>
          </FieldLabel>
        ))}
      </FieldGroup>
    </FieldSet>
  );
}

function ResultSummary({
  result,
  sourceUrl,
  tokens,
  onCrawl,
}: {
  result: Result;
  sourceUrl: string;
  tokens: number;
  onCrawl: () => void;
}) {
  const publishedUrl = result.mode === "published" ? result.publishedUrl : null;
  return (
    <div className="flex min-w-0 flex-col items-center gap-3 text-center">
      <h2 className="type-headline-lg wrap-anywhere">Your llms.txt is ready</h2>
      <div className="flex flex-wrap justify-center gap-2">
        {publishedUrl ? (
          <CountBadge variant="brand" hint="Links listed in the site's own llms.txt.">
            {links(result.count)}
          </CountBadge>
        ) : (
          <CountBadge variant="brand" hint="Pages we read and listed in this llms.txt.">
            {pages(result.count)} indexed
          </CountBadge>
        )}
        <CountBadge
          variant="secondary"
          hint="Estimated size of the preview, including links. We approximate one token per four UTF-8 bytes. Counts vary by model and language."
        >
          {tokenLabel(tokens)}
        </CountBadge>
        {result.failed > 0 && (
          <CountBadge
            variant="secondary"
            hint="Pages we found but couldn't read, so they're not in this llms.txt. They may be broken, blocked, too large, or too slow to load."
          >
            {numberFormat.format(result.failed)} unreadable
          </CountBadge>
        )}
      </div>
      <p className="max-w-full wrap-anywhere text-muted-foreground">
        Scope · {result.scope === "/" ? "Whole site" : <code>{result.scope}</code>}
      </p>
      {publishedUrl ? (
        <>
          <MiddleTruncate
            text={publishedUrl}
            prefix={result.filtered ? "Filtered from" : "From"}
            href={publishedUrl}
            className="text-muted-foreground"
          />
          <Button type="button" variant="secondary" size="sm" onClick={onCrawl}>
            <ScanText data-icon="inline-start" />
            Generate from the pages instead
          </Button>
        </>
      ) : (
        <MiddleTruncate
          text={sourceUrl}
          prefix="Indexed from"
          href={sourceUrl}
          className="text-muted-foreground"
        />
      )}
    </div>
  );
}

function ResultStage({
  result,
  sourceUrl,
  onReset,
  onCrawl,
}: {
  result: Result;
  sourceUrl: string;
  onReset: () => void;
  /** Resends the URL with `crawl: true`. Offered only on a published result. */
  onCrawl: () => void;
}) {
  const sections = useMemo(() => indexSections(result.text), [result.text]);
  const [excluded, setExcluded] = useState(() => new Set<number>());
  const text = useMemo(
    () => selectedText(result.text, sections, excluded),
    [result.text, sections, excluded],
  );
  const tokens = useMemo(() => estimateTokens(text), [text]);
  const link = excluded.size ? null : result.link;
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback | null>(null);
  const copyTimer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  async function copy(target: CopyTarget) {
    const value = target === "link" ? link : text;
    if (!value) return;
    const ok = await writeToClipboard(value);
    window.clearTimeout(copyTimer.current);
    setCopyFeedback({ target, ok });
    copyTimer.current = window.setTimeout(() => setCopyFeedback(null), 2000);
  }

  function download() {
    if (!text) return;
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = "llms.txt";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  return (
    <CardContent
      role="status"
      aria-label="Generated llms.txt"
      className="flex w-full flex-col gap-6 motion-safe:rise"
    >
      <ResultSummary result={result} sourceUrl={sourceUrl} tokens={tokens} onCrawl={onCrawl} />

      {result.truncated && <TruncatedNotice result={result} />}

      {sections.length > 1 && (
        <SectionPicker
          sections={sections}
          excluded={excluded}
          onChange={(next) => {
            setExcluded(next);
            setCopyFeedback(null);
          }}
        />
      )}

      {text ? (
        <CodeBlock className="max-h-96 min-h-72 rounded-2xl bg-background text-xs dark:bg-background">
          {/* aria-live opts out of the stage's status role, which would read the whole file aloud. */}
          <CodeBlockContent
            wrap
            role="region"
            aria-label="llms.txt content"
            aria-live="off"
            className="px-5 py-3 leading-6 data-wrap:wrap-anywhere"
          >
            {text}
          </CodeBlockContent>
        </CodeBlock>
      ) : (
        <p className="text-center text-muted-foreground">
          Select at least one section to preview and export your index.
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-center">
        {link ? (
          <Input
            readOnly
            value={link}
            aria-label="Link to this llms.txt"
            onFocus={(event) => event.currentTarget.select()}
            className="col-span-full font-mono text-xs lg:flex-1"
          />
        ) : excluded.size && result.link ? (
          <p className="col-span-full text-muted-foreground lg:flex-1">
            The saved link includes every section. Select all to copy it.
          </p>
        ) : (
          <p className="col-span-full text-muted-foreground lg:flex-1">
            {result.linkProtected
              ? "We kept the previous index at its link. "
              : "We couldn’t save a link this time. "}
            {text && "You can still copy or download this text."}
          </p>
        )}
        {link && (
          <CopyButton
            target="link"
            label="Copy link"
            icon={Link2}
            variant="default"
            feedback={copyFeedback}
            onCopy={copy}
          />
        )}
        <CopyButton
          target="text"
          label="Copy text"
          icon={Clipboard}
          variant={link ? "outline" : "default"}
          disabled={!text}
          feedback={copyFeedback}
          onCopy={copy}
        />
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          disabled={!text}
          onClick={download}
        >
          <Download data-icon="inline-start" />
          Download
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={onReset}
          className={cn(ACTION_CLASS, !link && "col-span-full")}
        >
          <RotateCcw data-icon="inline-start" />
          Start over
        </Button>
      </div>

      <FeedbackForm sourceUrl={sourceUrl} pageCount={result.count} failedCount={result.failed} />
    </CardContent>
  );
}
