package org.museswitcher.android.webview

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.museswitcher.android.data.MuseJson

/**
 * Injected-JS builders for Chat Transfer and Skill Attach.
 *
 * The composer-inject, submit, upload-local-file, and transfer-attachment
 * scripts mirror the desktop implementations in
 * windows/src-tauri/src/muse_scripts.rs (build_inject_composer_js,
 * build_submit_composer_js, build_upload_local_file_js,
 * build_transfer_attachment_js), adapted only where Android differs:
 * payloads are encoded with kotlinx.serialization instead of serde_json,
 * and two end-anchored extension regexes became an endsWith helper so the
 * templates can live in Kotlin raw strings. Every script returns a JSON
 * string; callers decode it with MuseJson.
 */
object TransferSkillsJs {

    private fun jsonArg(value: String): String = JsonPrimitive(value)
        .toString()
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")

    /** Inserts [text] into the composer; optionally auto-submits. */
    fun buildInjectComposerJs(text: String, autoSubmit: Boolean): String =
        INJECT_COMPOSER_JS
            .replace("__AUTO_SUBMIT__", if (autoSubmit) "true" else "false")
            .replace("__EXPECTED_URL__", "\"\"")
            .replace("__TEXT__", jsonArg(text))

    /** Clicks the composer's send button (submit nudge). */
    fun buildSubmitComposerJs(): String =
        SUBMIT_COMPOSER_JS.replace("__EXPECTED_URL__", "\"\"")

    /**
     * Attaches one local file (base64) to the composer via the page's file
     * input (drop-event fallback), fills [prompt], and optionally
     * auto-submits after a short delay. Mirrors desktop
     * buildUploadLocalFileJs, including attachment-rejection detection.
     */
    fun buildUploadLocalFileJs(
        fileName: String,
        mimeType: String,
        base64Data: String,
        prompt: String,
        autoSubmit: Boolean,
    ): String {
        val payload = MuseJson.encodeToString(
            kotlinx.serialization.json.JsonObject.serializer(),
            buildJsonObject {
                put("fileName", fileName)
                put("mimeType", mimeType)
                put("base64Data", base64Data)
                put("prompt", prompt)
                put("autoSubmit", autoSubmit)
            },
        )
        return UPLOAD_LOCAL_FILE_JS.replace("__PAYLOAD__", payload)
    }

    /**
     * Scans the current chat for a downloadable Transfer export attachment.
     * With [click] false this only reports candidates (the pre-export
     * baseline). With [click] true it clicks the newest candidate that was
     * not in [baselineKeys], preferring a muse-chat-transfer-*.zip/.md file.
     * Returns JSON: { ok, candidates: [{key,name,preferred,isNew,href}],
     * clicked, clickedName, clickedKey }.
     */
    fun buildTransferAttachmentJs(baselineKeys: List<String>, click: Boolean): String {
        val payload = MuseJson.encodeToString(
            kotlinx.serialization.json.JsonObject.serializer(),
            buildJsonObject {
                put("baselineKeys", buildJsonArray { baselineKeys.forEach { add(JsonPrimitive(it)) } })
                put("click", click)
            },
        )
        return TRANSFER_ATTACHMENT_JS.replace("__PAYLOAD__", payload)
    }

    /** Reports composer presence / load state / href for page-ready waits. */
    const val PAGE_READY_JS: String = """(() => {
  try {
    const comp = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
      .find((el) => {
        const r = el.getBoundingClientRect();
        return r.width >= 80 && r.height >= 14 && !el.closest('header, nav');
      });
    return JSON.stringify({
      href: location.href,
      readyState: document.readyState,
      hasComposer: Boolean(comp)
    });
  } catch (_) {
    return JSON.stringify({ href: location.href, readyState: document.readyState, hasComposer: false });
  }
})();"""

