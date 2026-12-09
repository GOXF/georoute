import { describe, expect, test } from "vitest";
import {
  extractFlagCountryCode,
  inferNodeLocation,
} from "@/shared/proxy-routing/node-geo";

describe("proxy-routing node-geo parser", () => {
  test("parses Chinese IEPL/IX transit pairs to the EXIT country, never Chinese entry city", () => {
    const jp = inferNodeLocation("🇯🇵 沪日IEPL-01");
    expect(jp).not.toBeNull();
    expect(jp?.countryCode).toBe("JP");
    expect(jp?.timezone.identifier).toBe("Asia/Tokyo");

    const jpNoFlag = inferNodeLocation("沪日IEPL-01");
    expect(jpNoFlag?.countryCode).toBe("JP");
    expect(jpNoFlag?.timezone.identifier).toBe("Asia/Tokyo");

    const hk = inferNodeLocation("深港专线-02");
    expect(hk?.countryCode).toBe("HK");
    expect(hk?.timezone.identifier).toBe("Asia/Hong_Kong");

    const sg = inferNodeLocation("广新IPLC-03");
    expect(sg?.countryCode).toBe("SG");
    expect(sg?.timezone.identifier).toBe("Asia/Singapore");
  });

  test("disambiguates US cities and IATA airport codes across all 4 continental timezones", () => {
    expect(inferNodeLocation("🇺🇸 洛杉矶 CN2 GIA")?.timezone.identifier).toBe(
      "America/Los_Angeles"
    );
    expect(inferNodeLocation("US-SJC-01")?.timezone.identifier).toBe("America/Los_Angeles");
    expect(inferNodeLocation("US Dallas DFW 02")?.timezone.identifier).toBe("America/Chicago");
    expect(inferNodeLocation("US New York JFK")?.timezone.identifier).toBe("America/New_York");
    expect(inferNodeLocation("US Denver DEN")?.timezone.identifier).toBe("America/Denver");
    expect(inferNodeLocation("美国弗吉尼亚 Ashburn")?.timezone.identifier).toBe("America/New_York");
  });

  test("marks multi-timezone country-only guesses so consistency audit warns user", () => {
    const guess = inferNodeLocation("🇺🇸 美国家宽-01");
    expect(guess).not.toBeNull();
    expect(guess?.countryCode).toBe("US");
    expect(guess?.confidence).toBe("country");
    expect(guess?.multiTimezoneCountry).toBe(true);

    const exactCity = inferNodeLocation("🇺🇸 纽约家宽02");
    expect(exactCity?.confidence).toBe("city");
    expect(exactCity?.multiTimezoneCountry).toBe(false);
    expect(exactCity?.timezone.identifier).toBe("America/New_York");
  });

  test("handles flag emojis including transit pairs (last flag wins)", () => {
    expect(extractFlagCountryCode("🇭🇰 香港专线-01")).toBe("HK");
    expect(extractFlagCountryCode("🇨🇳→🇯🇵 Relay")).toBe("JP");
    expect(inferNodeLocation("🇨🇳→🇸🇬 Express")?.timezone.identifier).toBe("Asia/Singapore");
  });

  test("falls back to policy group name when node name has no geographic hints", () => {
    const res = inferNodeLocation("Node-Alpha-07", "Japan");
    expect(res?.countryCode).toBe("JP");
    expect(res?.timezone.identifier).toBe("Asia/Tokyo");
  });

  test("avoids false ASCII and lowercase IATA/ISO matches ('bus', 'per', 'no-log', 'built-in', 'sea')", () => {
    expect(inferNodeLocation("Cluster-Focus-01")).toBeNull();
    expect(inferNodeLocation("Node-No-Log-01")).toBeNull();
    expect(inferNodeLocation("Built-in-Relay-02")).toBeNull();
    expect(inferNodeLocation("10x-per-GB-Node")).toBeNull();
    expect(inferNodeLocation("Deep-sea-Cable-01")).toBeNull();
    // Uppercase IATA/ISO codes MUST still match
    expect(inferNodeLocation("LAX-01")?.timezone.identifier).toBe("America/Los_Angeles");
    expect(inferNodeLocation("PER-01")?.timezone.identifier).toBe("Australia/Perth");
    expect(inferNodeLocation("NO-Oslo-01")?.timezone.identifier).toBe("Europe/Oslo");
  });
});
