<p align="center">
  <img src="docs/assets/hero.svg" alt="Feed in Docs: a line sweeps across a documentation page, turning the rendered page into llms.txt plain text" width="100%">
</p>

<p align="center">
  <a href="https://feed-in-docs.vercel.app">Live app</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#api">API</a> ·
  <a href="#run-locally">Run locally</a>
</p>

# Feed in Docs

Paste a documentation URL and get an [`llms.txt`](https://llmstxt.org) index you can hand to a coding agent, as a shareable link or as text. It lists the real pages of a docs site with a one-line description of each, so the agent stops guessing at URLs. Most docs sites don't publish this file, so Feed in Docs crawls the site and writes one. When a site does publish one, you get that file, limited to the section you asked for. There's no account and no page cap. A crawl stops after 4 minutes, and a site too large to finish by then gets the pages read so far, with a count of the ones it found but didn't read.

> [!NOTE]
> **An index, not a copy.** The result holds links and descriptions, and your agent still fetches the pages it needs.
>
> The crawler doesn't run JavaScript. It reads only the `Sitemap:` lines of `robots.txt` and ignores `Disallow`. A site that builds its navigation in the browser and has no sitemap yields few pages. Treat the page count as what the crawler could reach, not the size of the docs.

## Choose a scope

For a URL like `https://example.com/docs/api/`, the scope controls which pages can appear in both published and crawled indexes.

| Scope          | Included paths                                                | API value |
| -------------- | ------------------------------------------------------------- | --------- |
| Auto (default) | The detected docs section, here `/docs/`                      | `"auto"`  |
| This path      | `/docs/api` and its descendants, such as `/docs/api/auth`     | `"path"`  |
| Whole site     | Any path on the same origin, including pages outside the docs | `"site"`  |

Use **This path** to narrow a large index. A trailing slash is optional. A redirect to a page inside the folder keeps the folder selected. If the starting URL redirects outside that path, enter the destination URL or choose **Auto**.

## How it works

The graphic above is the whole idea. On one side of the line is the site as a person reads it, and on the other is the same site as an agent needs it.

1. **Auto scope.** The crawler detects a docs section from the starting URL. If the URL you entered redirects to another site, the crawl moves to where it landed, so `docs.readthedocs.io/en/stable/` covers `docs.readthedocs.com/platform/stable/`, and the rules below use that page's path. If the path has a `docs` or `documentation` segment, the section ends there, so `/en/docs/guides/intro` covers `/en/docs/`, and a version right after it is kept, so `/docs/3.8.1/installation` covers `/docs/3.8.1/`. A path without a trailing slash covers its parent directory, so `/guide/intro` covers `/guide/`. A path with one covers itself, so `/guide/` covers `/guide/`. If that page and the sitemap link to fewer than 5 pages inside it, the section widens once to the parent, so `/en/getting-started/` covers `/en/`. It never widens to the whole site or past a version or channel like `3.2`, `stable` or `latest`.
2. **Older versions.** Many docs sites keep a copy of the docs for every release, like `/docs/3.8.1/` and `/docs/2.x/` beside `/docs/`. The crawler lists the current docs once and skips the copies, without reading them. It does this only when it has seen at least 2 numbered versions and at least 5 pages outside any version, so a site whose docs all live under `/docs/v2/` and `/docs/v3/` keeps them all. Only the folder right after the section counts, so with a scope of `/docs/`, `/docs/api/v1/` is kept. In Auto, a URL inside a version indexes that version. `/docs/3.8.1/installation` covers `/docs/3.8.1/`. A URL inside a channel like `/docs/next/intro` keeps `next` too.
3. **The site's own llms.txt.** Once the page loads, we check for `llms.txt` in the selected folder and at the root. This path can also use the enclosing docs section's file. A file is used only if it answers OK, isn't HTML, starts with a `# ` heading, and fits in 1 MB. An entry is a list line `- [title](url)`, indented or not. Entries are kept only if they're on the same site and inside the section, or are the section itself as Markdown (`/guide.md`), each URL once. If every entry passes and needs no rewriting (absolute, no `#fragment`, no repeats), you get the file exactly as published. Otherwise it's rebuilt: the heading, the summary, each `##` section that still has entries, and those entries with absolute URLs. An unchanged file needs 1 entry. A rebuilt file needs 5 entries, or just 1 for This path. The selected folder's file wins. Only Auto can widen a sparse section using the root file. Otherwise it crawls. Send `"crawl": true` to skip this check, which is what the result's "Generate from the pages instead" button does.
4. **Crawl.** It reads the page you entered and the site's sitemaps, then follows links from each page. The sitemaps are the ones `robots.txt` lists on the same site, in its order, then `/sitemap.xml`, each with any nested sitemaps and each read once. Nested sitemaps load 4 at a time, a level at a time, and at most 50 sitemap files are read; a site with more is marked as truncated. It keeps 8 requests in flight and starts the next as soon as one finishes. The index lists the page you entered first, then the sitemap's pages in sitemap order, then pages found through links in the order each page links to them, so the same site gives the same file however fast each page answers. A site with no sitemap still works through links alone. Each page is read and listed once: `/docs/x`, `/docs/x/` and `/docs/x/index.html` count as one page, and so do a URL and the page it redirects to. A page that redirects out of the section, or into an older version it skips, is left out, and its links aren't followed. A page that can't be read is counted and skipped, but if the URL you entered fails, the whole run fails. After 4 minutes no new request starts, and the requests still running are stopped. The pages it didn't get to are counted as unread, not as failed.
5. **llms.txt.** HTML and Markdown pages both contribute titles, descriptions and links. Each crawled page becomes one line. The title comes from the first `h1`, then `<title>`, without heading permalinks like `¶` or `#`. The `#` heading is the project's name: the site's `application-name`, the part of the page titles that the first two pages share ("Tailwind CSS", not "Installing Tailwind CSS with Vite - Tailwind CSS"), the first page's whole title if it has no separator, its `og:site_name`, or its hostname, and a bare "Docs" becomes "Astro Docs". The description comes from the meta description, then the first paragraph, cut to 180 characters. A meta description copied onto at least 3 pages and a tenth of the index describes the site, not the page, so those pages use their own first paragraph instead, skipping navigation, headers, footers and sidebars, or no description. Each entry links to where the page landed after its redirects. If a page declares a `<link rel="alternate" type="text/markdown">` inside the section, or the section itself as Markdown (`/docs.md`), the entry links to that file instead. No two entries share a link. Canonical tags are ignored, because they're often wrong. The entries are grouped under `##` headings by the site's folders: pages under `/docs/api/` share one heading, the title of `/docs/api` if it was read, or else "Api". The page at the top of the section and folders with a single page come first, under "## Documentation", and each heading keeps the crawl's order. If fewer than 2 folders have 2 or more pages, as on Tailwind's mostly flat `/docs/`, the index stays one list under "## Documentation". A site's own llms.txt keeps its own headings.

## Output

The preview estimates the number of tokens in the text, including links and Markdown. It uses roughly one token per four UTF-8 bytes. Actual counts depend on the model and language.

If the file has multiple `##` sections, choose the ones you need. **Copy text** and **Download** use the preview, including the title and summary. The saved link always serves the full index for your scope. Choose **Select all** to restore the original text and copy the link.

Here’s an example of the downloaded `llms.txt`.

```markdown
# Acme

> Build and deploy Acme apps.

## Documentation

- [Introduction](https://acme.dev/docs): Build and deploy Acme apps.
- [Getting started](https://acme.dev/docs/getting-started.md): Install the CLI and deploy your first app.
- [Configuration](https://acme.dev/docs/configuration): Every option in acme.config.ts.
```

## Links

Each result is saved to a private [Vercel Blob](https://vercel.com/docs/vercel-blob) store and served at `/l/<id>/llms.txt`. Anyone with the link can read the file. The ID comes from the submitted URL and the scope choice. Repeating both updates the same link. Auto keeps the original links created before scope selection. A rerun that newly truncates the index, loses pages due to failures, or drops below half its old size keeps the previous copy at the link. You still get the new text to copy or download.

Next to the text, each save writes a small record of how it was made: the URL you entered, the scope you chose, whether you asked for `"crawl": true`, whether the result was published or crawled, and when. If only the record fails to save, the link still works. The file is served with a `Last-Modified` header, so you can see how old a link's copy is.

Links saved before records existed have none. They keep working, with the same text, and they refresh only when you submit the same URL with Auto.

Saved links refresh themselves in the background when someone reads them after their copy goes stale: after 1 day for a site's own llms.txt, and after 7 days for a crawled index. The read that notices still gets the current copy, and later reads get the new one. A refresh repeats what you asked for, so a `"crawl": true` link stays crawled. The old copy is kept instead when the new one stopped early and the old one didn't, or when it lists fewer than half as many pages. A refresh gets 3 minutes 40 seconds, a little less than a submit's 4 minutes, so a site that needs nearly the full 4 minutes may never refresh in the background.

A link whose refresh fails tries again after 24 hours, and stops after 3 failed attempts. It keeps its last good copy, and `Last-Modified` keeps showing its true age. A link also stops refreshing when its record no longer matches its text, which can happen when a save wrote new text but not the record. Submitting the same URL and scope again replaces the text and the record, and refreshing starts over.

## API

```sh
curl -X POST https://feed-in-docs.vercel.app/api/generate \
  -H "Content-Type: application/json" \
  -d '{"url": "https://tailwindcss.com/docs"}'
```

The optional `scope` field accepts `"auto"` (default), `"path"` or `"site"`. For example, `{"url":"https://example.com/docs/api","scope":"path"}` limits the index to `/docs/api/`. An invalid choice returns HTTP 400. The response's `scope` is the actual folder used.

Add `"crawl": true` to read the pages even when the site publishes its own llms.txt. This keeps your selected scope.

The response looks like this:

```json
{
  "text": "...",
  "count": 180,
  "failed": 2,
  "truncated": false,
  "timedOut": false,
  "unread": 0,
  "unreadIsLowerBound": false,
  "mode": "crawled",
  "publishedUrl": null,
  "filtered": false,
  "scope": "/docs/",
  "linkProtected": false,
  "link": "https://..."
}
```

- `text` is the index, and `count` is the pages listed in it, or the links for a published file.
- `mode` is `"published"` when `text` comes from the site's own llms.txt, and `"crawled"` when the pages were read. A published result has `failed: 0`, `truncated: false`, `timedOut: false` and `unread: 0`.
- `publishedUrl` is the llms.txt it came from, after redirects, or `null` for a crawl.
- `filtered` is `true` when the published file was rebuilt to fit the section, and `false` when it's the file exactly as published. It's always `false` for a crawl.
- `scope` is the folder the result is limited to, such as `/docs/`, or `/` for the whole site.
- `failed` is the pages it couldn't read: broken, blocked, too large, or slower than 8 seconds.
- `truncated` is `true` when the crawl stopped at its 4-minute limit with pages left over, or left sitemaps unread past the 50-file limit. `text` then lists only the pages read before it stopped.
- `timedOut` is `true` when the 4-minute limit is what stopped it, and `false` when only the 50-file limit did, or nothing did.
- `unread` is the pages in the section that it found but didn't read before the limit: the ones still queued, plus the ones whose requests the limit cut short. It never counts a page in `failed`, a page outside the section, an older version it skipped, or the same page twice. It's `0` when `truncated` is `false`.
- `unreadIsLowerBound` is `true` when the limit also stopped it reading the sitemaps, or the site has more than 50 sitemap files, so the site may have more pages than `unread` counts.
- `link` is the shareable URL, or `null` if the save failed, took longer than 20 seconds or the existing link was protected.
- `linkProtected` is true if the previous copy was kept because of lost coverage or a concurrent update.

A result over 4.4 MB, measured as the JSON response, returns HTTP 413. Any other error returns HTTP 400 with `{ "error": "..." }`.

### Live progress and cancellation

The web app shows the current stage, elapsed time and live counts. Pending includes queued and in-flight pages and can grow as new links turn up. The final index can have fewer entries than pages read because redirects and duplicate links are resolved before export. **Cancel** stops a crawl and restores the form or the published result. Once saving starts the button disappears.

API requests default to the single JSON response above. Send `Accept: application/x-ndjson` to receive newline-delimited JSON. The stream sends `{"progress":{"stage":"pages","read":19,"pending":161,"failed":1}}` during a crawl and ends with `{"result":…}` or `{"error":"…"}`. Invalid inputs detected before streaming return an HTTP 400 JSON response. Close the connection to cancel a crawl.

## Limits

The crawler makes 8 requests at a time, gives each one 8 seconds, and follows up to 3 redirects per request. Only the URL you entered may redirect to another site, and every hop is checked. Pages can be up to 1 MB and sitemaps up to 10 MB.

It rejects localhost, private IP addresses, and URLs with an explicit port or credentials. This keeps the server from being pointed at internal hosts, and it means you can't index a docs site running on your own machine.

Each request has a time budget. The crawl gets 4 minutes (`RUN_BUDGET_MS` in `lib/limits.ts`), then saving the link gets 20 seconds (`SAVE_BUDGET_MS`). The route sets `maxDuration` to 300 seconds, so it answers before Vercel's function limit ends the request with a 504. 300 seconds needs Vercel's Fluid compute, which this deployment uses. Without it, lower the three numbers together: `RUN_BUDGET_MS + SAVE_BUDGET_MS` must stay at least 5 seconds under `maxDuration`.

## Run locally

You need Node.js 20.9 or newer and pnpm, which `corepack` provides.

```sh
git clone https://github.com/joaovitorscr/feed-in-docs.git && cd feed-in-docs
corepack enable
pnpm install
pnpm dev
```

Open http://localhost:3000. No environment variables are required to generate text.

- `BLOB_READ_WRITE_TOKEN` turns on shareable links. Without it, the app returns no link.
- `NEXT_PUBLIC_SITE_URL` is your deployment's URL, used in metadata, `robots.txt`, `llms.txt`, and the sitemap. It defaults to `https://feed-in-docs.vercel.app`.
- `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` turns on the cookie banner and PostHog analytics. PostHog only loads after a visitor accepts, and never on localhost. Without the token, there's no banner and nothing is tracked. The feedback form under a result only appears after a visitor accepts, and sends a `llms_txt_feedback` event.

## Development

```sh
pnpm lint
pnpm test
pnpm format:check
pnpm typecheck
pnpm build
pnpm check:react-doctor
```

CI and the pre-push hook run `lint`, `test` (crawler, section selection and lint rules), `format:check`, `typecheck` and `check:react-doctor`.

The crawler and the `llms.txt` writer are in `lib/generate.ts`, its scope rules are in `lib/scope.ts`, and link storage is in `lib/links.ts`. `docs/internals/crawler.md` describes the crawler's rules in full, and `docs/internals/links.md` describes how links are saved. The landing page and its metadata are in `app/page.tsx`, the 404 page is `app/not-found.tsx`, and the interactive tool is `components/generator.tsx`. `app/api/generate/route.ts` is the endpoint, and `app/l/[id]/llms.txt/route.ts` serves saved files.