    /**
     * Reports generation / approval / marker state of the current chat:
     * { ok, href, isGenerating, hasPendingApproval, transferMarkers,
     * skillsMarkers, hasComposer }. Markers count message blocks carrying
     * the Transfer / Skills prompt marker outside the composer, so a prompt
     * still sitting unsubmitted in the composer is never counted as sent.
     */
    const val CHAT_STATE_JS: String = """(() => {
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
    const countMarker = (marker) => blocks.filter((txt) => txt.includes(marker)).length;
    const comp = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
      .find((el) => {
        const r = el.getBoundingClientRect();
        return r.width >= 80 && r.height >= 14 && !el.closest('header, nav');
      });
    const compText = comp
      ? String(comp.tagName === 'TEXTAREA' || comp.tagName === 'INPUT' ? (comp.value || '') : (comp.innerText || comp.textContent || '')).trim()
      : '';
    return JSON.stringify({
      ok: true,
      href: location.href,
      isGenerating: isGenerating,
      hasPendingApproval: Boolean(hasAllow && hasDeny),
      transferMarkers: countMarker('[Muse Manager Transfer]'),
      skillsMarkers: countMarker('[Muse Manager Skills]'),
      hasComposer: Boolean(comp),
      composerEmpty: Boolean(comp) && compText.length === 0
    });
  } catch (err) {
    return JSON.stringify({
      ok: false,
      href: location.href,
      isGenerating: false,
      hasPendingApproval: false,
      transferMarkers: 0,
      skillsMarkers: 0,
      hasComposer: false,
      composerEmpty: false,
      error: String(err && (err.message || err))
    });
  }
})();"""

    private const val INJECT_COMPOSER_JS: String = """(() => {
      try {
        const text = __TEXT__;
        const autoSubmit = __AUTO_SUBMIT__;
        const expectedUrl = __EXPECTED_URL__;
        const normUrl = (raw) => {
          const s = String(raw || '').trim();
          if (!s) return '';
          try {
            const u = new URL(s);
            const p = u.pathname.replace(/\/+$/, '') || '/';
            return (u.origin + p + u.search).toLowerCase();
          } catch (_) {
            return s.split('#')[0].replace(/\/+$/, '').toLowerCase();
          }
        };
        const sameSession = () => !expectedUrl || normUrl(location.href) === normUrl(expectedUrl);
        if (!sameSession()) {
          return JSON.stringify({ ok: false, error: 'SESSION_MISMATCH', currentUrl: location.href });
        }
        const list = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
          .filter((el) => !el.disabled && !el.readOnly && el.getBoundingClientRect().width >= 80);
        const el = list.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
        if (!el) return JSON.stringify({ ok: false, error: 'Muse composer not found on the current page' });
        el.focus();
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
          const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
          const cur = (el.value || '').trim();
          const next = cur ? (cur + '\n\n' + text) : text;
          if (desc && desc.set) desc.set.call(el, next); else el.value = next;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          const cur = (el.textContent || '').trim();
          const insertStr = cur ? ('\n\n' + text) : text;
          let inserted = false;
          try {
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            if (sel) { sel.removeAllRanges(); sel.addRange(range); }
            inserted = document.execCommand('insertText', false, insertStr);
          } catch (_) {}
          if (!inserted || !(el.textContent || '').includes(text.slice(0, 24))) {
            el.textContent = cur ? (cur + '\n\n' + text) : text;
            try {
              el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: insertStr }));
            } catch (_) {
              el.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
        }
        if (autoSubmit) {
          setTimeout(() => {
            if (!sameSession()) return;
            const btn = document.querySelector('button[aria-label*="Send" i], button[type="submit"]');
            if (btn && !btn.disabled) btn.click();
          }, 120);
        }
        return JSON.stringify({ ok: true, pageUrl: location.href });
      } catch (err) {
        return JSON.stringify({ ok: false, error: String(err && (err.message || err)) });
      }
    })();"""

    private const val SUBMIT_COMPOSER_JS: String = """(() => {
      try {
        const expectedUrl = __EXPECTED_URL__;
        const normUrl = (raw) => {
          const s = String(raw || '').trim();
          if (!s) return '';
          try {
            const u = new URL(s);
            const p = u.pathname.replace(/\/+$/, '') || '/';
            return (u.origin + p + u.search).toLowerCase();
          } catch (_) {
            return s.split('#')[0].replace(/\/+$/, '').toLowerCase();
          }
        };
        if (expectedUrl && normUrl(location.href) !== normUrl(expectedUrl)) {
          return JSON.stringify({ ok: false, error: 'SESSION_MISMATCH', currentUrl: location.href });
        }
        const btn = document.querySelector('button[aria-label*="Send" i], button[type="submit"]');
        if (!btn || btn.disabled) {
          return JSON.stringify({ ok: false, error: 'Send button is unavailable', pageUrl: location.href });
        }
        btn.click();
        return JSON.stringify({ ok: true, pageUrl: location.href });
      } catch (err) {
        return JSON.stringify({ ok: false, error: String(err && (err.message || err)) });
      }
    })();"""

