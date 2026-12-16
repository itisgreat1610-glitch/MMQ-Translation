import test from "node:test";
import assert from "node:assert/strict";
import {
  DICTIONARIES,
  detectBrowserUiLang,
  formatTemplate,
  parseUiLangParam,
  resolveInitialUiState,
  translateCaptureHealthCode,
  translateLanguageName,
  translateMessage,
  translateServerError,
  type UiLang,
} from "./index";

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

test("all four UI dictionaries share identical non-empty keys and matching placeholders", () => {
  const langs: UiLang[] = ["en", "km", "vi", "zh"];
  const enKeys = Object.keys(DICTIONARIES.en).sort();
  assert.ok(enKeys.length > 200, `Expected comprehensive dictionary, got ${enKeys.length}`);

  for (const lang of langs) {
    const dict = DICTIONARIES[lang];
    const keys = Object.keys(dict).sort();
    assert.deepEqual(keys, enKeys, `Key mismatch in ${lang}`);

    for (const key of enKeys) {
      const value = dict[key as keyof typeof dict];
      assert.equal(typeof value, "string", `${lang}.${key} must be string`);
      assert.ok(value.trim().length > 0, `${lang}.${key} must be non-empty`);

      const enPlaceholders = extractPlaceholders(
        DICTIONARIES.en[key as keyof typeof DICTIONARIES.en]
      );
      const langPlaceholders = extractPlaceholders(value);
      assert.deepEqual(
        langPlaceholders,
        enPlaceholders,
        `Placeholder mismatch in ${lang}.${key}: expected ${enPlaceholders.join(",")}, got ${langPlaceholders.join(",")}`
      );
    }
  }
});

test("parseUiLangParam and detectBrowserUiLang resolve km, vi, zh, en cleanly", () => {
  assert.equal(parseUiLangParam("?ui=km&room=MK-48A2"), "km");
  assert.equal(parseUiLangParam("?ui=ZH"), "zh");
  assert.equal(parseUiLangParam("?ui=vi"), "vi");
  assert.equal(parseUiLangParam("?ui=en"), "en");
  assert.equal(parseUiLangParam("?ui=fr"), null);
  assert.equal(parseUiLangParam("?room=MK-48A2"), null);

  assert.equal(detectBrowserUiLang(["km-KH", "en-US"]), "km");
  assert.equal(detectBrowserUiLang(["vi-VN"]), "vi");
  assert.equal(detectBrowserUiLang(["zh-Hans-CN"]), "zh");
  assert.equal(detectBrowserUiLang(["fr-FR", "en-GB"]), "en");
  assert.equal(detectBrowserUiLang(["ja-JP"]), "en");
});

test("resolveInitialUiState shows first-visit picker only when no stored choice and no ?ui= param", () => {
  const firstVisitWithRoom = resolveInitialUiState({
    search: "?room=MK-48A2",
    stored: null,
    browserLanguages: ["vi-VN"],
  });
  assert.equal(firstVisitWithRoom.needsFirstVisitPicker, true);
  assert.equal(firstVisitWithRoom.uiLang, "vi");
  assert.equal(firstVisitWithRoom.shouldPersist, false);

  const queryOverride = resolveInitialUiState({
    search: "?room=MK-48A2&ui=km",
    stored: "en",
    browserLanguages: ["en-US"],
  });
  assert.equal(queryOverride.needsFirstVisitPicker, false);
  assert.equal(queryOverride.uiLang, "km");
  assert.equal(queryOverride.shouldPersist, true);

  const returningUser = resolveInitialUiState({
    search: "?room=MK-48A2",
    stored: "zh",
    browserLanguages: ["en-US"],
  });
  assert.equal(returningUser.needsFirstVisitPicker, false);
  assert.equal(returningUser.uiLang, "zh");
  assert.equal(returningUser.shouldPersist, false);
});

test("server error codes translate into all four UI languages with safe fallback", () => {
  assert.notEqual(
    translateServerError("km", "AUTH_INVALID_CREDENTIALS", "Invalid email/username or password."),
    "Invalid email/username or password."
  );
  assert.notEqual(
    translateServerError("zh", "ROOM_FULL", "Room full"),
    "Room full"
  );
  assert.notEqual(
    translateServerError("vi", "TRANSLATION_PAUSED", "Translation paused"),
    "Translation paused"
  );
  assert.equal(
    translateServerError("km", "UNKNOWN_CODE", "Raw fallback"),
    "Raw fallback"
  );

  assert.ok(translateCaptureHealthCode("km", "no_frames").length > 0);
  assert.equal(
    formatTemplate("Hello {name} ({count})", { name: "Sok", count: 3 }),
    "Hello Sok (3)"
  );
  assert.equal(translateLanguageName("zh", "km"), "高棉语");
  assert.equal(translateMessage("en", "pairBar.iSpeak"), "I speak");
});
