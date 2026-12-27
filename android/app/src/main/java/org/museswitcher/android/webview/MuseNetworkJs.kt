package org.museswitcher.android.webview

import kotlinx.serialization.json.JsonPrimitive

/**
 * Injected-JS builders for Muse Network dispatch.
 *
 * Composer injection, submit nudges, page-ready probes, and file upload are
 * reused from [TransferSkillsJs]; this file adds only what Network needs on
 * top: a chat-state probe that also reports signed-out / quota-banner state
 * and counts Network prompt markers, and extraction of the reply that
 * follows the most recent Network prompt in a member's dedicated chat.
 * Every script returns a JSON string; callers decode it with MuseJson.
 */
object MuseNetworkJs {

    private fun jsonArg(value: String): String = JsonPrimitive(value)
        .toString()
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")

    /**
     * Reports member-chat state for dispatch waits:
     * { ok, href, isGenerating, hasPendingApproval, networkMarkers,
     *   hasComposer, composerEmpty, signedOut, quotaBanner }.
     * Markers count message blocks carrying the Network prompt marker
     * outside the composer, so an unsubmitted prompt is never counted.
     * signedOut mirrors the bridge login-wall checks (explicit login route,
     * or a visible login form with no composer). quotaBanner is the text of
     * a small visible alert/status/banner element that looks like a usage
     * limit notice, or "" — chat message text is never scanned for it.
     */
    const val NETWORK_STATE_JS: String = """(() => {
  try {
    const isVis = (el) => {
      if (!el || !el.isConnected || el.hidden) return false;
      if (el.closest && el.closest('[hidden], [aria-hidden="true"]')) return false;
      try {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) <= 0.05) return false;
      } catch (_) { return false; }
      const r = el.getBoundingClientRect();
      return r.width >= 8 && r.height >= 8;
    };
    const stopBtn = document.querySelector('button[aria-label*="Stop" i], [data-testid*="stop" i]');
    const isGenerating = Boolean(stopBtn && isVis(stopBtn));
    const btns = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && isVis(b))
      .slice(-80);
    const labelOf = (b) => String(b.innerText || b.textContent || b.getAttribute('aria-label') || '')
      .replace(/\s+/g, ' ').trim();
    const hasAllow = btns.some((b) => /^(?:always\s*allow(?:\s*this\s*site)?|allow\s*(?:always|all|once|this\s*time)|allow|approve|authorize|grant)$/i.test(labelOf(b)));
    const hasDeny = btns.some((b) => /^(?:deny|decline|reject|don't allow|do not allow|don't approve|do not approve|skip|dismiss|block|cancel|never|not\s*now)$/i.test(labelOf(b)));
    const selectors = [
      '[data-testid*="message" i]',
      '[data-message-author-role]',
      'article',
      'main [class*="message" i]'
    ];
    let blocks = [];
    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel))
        .filter((el) => !(el.closest && el.closest('form, [contenteditable="true"], textarea')))
        .map((el) => (el.innerText || '').trim())
        .filter((txt) => txt.length >= 4);
      if (found.length >= 1) { blocks = found; break; }
    }
    const networkMarkers = blocks.filter((txt) => txt.includes('[Muse Network]')).length;
    const comp = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
      .find((el) => {
        const r = el.getBoundingClientRect();
        return r.width >= 80 && r.height >= 14 && !el.closest('header, nav');
      });
    const compText = comp
      ? String(comp.tagName === 'TEXTAREA' || comp.tagName === 'INPUT' ? (comp.value || '') : (comp.innerText || comp.textContent || '')).trim()
      : '';
    const path = String(location.pathname || '').toLowerCase();
    const host = String(location.hostname || '').toLowerCase();
    const hasLoginForm = Boolean(document.querySelector(
      'input[type="email"], input[name="email"], input[autocomplete="email"], input[autocomplete="username"], input[autocomplete="one-time-code"]'
    ));
    const signedOut = /^\/(?:login|signin|signup|auth)\b/.test(path) ||
      host === 'auth.meta.com' || host.endsWith('.auth.meta.com') ||
      (!comp && hasLoginForm);
    let quotaBanner = '';
    const QUOTA_RE = /(?:usage\s+limit|limit\s+reached|quota|out\s+of\s+(?:messages|usage)|upgrade\s+to\s+continue|reached\s+your\s+(?:daily\s+)?limit)/i;
    const bannerNodes = document.querySelectorAll(
      '[role="alert"], [role="status"], [class*="banner" i], [class*="toast" i], [data-testid*="limit" i], [data-testid*="quota" i]'
    );
    for (const n of bannerNodes) {
      if (!n || !n.isConnected || n.getAttribute('aria-hidden') === 'true') continue;
      if (n.closest && n.closest('form, [contenteditable="true"], textarea')) continue;
      const r = n.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      try {
        const st = getComputedStyle(n);
        if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) <= 0.05) continue;
      } catch (_) {}
      const txt = String(n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length <= 240 && QUOTA_RE.test(txt)) { quotaBanner = txt; break; }
    }
    return JSON.stringify({
      ok: true,
      href: location.href,
      isGenerating: isGenerating,
      hasPendingApproval: Boolean(hasAllow && hasDeny),
      networkMarkers: networkMarkers,
      hasComposer: Boolean(comp),
      composerEmpty: Boolean(comp) && compText.length === 0,
      signedOut: signedOut,
      quotaBanner: quotaBanner
    });
  } catch (err) {
    return JSON.stringify({
      ok: false,
      href: location.href,
      isGenerating: false,
      hasPendingApproval: false,
      networkMarkers: 0,
      hasComposer: false,
      composerEmpty: false,
      signedOut: false,
      quotaBanner: '',
      error: String(err && (err.message || err))
    });
  }
})();"""