    private const val UPLOAD_LOCAL_FILE_JS: String = """(() => {
    try {
      const cfg = __PAYLOAD__;
      const bin = atob(cfg.base64Data || '');
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], cfg.fileName || 'upload.bin', { type: cfg.mimeType || 'application/octet-stream' });
      const dt = new DataTransfer();
      dt.items.add(file);

      const findComposer = () => {
        const cands = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
          .filter((el) => {
            try {
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || cs.visibility === 'hidden') return false;
              if (el.closest('header, nav')) return false;
              return true;
            } catch (_) { return false; }
          });
        return cands[cands.length - 1] || null;
      };

      const ATTACH_REJECT_RE = /(?:too\s+large\s+to\s+attach|file\s+(?:is\s+)?too\s+large|exceeds?\s+(?:the\s+)?(?:size\s+)?limit)/i;
      const collectVisibleRejects = () => {
        const out = [];
        const nodes = document.querySelectorAll('[role="alert"], [role="status"], [class*="toast" i], [class*="error" i]');
        for (const n of nodes) {
          if (!n || !n.isConnected || n.getAttribute('aria-hidden') === 'true') continue;
          const r = n.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          try {
            const st = getComputedStyle(n);
            if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) <= 0.05) continue;
          } catch (_) {}
          const txt = (n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt && txt.length <= 240 && ATTACH_REJECT_RE.test(txt)) out.push(txt);
        }
        return out;
      };
      const preExistingRejects = new Set(collectVisibleRejects());
      const findNewAttachmentRejection = () => {
        for (const txt of collectVisibleRejects()) {
          if (!preExistingRejects.has(txt)) return txt;
        }
        return '';
      };
      const composer = findComposer();
      const formScope = composer ? (composer.closest('form') || composer.parentElement?.parentElement || document) : document;
      const fileInput = formScope.querySelector('input[type="file"]') || document.querySelector('input[type="file"]');
      let attachedVia = 'none';
      if (fileInput) {
        try {
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('input', { bubbles: true }));
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          attachedVia = 'file_input';
        } catch (_) {}
      }
      if (attachedVia === 'none') {
        const dropTarget = composer || document.querySelector('main') || document.body;
        if (dropTarget) {
          try {
            const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
            dropTarget.dispatchEvent(ev);
            attachedVia = 'drop';
          } catch (_) {}
        }
      }
      if (attachedVia === 'none') {
        return JSON.stringify({ ok: false, error: 'No file-upload input found on the Muse page' });
      }

      let promptInjected = false;
      const promptText = String(cfg.prompt || '').trim();
      if (promptText && composer) {
        try {
          composer.focus({ preventScroll: true });
          if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
            const proto = composer.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(composer, promptText);
            else composer.value = promptText;
            composer.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            composer.textContent = promptText;
            composer.dispatchEvent(new InputEvent('input', { bubbles: true, data: promptText, inputType: 'insertText' }));
          }
          promptInjected = true;
        } catch (_) {}
      }

      let submitScheduled = false;
      const immediateReject = findNewAttachmentRejection();
      if (immediateReject) {
        return JSON.stringify({ ok: false, error: 'Attachment rejected by Muse: ' + immediateReject, attachmentRejected: true });
      }
      if (cfg.autoSubmit === true) {
        submitScheduled = true;
        setTimeout(() => {
          try {
            if (findNewAttachmentRejection()) return;
            const comp = findComposer();
            const scope = comp ? (comp.closest('form') || comp.parentElement?.parentElement || document) : document;
            const btns = Array.from(scope.querySelectorAll('button, [role="button"]')).filter((b) => {
              if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
              const lbl = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.textContent || '')).toLowerCase();
              if (/stop|attach|upload|voice|mic|record|menu|dictat|model/.test(lbl)) return false;
              return b.type === 'submit' || /send|submit/.test(lbl);
            });
            const target = btns[btns.length - 1];
            if (target) {
              target.click();
            } else if (comp) {
              comp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
            }
          } catch (_) {}
        }, 700);
      }

      return JSON.stringify({
        ok: true,
        fileName: file.name,
        mimeType: file.type,
        bytes: bytes.length,
        attachedVia,
        promptInjected,
        submitScheduled
      });
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err && (err.message || err)) });
    }
  })();"""

