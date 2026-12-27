import type { LanguageMode, ResolvedLang } from "../shared/types";

export type { ResolvedLang };

const LANG_STORAGE_KEY = "muse_switcher_language_v1";

/** English-only: any previously stored language preference is ignored. */
export function loadLanguagePref(): LanguageMode {
  return "en-US";
}

export function saveLanguagePref(_mode: LanguageMode): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, "en-US");
  } catch {
    // ignore
  }
}

export function resolveLang(_pref?: LanguageMode): ResolvedLang {
  return "en-US";
}

const DICT = {
  navAccounts: "Workspace",
  navGroups: "Group Chat",
  navSkills: "Skills & Plugins",
  addAccount: "Add Account",
  newGroup: "New Group",
  newSkill: "New Skill",
  installPlugin: "Install Plugin",
  backWorkspace: "Back to Workspace",
  pendingApprovalCount: "Pending",
  updating: "Updating",
  updatePrefix: "Update",
  miniModeTitle: "Mini Companion Window (⌘M)",
  miniExpand: "Restore Full Window",
  tasksTitle: "Scheduled Tasks Board",
  tasksEmpty: "No scheduled or recurring tasks detected across warm accounts. Open an account with scheduled tasks and rescan.",
  tasksRefresh: "Rescan",
  tasksOpenAccount: "Open",
  cmdPlaceholder: "Search accounts, commands, or prompts… (Esc to close)",
  cmdTitle: "Command Palette",
  cmdEmpty: "No matching accounts or commands",
  cmdSectionAccounts: "Switch Account",
  cmdSectionActions: "Quick Actions",
  cmdSectionPrompts: "Quick Prompts",
  cmdMiniToggle: "Toggle Mini Companion Window",
  cmdTasksOpen: "Open Scheduled Tasks Board",
  cmdBestQuota: "Switch to Best Quota Account",
  cmdHandoff: "Continue Conversation on Best Account",
  cmdTransfer: "Transfer Chat to Another Account",
  cmdAttachSkills: "Attach Skills to Chat",
  cmdRelay: "Open Mobile Relay Pairing",
  cmdTheme: "Toggle Light / Dark Theme",
  cmdLock: "Lock App Now",
  cmdZoomIn: "Zoom In Active Muse Page (⌘+)",
  cmdZoomOut: "Zoom Out Active Muse Page (⌘-)",
  cmdZoomReset: "Reset Active Muse Zoom (⌘0)",
  settingsTitle: "Preferences & Updates",
  settingsThemeTitle: "Appearance Theme",
  settingsThemeDesc: "Follow system appearance or pin Light / Dark mode.",
  settingsThemeAuto: "Auto (System)",
  settingsThemeLight: "Light",
  settingsThemeDark: "Dark",
  settingsPinTitle: "Privacy PIN Lock",
  settingsPinDesc: "Set a 4–8 digit PIN to lock your multi-account workspace with one click.",
  settingsPinSet: "Set PIN",
  settingsPinChange: "Change PIN",
  settingsPinClear: "Disable Lock",
  settingsPinLockNow: "Lock Now",
  lockHeading: "Muse Manager Locked",
  lockSub: "Enter your privacy PIN to continue",
  lockPlaceholder: "Enter PIN…",
  lockUnlock: "Unlock",
  lockWrong: "Incorrect PIN, please try again",
  groupIsolateMem: "Isolate Main Memory",
  groupIsolateMemTip: "Prepends a memory-isolation notice to group prompts so group discussions don't pollute each account's main chat memory",
  capHubTitle: "Cross-Account Skill & MCP Sync",
  capHubDesc: "Audit custom Skills and MCP/Connectors installed in the active Muse account, then batch-sync them to other accounts (never reads secrets or tokens).",
  capStepAudit: "1. Send Audit Prompt",
  capStepRead: "2. Import Latest Reply",
  capStepPaste: "Paste JSON",
  capBatchSync: "Batch Sync to Target Account",
  capSyncSelected: "Target account:",
  capEmpty: "No shared capabilities yet. Click '1. Send Audit Prompt', wait for Muse to reply, then click '2. Import Latest Reply'.",
  capDelete: "Remove",
  capSyncedTag: "Synced",
} as const;

export type I18nKey = keyof typeof DICT;

export function t(key: I18nKey): string {
  return DICT[key];
}
