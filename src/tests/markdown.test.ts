import test from "node:test";
import assert from "node:assert/strict";
import { renderReleaseNotesMarkdown } from "../shared/markdown";

test("renderReleaseNotesMarkdown formats headings, bullets, bold, inline code, and links", () => {
  const md = [
    "## Release Notes",
    "",
    "### Core Features",
    "- **Topbar Updates Hub**: supports `v1.9.8` upgrades, see [Release](https://github.com/shantoaitoolsforsmartwork/muse-manager/releases)",
    "  - Sub-item *italic*",
    "",
    "> Tip: supports both platforms",
  ].join("\n");

  const html = renderReleaseNotesMarkdown(md);
  assert.match(html, /<h3 class="rn-h2">Release Notes<\/h3>/);
  assert.match(html, /<h4 class="rn-h3">Core Features<\/h4>/);
  assert.match(html, /<strong>Topbar Updates Hub<\/strong>/);
  assert.match(html, /<code class="rn-code">v1\.9\.8<\/code>/);
  assert.match(html, /<a class="rn-link" href="#" data-open-url="https:\/\/github\.com\/shantoaitoolsforsmartwork\/muse-manager\/releases"/);
  assert.match(html, /<li class="rn-sub-item">Sub-item <em>italic<\/em><\/li>/);
  assert.match(html, /<blockquote class="rn-quote">Tip: supports both platforms<\/blockquote>/);
});

test("renderReleaseNotesMarkdown escapes raw HTML and blocks javascript: links", () => {
  const md = `<img src=x onerror=alert(1)> [bad](javascript:alert(1)) \`**not bold**\``;
  const html = renderReleaseNotesMarkdown(md);
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!html.includes("href=\"javascript:"));
  assert.ok(html.includes('<code class="rn-code">**not bold**</code>'));

  // URLs containing __ or * must not be mangled by bold/italic expansion
  const urlMd = `[init](https://example.com/__init__/a*b)`;
  const urlHtml = renderReleaseNotesMarkdown(urlMd);
  assert.ok(urlHtml.includes('data-open-url="https://example.com/__init__/a*b"'));
  assert.ok(!urlHtml.includes("<strong>init</strong>"));
  assert.ok(!urlHtml.includes("<em>"));
});

test("renderReleaseNotesMarkdown renders semantic pills for tagged changelog items", () => {
  const md = [
    "- [New] Minimal mode hides extra topbar modules in one click",
    "- Improved: direct shortcuts for the first 20 accounts",
    "- **Fixed** Windows `.js` downloads stuck on downloading",
    "- [Fixed] Android microphone permission in voice calls",
    "- [Feature] Transfer a chat between accounts",
    "- Enhancement: faster account switching",
    "- [Bugfix] Quota label flicker on refresh",
    "- Plain items keep their bullet",
  ].join("\n");

  const html = renderReleaseNotesMarkdown(md);
  assert.match(html, /<li class="rn-tagged-item"><span class="rn-tag rn-tag-new">New<\/span><span class="rn-item-text">Minimal mode hides extra topbar modules in one click<\/span><\/li>/);
  assert.match(html, /<li class="rn-tagged-item"><span class="rn-tag rn-tag-improve">Improved<\/span><span class="rn-item-text">direct shortcuts for the first 20 accounts<\/span><\/li>/);
  assert.match(html, /<li class="rn-tagged-item"><span class="rn-tag rn-tag-fix">Fixed<\/span><span class="rn-item-text">Windows <code class="rn-code">\.js<\/code> downloads stuck on downloading<\/span><\/li>/);
  assert.match(html, /<li class="rn-tagged-item"><span class="rn-tag rn-tag-fix">Fixed<\/span><span class="rn-item-text">Android microphone permission in voice calls<\/span><\/li>/);
  assert.match(html, /<span class="rn-tag rn-tag-new">Feature<\/span>/);
  assert.match(html, /<span class="rn-tag rn-tag-improve">Enhancement<\/span>/);
  assert.match(html, /<span class="rn-tag rn-tag-fix">Bugfix<\/span>/);
  assert.match(html, /<li>Plain items keep their bullet<\/li>/);
});