    private const val TRANSFER_ATTACHMENT_JS: String = """(() => {
    try {
      const cfg = __PAYLOAD__;
      const baseline = new Set(Array.isArray(cfg.baselineKeys) ? cfg.baselineKeys : []);
      const shouldClick = cfg.click === true;

      const isVis = (el) => {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) return false;
        try {
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') return false;
          const op = parseFloat(st.opacity);
          if (!Number.isNaN(op) && op <= 0.02) return false;
        } catch (_) {}
        return true;
      };
      const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const decodeSafe = (s) => {
        try { return decodeURIComponent(String(s || '')); } catch (_) { return String(s || ''); }
      };
      const inChrome = (el) => Boolean(el.closest && el.closest(
        'nav, aside, header, footer, form, [role="navigation"], [role="banner"], [contenteditable="true"]'
      ));
      const labelOf = (el) => clean(
        (el.getAttribute && (el.getAttribute('aria-label') || '')) + ' ' +
        (el.getAttribute && (el.getAttribute('title') || '')) + ' ' +
        (el.getAttribute && (el.getAttribute('data-testid') || '')) + ' ' +
        (el.innerText || el.textContent || '')
      );
      const hrefOf = (el) => {
        const raw = (el.getAttribute && (el.getAttribute('href') || '')) || el.href || '';
        return decodeSafe(raw);
      };
      const hrefPathOf = (href) => {
        try {
          const u = new URL(href, location.href);
          return (u.origin + u.pathname).toLowerCase();
        } catch (_) {
          return String(href || '').split(/[?#]/)[0].toLowerCase();
        }
      };

      const PREFERRED_RE = /muse-chat-transfer-[^\s"'<>\/\\]+?\.(?:zip|md)\b/i;
      const GENERIC_FILE_RE = /[^\s"'<>\/\\]+?\.(?:zip|md)\b/i;
      const DOWNLOAD_LABEL_RE = /\b(?:download|save)\b/i;
      const hasFileExt = (p) => p.endsWith('.zip') || p.endsWith('.md');

      // Find the downloadable file name an element refers to, if any.
      // Preferred Transfer names count anywhere in the element text, label,
      // download attribute, or href. A generic .zip/.md name only counts
      // when the element actually looks like a download control (download
      // attribute, file-extension href, or download/save label), so plain
      // mentions of a file name in message text are ignored.
      const fileNameFor = (el) => {
        const downloadAttr = decodeSafe((el.getAttribute && el.getAttribute('download')) || '');
        const href = hrefOf(el);
        const haystack = clean(downloadAttr + ' ' + href + ' ' + labelOf(el));
        const preferred = haystack.match(PREFERRED_RE);
        if (preferred) return { name: preferred[0], preferred: true, href };
        const generic = haystack.match(GENERIC_FILE_RE);
        if (!generic) return null;
        const hrefPath = hrefPathOf(href);
        const looksLikeDownload = Boolean(downloadAttr) ||
          hasFileExt(hrefPath) ||
          DOWNLOAD_LABEL_RE.test(labelOf(el)) ||
          /(?:download|attachment|file)/i.test(hrefPath);
        if (!looksLikeDownload) return null;
        return { name: generic[0], preferred: false, href };
      };

      // The control to click for a candidate root: an explicit download/save
      // link or button inside a file card wins over the card itself.
      const clickTargetFor = (root) => {
        if (root.querySelectorAll) {
          const inner = Array.from(root.querySelectorAll('a[href], button, [role="button"], [role="link"]'))
            .filter((el) => el !== root && isVis(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
          const explicit = inner.find((el) => {
            if (el.hasAttribute && el.hasAttribute('download')) return true;
            if (hasFileExt(hrefPathOf(hrefOf(el)))) return true;
            const lbl = labelOf(el);
            return lbl.length <= 60 && DOWNLOAD_LABEL_RE.test(lbl);
          });
          if (explicit) return explicit;
        }
        const tag = (root.tagName || '').toUpperCase();
        const role = ((root.getAttribute && root.getAttribute('role')) || '').toLowerCase();
        if (tag === 'A' || tag === 'BUTTON' || role === 'button' || role === 'link') return root;
        if (root.querySelectorAll) {
          const inner = Array.from(root.querySelectorAll('a[href], button, [role="button"], [role="link"]'))
            .filter((el) => el !== root && isVis(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
          if (inner.length > 0) return inner[0];
        }
        return null;
      };

      const collect = () => {
        const roots = [];
        const seenRoots = new Set();
        const addRoot = (el) => {
          if (!el || seenRoots.has(el) || !isVis(el) || inChrome(el)) return;
          if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;
          seenRoots.add(el);
          roots.push(el);
        };
        for (const el of document.querySelectorAll('a[href], button, [role="button"], [role="link"]')) {
          addRoot(el);
        }
        for (const el of document.querySelectorAll(
          '[data-testid*="attachment" i], [data-testid*="file-card" i], [data-testid*="download" i]'
        )) {
          addRoot(el);
        }

        const candidates = [];
        const occurrence = new Map();
        for (const root of roots) {
          const found = fileNameFor(root);
          if (!found) continue;
          // A huge container that merely contains a file name somewhere in
          // a long message is not a file card unless it is the preferred
          // Transfer file and has a real click target.
          const textLen = clean(root.innerText || root.textContent || '').length;
          if (textLen > 400 && !found.preferred) continue;
          const target = clickTargetFor(root);
          if (!target) continue;
          const hrefPath = hrefPathOf(found.href || hrefOf(target));
          const baseKey = found.name.toLowerCase() + '|' + hrefPath;
          const seenCount = occurrence.get(baseKey) || 0;
          occurrence.set(baseKey, seenCount + 1);
          const key = baseKey + '|' + seenCount;
          candidates.push({
            key,
            name: found.name,
            preferred: found.preferred,
            isNew: !baseline.has(key),
            href: found.href || hrefOf(target) || '',
            order: candidates.length,
            target
          });
        }
        // Drop duplicates that resolve to the same click target and name
        // (for example a file card and the download button inside it),
        // keeping the first, most specific entry.
        const deduped = [];
        for (const c of candidates) {
          const id = c.name.toLowerCase();
          let duplicate = false;
          for (const kept of deduped) {
            if (kept.target === c.target && kept.name.toLowerCase() === id) { duplicate = true; break; }
          }
          if (!duplicate) deduped.push(c);
        }
        // Order by position in the chat so the last candidate is the newest,
        // regardless of which selector found it first.
        deduped.sort((a, b) => {
          if (a.target === b.target) return a.order - b.order;
          try {
            const pos = a.target.compareDocumentPosition(b.target);
            if (pos & 4) return -1;
            if (pos & 2) return 1;
          } catch (_) {}
          return a.order - b.order;
        });
        return deduped;
      };

      let candidates = collect();
      const pickNew = (list) => {
        const fresh = list.filter((c) => c.isNew);
        const preferred = fresh.filter((c) => c.preferred);
        const pool = preferred.length > 0 ? preferred : fresh;
        return pool.length > 0 ? pool[pool.length - 1] : null;
      };

      let clicked = false;
      let clickedName = '';
      let clickedKey = '';
      if (shouldClick) {
        let pick = pickNew(candidates);
        if (!pick) {
          // The newest reply may be below the fold in a virtualized list;
          // scroll to the bottom (at most once every 15 seconds, and not
          // while a dialog such as a file preview is open) so the next
          // scan can see it.
          const now = Date.now();
          const dialogOpen = Boolean(document.querySelector('[role="dialog"], [aria-modal="true"]'));
          if (!dialogOpen && now - (window.__museTransferScrolledAt || 0) > 15000) {
            window.__museTransferScrolledAt = now;
            try { window.scrollTo(0, document.documentElement.scrollHeight); } catch (_) {}
            const main = document.querySelector('main, [role="main"]') || document.body;
            if (main) {
              for (const el of main.querySelectorAll('div, section, ul, ol')) {
                try {
                  const st = getComputedStyle(el);
                  if (el.scrollHeight > el.clientHeight + 24 && /(auto|scroll|overlay)/.test(st.overflowY || st.overflow || '')) {
                    el.scrollTop = el.scrollHeight;
                  }
                } catch (_) {}
              }
            }
            candidates = collect();
            pick = pickNew(candidates);
          }
        }
        if (pick && pick.target) {
          const btn = pick.target;
          try { btn.focus && btn.focus({ preventScroll: true }); } catch (_) {}
          try {
            const r = btn.getBoundingClientRect ? btn.getBoundingClientRect() : null;
            const cx = r && r.width > 0 ? Math.round(r.left + r.width / 2) : 1;
            const cy = r && r.height > 0 ? Math.round(r.top + r.height / 2) : 1;
            const base = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
            if (typeof PointerEvent === 'function') {
              btn.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
            }
            btn.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
            if (typeof PointerEvent === 'function') {
              btn.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
            }
            btn.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
          } catch (_) {}
          try {
            if (typeof btn.click === 'function') btn.click();
            else btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            clicked = true;
            clickedName = pick.name;
            clickedKey = pick.key;
          } catch (_) {}
        }
      }

      return JSON.stringify({
        ok: true,
        candidates: candidates.slice(0, 20).map((c) => ({
          key: c.key,
          name: c.name,
          preferred: c.preferred,
          isNew: c.isNew,
          href: c.href
        })),
        clicked,
        clickedName,
        clickedKey
      });
    } catch (err) {
      return JSON.stringify({
        ok: false,
        candidates: [],
        clicked: false,
        clickedName: '',
        clickedKey: '',
        error: String(err && (err.message || err))
      });
    }
  })();"""
}
