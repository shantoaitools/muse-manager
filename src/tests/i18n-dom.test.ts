import assert from "node:assert/strict";
import test from "node:test";
import { pickLocalizedReleaseNotes } from "../renderer/i18n-dom";

test("language preference is forced to English regardless of stored value or system locale", async () => {
  const { loadLanguagePref, resolveLang, saveLanguagePref, t } = await import("../renderer/i18n");
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let saved: string | null = "fr-FR";
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => saved,
        setItem: (_key: string, value: string) => {
          saved = value;
        },
      },
    });
    for (const locale of ["fr-FR", "de-DE", "en-US", "ja-JP"]) {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { language: locale },
      });
      assert.equal(resolveLang(), "en-US");
    }
    assert.equal(loadLanguagePref(), "en-US");
    saveLanguagePref("en-US");
    assert.equal(saved, "en-US");
    assert.equal(loadLanguagePref(), "en-US");
    assert.equal(t("addAccount"), "Add Account");
    assert.equal(t("navAccounts"), "Workspace");
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("pickLocalizedReleaseNotes picks the English section when present, else raw text", () => {
  const notes = "## Deutsch\nDeutsche Version\n## English\nEnglish version\n## Francais\nVersion francaise";
  assert.equal(pickLocalizedReleaseNotes(notes), "English version");
  assert.equal(
    pickLocalizedReleaseNotes("## English\nEnglish version\n## Deutsch\nDeutsche Version"),
    "English version"
  );
  assert.equal(pickLocalizedReleaseNotes("Plain release notes"), "Plain release notes");
  assert.equal(pickLocalizedReleaseNotes(""), "");
});