    /**
     * Extracts the reply text after the most recent message block carrying
     * [marker] (the Network prompt just dispatched). Returns
     * { ok, foundMarker, reply, truncated, blockCount, href }. When the
     * marker block is the last block, reply is "" (no reply captured yet);
     * callers must treat that as failure, never as an empty success.
     * Text only: file attachments in the reply are not captured.
     */
    fun buildExtractLastReplyJs(marker: String): String =
        EXTRACT_LAST_REPLY_JS.replace("__MARKER__", jsonArg(marker))

    private const val EXTRACT_LAST_REPLY_JS: String = """(() => {
  try {
    const marker = __MARKER__;
    const selectors = [
      '[data-testid*="message" i]',
      '[data-message-author-role]',
      'article',
      'main [class*="message" i]'
    ];
    let blocks = [];
    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel))
        .filter((el) => !(el.closest && el.closest('form, [contenteditable="true"], textarea')))
        .map((el) => (el.innerText || '').trim())
        .filter((txt) => txt.length >= 4);
      if (found.length >= 1) { blocks = found; break; }
    }
    let markerIndex = -1;
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].includes(marker)) { markerIndex = i; break; }
    }
    if (markerIndex < 0) {
      return JSON.stringify({
        ok: false,
        foundMarker: false,
        reply: '',
        truncated: false,
        blockCount: blocks.length,
        href: location.href,
        error: 'Network prompt marker not found in this chat'
      });
    }
    // Everything after our prompt block is the reply. If the prompt and the
    // reply were rendered inside one block, take the text after the prompt's
    // closing instruction line instead of returning nothing.
    let reply = blocks.slice(markerIndex + 1).join('\n\n').trim();
    if (!reply) {
      const own = blocks[markerIndex];
      const tailMarkers = [
        'Do not ask follow-up questions; if something is missing, state your assumption briefly and continue.',
        'Do not ask follow-up questions.',
        'dependsOn may be an empty array.'
      ];
      for (const tail of tailMarkers) {
        const at = own.lastIndexOf(tail);
        if (at >= 0) {
          const after = own.slice(at + tail.length).trim();
          if (after.length >= 4) { reply = after; break; }
        }
      }
    }
    const MAX_CHARS = 120000;
    const truncated = reply.length > MAX_CHARS;
    if (truncated) reply = reply.slice(0, MAX_CHARS);
    return JSON.stringify({
      ok: true,
      foundMarker: true,
      reply: reply,
      truncated: truncated,
      blockCount: blocks.length,
      href: location.href
    });
  } catch (err) {
    return JSON.stringify({
      ok: false,
      foundMarker: false,
      reply: '',
      truncated: false,
      blockCount: 0,
      href: location.href,
      error: String(err && (err.message || err))
    });
  }
})();"""
}
