import { chromium, type Browser } from 'playwright'
import { JSDOM } from 'jsdom'
import { Readability } from '@mozilla/readability'
import TurndownService from 'turndown'

import { config } from './config.js'
import { assertPublicHttpUrl, SsrfError } from './ssrf.js'
import { getCachedPage, putCachedPage } from './db.js'

/** Cleaned, bounded page content returned by `fetch_page_content`. */
export type PageContent = {
  url: string
  markdown: string
}

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  // Default 'inlined' link style avoids `<url>` autolinks in the output.
  linkStyle: 'inlined',
})
// Drop non-content nodes entirely so no scripts/styles leak into markdown.
turndown.remove(['script', 'style', 'noscript', 'iframe'])

let browserPromise: Promise<Browser> | null = null

/** Lazily launch a single shared headless Chromium (reused across requests). */
async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
  }
  return browserPromise
}

/** Close the shared browser on shutdown. */
export async function closeBrowser(): Promise<void> {
  if (browserPromise) {
    const browser = await browserPromise.catch(() => null)
    await browser?.close().catch(() => {})
    browserPromise = null
  }
}

function toMarkdown(html: string, url: string): string {
  const dom = new JSDOM(html, { url })
  const reader = new Readability(dom.window.document)
  const article = reader.parse()
  const contentHtml = article?.content?.trim()
    ? article.content
    : dom.window.document.body?.innerHTML ?? ''
  const markdown = turndown.turndown(contentHtml).trim()
  return markdown.length > config.fetchMaxChars
    ? `${markdown.slice(0, config.fetchMaxChars)}\n\n…[truncated]`
    : markdown
}

/**
 * Fetch one page and return its main content as clean Markdown. SSRF-hardened
 * (http/https only; private/loopback/link-local/metadata refused). Uses the
 * best-effort `fetch_cache` first; on a miss it renders with Playwright,
 * extracts the article with Readability, and converts to Markdown with Turndown.
 * The returned `url` is always the requested URL.
 */
export async function fetchPageContent(rawUrl: string): Promise<PageContent> {
  const url = await assertPublicHttpUrl(rawUrl) // throws SsrfError on unsafe input
  const canonical = url.toString()

  const cached = await getCachedPage(canonical)
  if (cached !== null) {
    return { url: rawUrl, markdown: cached }
  }

  const browser = await getBrowser()
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (compatible; JarvisWebSearch/1.0; +https://modelcontextprotocol.io)',
    javaScriptEnabled: true,
  })
  try {
    const page = await context.newPage()
    const response = await page.goto(canonical, {
      waitUntil: 'domcontentloaded',
      timeout: config.fetchTimeoutMs,
    })

    // Re-validate after any redirects: the final URL must still be public.
    const finalUrl = page.url()
    if (finalUrl !== canonical) {
      await assertPublicHttpUrl(finalUrl)
    }
    if (response && response.status() >= 400) {
      throw new Error(`Upstream returned HTTP ${response.status()}`)
    }

    const html = await page.content()
    const markdown = toMarkdown(html, finalUrl)
    if (markdown.length === 0) {
      throw new Error('No readable content extracted')
    }

    await putCachedPage(canonical, markdown)
    return { url: rawUrl, markdown }
  } finally {
    await context.close().catch(() => {})
  }
}

export { SsrfError }
