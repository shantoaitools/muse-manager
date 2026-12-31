/**
 * What a group-chat bubble shows. A member's reply is Muse / model content and keeps its
 * original text. When there is no reply yet, the bubble shows Muse Manager's own
 * English placeholder or the error reported by the desktop.
 */
export interface GroupBubbleSource {
  content: string;
  status: string;
  error?: string | null;
}

export interface GroupBubbleBody {
  text: string;
  /** true = Muse Manager's own placeholder / error text. */
  isSystemText: boolean;
}

export const GROUP_PENDING_PLACEHOLDER = "Waiting for response…";

export function groupBubbleBody(m: GroupBubbleSource): GroupBubbleBody {
  if (m.content) return { text: m.content, isSystemText: false };
  if (m.error) return { text: m.error, isSystemText: true };
  if (m.status === "pending") return { text: GROUP_PENDING_PLACEHOLDER, isSystemText: true };
  return { text: "", isSystemText: false };
}
