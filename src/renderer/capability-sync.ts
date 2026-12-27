import type { SharedCapabilityItem } from "../shared/types";

export function buildAuditCapabilitiesPrompt(): string {
return [
    "Please list all custom Skills (SKILL.md workflows) and custom MCP servers / Connectors currently configured in your account environment.",
    "Exclude built-in platform defaults, and NEVER output any API keys, tokens, cookies, passwords, or secrets.",
    "Reply ONLY with a single ```json code block containing a JSON array:",
    "```json",
    "[",
    "  {",
    '    "kind": "skill",',
    '    "name": "Skill Name",',
    '    "description": "One-line purpose",',
    '    "content": "Full SKILL.md or core instructions"',
    "  },",
    "  {",
    '    "kind": "mcp",',
    '    "name": "MCP / Connector Name",',
    '    "description": "One-line purpose",',
    '    "mcpUrl": "https://... (omit for local stdio tools)",',
    '    "mcpTransport": "streamable-http | sse | stdio",',
    '    "mcpCommand": "Install or launch command for local stdio tools"',
    "  }",
    "]",
    "```",
    "If none are installed, return `[]`.",
  ].join("\n");
}

export function parseCapabilitiesReply(
  rawText: string,
  sourceAccountId: string,
  sourceAccountAlias: string
): SharedCapabilityItem[] {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return [];
  let candidate = "";
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    candidate = fenced[1].trim();
  } else {
    const s = trimmed.indexOf("[");
    const e = trimmed.lastIndexOf("]");
    if (s !== -1 && e > s) candidate = trimmed.slice(s, e + 1);
  }
  if (!candidate) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const now = Date.now();
  const out: SharedCapabilityItem[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawKind = String(rec.kind || "").toLowerCase();
    const kind: "skill" | "mcp" =
      rawKind === "mcp" || rec.mcpUrl || rec.mcpCommand ? "mcp" : "skill";
    const name = String(rec.name || "").trim().slice(0, 80);
    if (!name) continue;
    const key = `${kind}:${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: `cap-${kind}-${name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-").slice(0, 32)}-${now.toString(36)}`,
      kind,
      name,
      description: String(rec.description || "").trim().slice(0, 200),
      content: String(rec.content || rec.skillContent || "").trim().slice(0, 6000) || undefined,
      mcpUrl: String(rec.mcpUrl || "").trim().slice(0, 300) || undefined,
      mcpTransport: String(rec.mcpTransport || "").trim().slice(0, 40) || undefined,
      mcpCommand: String(rec.mcpCommand || "").trim().slice(0, 300) || undefined,
      sourceAccountId,
      sourceAccountAlias,
      syncedAccountIds: [sourceAccountId],
      updatedAtMs: now,
    });
  }
  return out;
}

export function buildBatchImportCapabilitiesPrompt(
  items: SharedCapabilityItem[]
): string {
  const blocks = items.map((it, i) => {
    if (it.kind === "mcp") {
      const lines = [`${i + 1}. [MCP] ${it.name}`];
      if (it.description) lines.push(`   Description: ${it.description}`);
      if (it.mcpUrl) lines.push(`   URL: ${it.mcpUrl}`);
      if (it.mcpTransport) lines.push(`   Transport: ${it.mcpTransport}`);
      if (it.mcpCommand) lines.push(`   Command: ${it.mcpCommand}`);
      return lines.join("\n");
    }
    return [
      `${i + 1}. [Skill] ${it.name}`,
      it.description ? `   Description: ${it.description}` : "",
      it.content ? `   Content:\n${it.content}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  });

  return [
    "Please install or register the following custom Skills and MCP/Connector tools in your environment so this account has the same capabilities. Confirm once each item is set up (skip any already installed):",
    "",
    blocks.join("\n\n"),
  ].join("\n");
}

export function wrapGroupMemoryIsolationPrompt(content: string): string {
  const clean = content.trim();
  if (!clean) return clean;
  return `[Memory Isolation Notice: This is an independent multi-account collaboration session. Do NOT write facts, tasks, or preferences from this discussion into your long-term main chat memory.]\n\n${clean}`;
}
