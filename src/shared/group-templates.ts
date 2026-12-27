import type { GroupMemberRole, GroupWorkflowMode, MemberKey } from "./types";

export interface GroupScenarioTemplate {
  id: string;
  name: string;
  badge: string;
  desc: string;
  workflowMode: GroupWorkflowMode;
  roles: string[];
  sharedContext: string;
}

export const GROUP_SCENARIO_TEMPLATES: GroupScenarioTemplate[] = [
  {
    id: "code_review",
    name: "Code Review Squad",
    badge: "Commander",
    desc: "Lead architect dispatches security & performance reviewers in parallel, then synthesizes fixes.",
    workflowMode: "commander",
    roles: [
      "Lead Architect (Commander: splits review dimensions and synthesizes the final fix list)",
      "Security Auditor (auth, injection, SSRF, race conditions, and edge-case vulnerabilities)",
      "Performance & Reliability Expert (memory leaks, complexity, error handling, and compatibility)",
    ],
    sharedContext:
      "Review principles: report only evidence-backed issues from the code, graded P1/P2/P3, each with a specific location, reproduction scenario, and minimal fix. No generic advice.",
  },
  {
    id: "product_debate",
    name: "Product Debate Room",
    badge: "Debate",
    desc: "PM frames goals while engineering & growth challenge scope to converge on a sharp MVP.",
    workflowMode: "commander",
    roles: [
      "Product Lead (Commander: frames goals, decides trade-offs, and outputs the MVP roadmap)",
      "Tech Lead (evaluates engineering complexity, maintenance cost, and risk boundaries)",
      "Growth & UX Expert (retention, conversion paths, onboarding friction, and shareability)",
    ],
    sharedContext:
      "Discussion principles: challenge core assumptions directly with measurable metrics or counterexamples; prefer high-leverage options where 20% effort delivers 80% value.",
  },
  {
    id: "paper_reading",
    name: "Paper Deep-Dive",
    badge: "Research",
    desc: "Lead breaks down contributions, critical reviewer probes limitations, engineer evaluates reproduction.",
    workflowMode: "commander",
    roles: [
      "Lead Reader (Commander: maps core contributions and synthesizes the deep-dive report)",
      "Critical Reviewer (questions baselines, ablation completeness, statistical significance, and boundary assumptions)",
      "ML Engineering Expert (compute cost, reproduction path, and practical transfer value)",
    ],
    sharedContext:
      "Deep-dive requirements: distinguish claims the paper makes from what experiments actually prove; express key formulas and flows as structured points or Mermaid where possible.",
  },
  {
    id: "content_studio",
    name: "Global Content Studio",
    badge: "Content",
    desc: "Editor picks angle, technical writer & X/Twitter growth copywriter draft in parallel, editor polishes.",
    workflowMode: "commander",
    roles: [
      "Content Editor (Commander: sets audience and hook, synthesizes the final draft)",
      "Technical Writer (hard differentiation, measured data, and comparison cases)",
      "X / Twitter Growth Copywriter (opening hook, short-sentence rhythm, and shareability)",
    ],
    sharedContext:
      "Writing principles: avoid AI-template phrasing and empty adjectives; use concrete numbers, real pain points, and screenshot/code examples; keep the tone natural and restrained.",
  },
];

export function applyGroupTemplateToMembers(
  template: GroupScenarioTemplate,
  members: MemberKey[]
): GroupMemberRole[] {
  if (members.length === 0) return [];
  return members.map((member, idx) => ({
    member,
    role: template.roles[idx] || template.roles[template.roles.length - 1] || "",
  }));
}

/**
 * Redacts email addresses and common bearer/API key strings before exporting shareable group-chat images.
 */
export function redactSensitiveText(raw: string): string {
  let out = String(raw || "");
  // Redact email addresses: alice.smith@gmail.com -> a***@gmail.com
  out = out.replace(
    /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
    "$1***@$2"
  );
  // Redact common API keys (sk-..., AIza..., ghp_..., github_pat_..., xoxb-..., AWS AKIA...)
  out = out.replace(
    /\b(sk-(?:proj-|or-v1-|ant-)?|AIza|ghp_|gho_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/g,
    "$1••••••••"
  );
  out = out.replace(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, "$1••••••••••••••••");
  // Redact explicit Bearer tokens
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, "$1••••••••");
  return out;
}
