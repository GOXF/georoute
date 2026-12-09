import { describe, expect, test } from "vitest";
import { filterVoicesForLocale } from "@/shared/locale/speech-voices";

const SAMPLE_VOICES = [
  { name: "Microsoft Huihui - Chinese (Simplified, PRC)", lang: "zh-CN", default: true },
  { name: "Microsoft Xiaoxiao", lang: "zh-CN", default: false },
  { name: "Microsoft David - English (United States)", lang: "en-US", default: false },
  { name: "Microsoft George - English (United Kingdom)", lang: "en-GB", default: false },
  { name: "Microsoft Haruka - Japanese (Japan)", lang: "ja-JP", default: false },
];

describe("speechSynthesis voice filtering", () => {
  test("returns only exact-matching native voices and strips conflicting OS locales", () => {
    const us = filterVoicesForLocale(SAMPLE_VOICES, "en-US");
    expect(us.map((v) => v.lang)).toEqual(["en-US"]);

    const jp = filterVoicesForLocale(SAMPLE_VOICES, "ja-JP");
    expect(jp.map((v) => v.lang)).toEqual(["ja-JP"]);
  });

  test("falls back to same primary language when exact region variant is missing", () => {
    const sg = filterVoicesForLocale(SAMPLE_VOICES, "en-SG");
    expect(sg.map((v) => v.lang)).toEqual(["en-US", "en-GB"]);
  });

  test("returns empty array instead of leaking zh-CN when OS lacks target language voices", () => {
    const fr = filterVoicesForLocale(SAMPLE_VOICES, "fr-FR");
    expect(fr).toEqual([]);
  });
});
