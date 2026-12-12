"use client";

import { FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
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
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MAX_SITEMAP_FILES, RUN_BUDGET_LABEL } from "@/lib/limits";
import { isScopeMode, scopeRule, type ScopeMode } from "@/lib/scope";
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

// The timer only reaches the first two steps, so both are true whether the site's own llms.txt
// is used or the pages are crawled.
const LOADING_MESSAGES = [
  "Checking for an llms.txt and a sitemap",
  "Reading the documentation",
  "Extracting titles and descriptions",
  "Composing your llms.txt",
];

/** A `crawl: true` request skips the llms.txt check, so its first step names only the sitemap. */
const CRAWL_LOADING_MESSAGES = ["Reading the sitemap", ...LOADING_MESSAGES.slice(1)];

/** The API reports no progress, so the timer stops on the crawl, which takes nearly all the time. */
const CRAWL_STEP = 1;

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
async function requestLlmsTxt(url: string, crawl: boolean, scope: ScopeMode): Promise<Result> {
  let response: Response;
  try {
    response = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, scope, crawl }),
    });
  } catch {
    throw new Error("Could not reach Feed in Docs. Check your connection and try again.");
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
  const [crawlRequested, setCrawlRequested] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback | null>(null);
  const copyTimer = useRef<number>(undefined);

  async function run(url: string, crawl: boolean) {
    setError("");
    setCopyFeedback(null);
    setSourceUrl(url);
    setCrawlRequested(crawl);
    setPhase("loading");
    try {
      setResult(await requestLlmsTxt(url, crawl, scope));
      setPhase("result");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not generate llms.txt.");
      setPhase("idle");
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
    setCopyFeedback(null);
    setPhase("idle");
  }

  async function copy(target: CopyTarget) {
    const value = target === "link" ? result?.link : result?.text;
    if (!value) return;
    const ok = await writeToClipboard(value);
    window.clearTimeout(copyTimer.current);
    setCopyFeedback({ target, ok });
    copyTimer.current = window.setTimeout(() => setCopyFeedback(null), 2000);
  }

  function download() {
    if (!result) return;
    const blob = new Blob([result.text], { type: "text/plain;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = "llms.txt";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  return (
    <Card variant="panel" className="mx-auto w-full max-w-page">
      {phase === "result" && result ? (
        <ResultStage
          result={result}
          sourceUrl={sourceUrl}
          copyFeedback={copyFeedback}
          onCopy={copy}
          onDownload={download}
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
        <LoadingStage url={sourceUrl} scope={scope} crawl={crawlRequested} />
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

/** `crawl` is true for a request sent with `crawl: true`, which never checks for an llms.txt. */
function LoadingStage({ url, scope, crawl }: { url: string; scope: ScopeMode; crawl: boolean }) {
  const messages = crawl ? CRAWL_LOADING_MESSAGES : LOADING_MESSAGES;
  const elapsedRef = useRef<HTMLSpanElement>(null);
  const [step, setStep] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setStep((index) => Math.min(index + 1, CRAWL_STEP)), 2600);
    return () => window.clearInterval(id);
  }, []);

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

      <ItemGroup className="gap-2">
        {messages.map((message, index) => {
          const active = index === step;
          return (
            <Item
              key={message}
              role="listitem"
              aria-current={active ? "step" : undefined}
              className={cn(active ? "bg-background" : "opacity-30")}
            >
              <ItemContent>
                <span className={cn("type-caption", active && "text-rank dark:text-brand")}>
                  Step {index + 1}
                </span>
                <ItemTitle className="text-xl font-bold wrap-anywhere">{message}</ItemTitle>
              </ItemContent>
              {active && (
                <ItemActions>
                  <Spinner aria-hidden className="size-5" />
                </ItemActions>
              )}
            </Item>
          );
        })}
      </ItemGroup>

      <p className="text-center text-muted-foreground">
        <span ref={elapsedRef} className="tabular-nums">
          0s
        </span>{" "}
        so far. Large sites stop after {RUN_BUDGET_LABEL}.
      </p>

      <p aria-live="polite" className="sr-only">
        {messages[step]}
      </p>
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
  onCopy,
}: {
  target: CopyTarget;
  label: string;
  icon: LucideIcon;
  variant: "default" | "outline";
  feedback: CopyFeedback | null;
  onCopy: (target: CopyTarget) => void;
}) {
  const active = feedback?.target === target ? feedback : null;
  const StateIcon = active ? (active.ok ? Check : TriangleAlert) : Icon;
  return (
    <Button
      type="button"
      variant={variant}
      className={cn(ACTION_CLASS, "lg:min-w-42")}
      onClick={() => onCopy(target)}
    >
      <StateIcon data-icon="inline-start" />
      {active ? (active.ok ? "Copied" : "Copy failed") : label}
    </Button>
  );
}

function ResultStage({
  result,
  sourceUrl,
  copyFeedback,
  onCopy,
  onDownload,
  onReset,
  onCrawl,
}: {
  result: Result;
  sourceUrl: string;
  copyFeedback: CopyFeedback | null;
  onCopy: (target: CopyTarget) => void;
  onDownload: () => void;
  onReset: () => void;
  /** Resends the URL with `crawl: true`. Offered only on a published result. */
  onCrawl: () => void;
}) {
  const publishedUrl = result.mode === "published" ? result.publishedUrl : null;
  return (
    <CardContent
      role="status"
      aria-label="Generated llms.txt"
      className="flex w-full flex-col gap-6 motion-safe:rise"
    >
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

      {result.truncated && <TruncatedNotice result={result} />}

      <CodeBlock className="max-h-96 min-h-72 rounded-2xl bg-background text-xs dark:bg-background">
        {/* aria-live opts out of the stage's status role, which would read the whole file aloud. */}
        <CodeBlockContent
          wrap
          role="region"
          aria-label="llms.txt content"
          aria-live="off"
          className="px-5 py-3 leading-6 data-wrap:wrap-anywhere"
        >
          {result.text}
        </CodeBlockContent>
      </CodeBlock>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-center">
        {result.link ? (
          <Input
            readOnly
            value={result.link}
            aria-label="Link to this llms.txt"
            onFocus={(event) => event.currentTarget.select()}
            className="col-span-full font-mono text-xs lg:flex-1"
          />
        ) : (
          <p className="col-span-full text-muted-foreground lg:flex-1">
            {result.linkProtected
              ? "We kept the previous index at its link. "
              : "We couldn’t save a link this time. "}
            You can still copy or download this text.
          </p>
        )}
        {result.link && (
          <CopyButton
            target="link"
            label="Copy link"
            icon={Link2}
            variant="default"
            feedback={copyFeedback}
            onCopy={onCopy}
          />
        )}
        <CopyButton
          target="text"
          label="Copy text"
          icon={Clipboard}
          variant={result.link ? "outline" : "default"}
          feedback={copyFeedback}
          onCopy={onCopy}
        />
        <Button type="button" variant="outline" className={ACTION_CLASS} onClick={onDownload}>
          <Download data-icon="inline-start" />
          Download
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={onReset}
          className={cn(ACTION_CLASS, !result.link && "col-span-full")}
        >
          <RotateCcw data-icon="inline-start" />
          Start over
        </Button>
      </div>

      <FeedbackForm sourceUrl={sourceUrl} pageCount={result.count} failedCount={result.failed} />
    </CardContent>
  );
}
