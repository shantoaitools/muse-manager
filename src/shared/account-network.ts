export interface TimezonePreset {
  value: string;
  label: string;
}

export interface LocalProxyPreset {
  url: string;
  label: string;
}

export const COMMON_TIMEZONE_PRESETS: readonly TimezonePreset[] = [
  { value: "", label: "Follow System Time Zone (Default)" },
  { value: "America/Los_Angeles", label: "US West · Los Angeles (UTC-8/-7)" },
  { value: "America/New_York", label: "US East · New York (UTC-5/-4)" },
  { value: "America/Chicago", label: "US Central · Chicago (UTC-6/-5)" },
  { value: "America/Toronto", label: "Canada · Toronto (UTC-5/-4)" },
  { value: "Europe/London", label: "UK · London (UTC+0/+1)" },
  { value: "Europe/Berlin", label: "Germany · Berlin (UTC+1/+2)" },
  { value: "Europe/Paris", label: "France · Paris (UTC+1/+2)" },
  { value: "Europe/Amsterdam", label: "Netherlands · Amsterdam (UTC+1/+2)" },
  { value: "Asia/Singapore", label: "Singapore (UTC+8)" },
  { value: "Asia/Tokyo", label: "Japan · Tokyo (UTC+9)" },
  { value: "Asia/Seoul", label: "Korea · Seoul (UTC+9)" },
  { value: "Asia/Hong_Kong", label: "Hong Kong (UTC+8)" },
  { value: "Asia/Taipei", label: "Taipei (UTC+8)" },
  { value: "Asia/Shanghai", label: "Shanghai (UTC+8)" },
  { value: "Asia/Ho_Chi_Minh", label: "Vietnam · Ho Chi Minh (UTC+7)" },
  { value: "Asia/Bangkok", label: "Thailand · Bangkok (UTC+7)" },
  { value: "Asia/Kolkata", label: "India · Kolkata (UTC+5:30)" },
  { value: "Australia/Sydney", label: "Australia · Sydney (UTC+10/+11)" },
  { value: "America/Sao_Paulo", label: "Brazil · Sao Paulo (UTC-3)" },
  { value: "UTC", label: "UTC (UTC+0)" },
];

export const LOCAL_PROXY_PRESETS: readonly LocalProxyPreset[] = [
  { url: "http://127.0.0.1:7890", label: "Local Clash / Mihomo (HTTP :7890)" },
  { url: "socks5://127.0.0.1:7890", label: "Local Clash / Mihomo (SOCKS5 :7890)" },
  { url: "socks5://127.0.0.1:10808", label: "Local v2rayN (SOCKS5 :10808)" },
  { url: "http://127.0.0.1:10809", label: "Local v2rayN (HTTP :10809)" },
  { url: "http://127.0.0.1:6152", label: "Local Surge (HTTP :6152)" },
  { url: "socks5://127.0.0.1:1080", label: "Local Generic SOCKS5 (:1080)" },
];

function isValidPort(raw: string): boolean {
  if (!/^\d{1,5}$/.test(raw)) return false;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/**
 * Normalizes common shorthand proxy strings pasted by users into standard URLs:
 * - Already has http://, https://, socks5://, socks5h:// -> preserved as-is
 * - host:port:user:pass -> socks5://user:pass@host:port (percent-encoding credentials)
 * - user:pass@host:port -> socks5://user:pass@host:port
 * - host:port -> http://host:port
 */
export function normalizeProxyInput(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  if (/^(?:https?|socks5h?):\/\//i.test(trimmed)) return trimmed;

  // 1) host:port:user:pass (4-part residential proxy shorthand; password may contain '@' or ':')
  if (!/\s/.test(trimmed) && !trimmed.includes("/")) {
    const parts = trimmed.split(":");
    if (parts.length >= 4 && parts[0] && !parts[0].includes("@") && isValidPort(parts[1])) {
      const host = parts[0];
      const port = parts[1];
      const user = parts[2];
      const pass = parts.slice(3).join(":");
      return `socks5://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
    }
    if (parts.length === 2 && parts[0] && !parts[0].includes("@") && isValidPort(parts[1])) {
      return `http://${parts[0]}:${parts[1]}`;
    }
  }

  // 2) user:pass@host:port
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx > 0 && !/\s/.test(trimmed)) {
    const authPart = trimmed.slice(0, atIdx);
    const hostPort = trimmed.slice(atIdx + 1);
    const colonIdx = hostPort.lastIndexOf(":");
    if (colonIdx > 0) {
      const host = hostPort.slice(0, colonIdx);
      const port = hostPort.slice(colonIdx + 1);
      if (host && isValidPort(port)) {
        const authColon = authPart.indexOf(":");
        if (authColon >= 0) {
          const u = authPart.slice(0, authColon);
          const p = authPart.slice(authColon + 1);
          return `socks5://${encodeURIComponent(u)}:${encodeURIComponent(p)}@${host}:${port}`;
        }
        return `socks5://${encodeURIComponent(authPart)}@${host}:${port}`;
      }
    }
  }

  return trimmed;
}
