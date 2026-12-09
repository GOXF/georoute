/**
 * High-precision offline geographic parser for proxy node names.
 *
 * Extracts city/country coordinates and exact IANA timezones from real-world
 * Mihomo/Clash proxy node names across English, Simplified/Traditional Chinese,
 * IATA airport codes, Unicode flag emojis, and Chinese transit/IEPL route pairs
 * (e.g. "沪日IX-T" -> Tokyo, Japan; "深港IEPL" -> Hong Kong, NOT Shanghai/Shenzhen).
 *
 * Pure & synchronous — safe in service workers, popups, and unit tests.
 */

import type { Location, LocationName, Timezone } from "@/shared/types/settings";
import { DEFAULT_ACCURACY_M } from "@/shared/types/settings";
import type { NodeLocationEntry } from "./types";

interface GeoPlace {
  city: string;
  country: string;
  countryCode: string;
  latitude: number;
  longitude: number;
  timezone: string;
  confidence: "city" | "country";
}

/** Countries spanning multiple major continental timezones where a country-only guess may be off. */
export const MULTI_TIMEZONE_COUNTRIES = new Set([
  "US",
  "CA",
  "AU",
  "RU",
  "BR",
  "MX",
  "ID",
  "KZ",
  "AQ",
]);

/**
 * Compute standard and DST UTC offsets (minutes east of UTC) for an IANA zone.
 * Matches `src/background/timezone.ts`'s `computeOffsets` semantics so every
 * timezone object across the extension has identical sign conventions.
 */
export function computeTimezoneFromIana(identifier: string): Timezone {
  const year = new Date().getUTCFullYear();
  const jan = getOffsetMinutes(new Date(Date.UTC(year, 0, 1, 12, 0, 0)), identifier);
  const jul = getOffsetMinutes(new Date(Date.UTC(year, 6, 1, 12, 0, 0)), identifier);
  const standardOffset = Math.min(jan, jul);
  const dstOffset = Math.abs(jul - jan);
  return {
    identifier,
    offset: standardOffset,
    dstOffset,
  };
}

function getOffsetMinutes(date: Date, identifier: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: identifier,
      timeZoneName: "shortOffset",
    }).formatToParts(date);
    const tzPart = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    if (tzPart === "GMT" || tzPart === "UTC") return 0;
    const match = tzPart.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/);
    if (!match) return 0;
    const sign = match[1] === "+" ? 1 : -1;
    const h = parseInt(match[2], 10);
    const m = parseInt(match[3] || "0", 10);
    return sign * (h * 60 + m);
  } catch {
    return 0;
  }
}

// ── City-level dictionary (checked BEFORE country-level fallback) ────────────

interface CityPattern {
  place: GeoPlace;
  /** Chinese / Unicode literal substrings. */
  zh?: string[];
  /** Full English / ASCII city names (case-insensitive, word-boundary matched). */
  en?: string[];
  /** Short 3-letter IATA airport codes (matched case-sensitively in UPPERCASE to avoid English word collisions like "per"/"sea"/"mad"). */
  codes?: string[];
}

const CITY_PATTERNS: CityPattern[] = [
  // United States — exact timezone disambiguation!
  {
    place: { city: "Los Angeles", country: "United States", countryCode: "US", latitude: 34.0522, longitude: -118.2437, timezone: "America/Los_Angeles", confidence: "city" },
    zh: ["洛杉矶", "洛杉磯", "美西"],
    en: ["los angeles", "los-angeles"],
    codes: ["LAX"],
  },
  {
    place: { city: "San Jose", country: "United States", countryCode: "US", latitude: 37.3382, longitude: -121.8863, timezone: "America/Los_Angeles", confidence: "city" },
    zh: ["圣何塞", "聖荷西", "硅谷", "矽谷"],
    en: ["san jose", "san-jose", "silicon valley"],
    codes: ["SJC"],
  },
  {
    place: { city: "San Francisco", country: "United States", countryCode: "US", latitude: 37.7749, longitude: -122.4194, timezone: "America/Los_Angeles", confidence: "city" },
    zh: ["旧金山", "舊金山", "三藩市"],
    en: ["san francisco", "san-francisco"],
    codes: ["SFO"],
  },
  {
    place: { city: "Seattle", country: "United States", countryCode: "US", latitude: 47.6062, longitude: -122.3321, timezone: "America/Los_Angeles", confidence: "city" },
    zh: ["西雅图", "西雅圖"],
    en: ["seattle"],
    codes: ["SEA"],
  },
  {
    place: { city: "Portland", country: "United States", countryCode: "US", latitude: 45.5152, longitude: -122.6784, timezone: "America/Los_Angeles", confidence: "city" },
    zh: ["波特兰", "波特蘭", "俄勒冈", "俄勒岡"],
    en: ["portland", "oregon"],
    codes: ["PDX"],
  },
  {
    place: { city: "Las Vegas", country: "United States", countryCode: "US", latitude: 36.1699, longitude: -115.1398, timezone: "America/Los_Angeles", confidence: "city" },
    zh: ["拉斯维加斯", "拉斯維加斯"],
    en: ["las vegas", "las-vegas"],
    codes: ["LAS"],
  },
  {
    place: { city: "Phoenix", country: "United States", countryCode: "US", latitude: 33.4484, longitude: -112.074, timezone: "America/Phoenix", confidence: "city" },
    zh: ["凤凰城", "鳳凰城", "菲尼克斯"],
    en: ["phoenix"],
    codes: ["PHX"],
  },
  {
    place: { city: "Denver", country: "United States", countryCode: "US", latitude: 39.7392, longitude: -104.9903, timezone: "America/Denver", confidence: "city" },
    zh: ["丹佛"],
    en: ["denver"],
    codes: ["DEN"],
  },
  {
    place: { city: "Dallas", country: "United States", countryCode: "US", latitude: 32.7767, longitude: -96.797, timezone: "America/Chicago", confidence: "city" },
    zh: ["达拉斯", "達拉斯", "德州"],
    en: ["dallas", "texas"],
    codes: ["DFW"],
  },
  {
    place: { city: "Chicago", country: "United States", countryCode: "US", latitude: 41.8781, longitude: -87.6298, timezone: "America/Chicago", confidence: "city" },
    zh: ["芝加哥", "美中"],
    en: ["chicago"],
    codes: ["ORD"],
  },
  {
    place: { city: "Houston", country: "United States", countryCode: "US", latitude: 29.7604, longitude: -95.3698, timezone: "America/Chicago", confidence: "city" },
    zh: ["休斯顿", "休士頓"],
    en: ["houston"],
    codes: ["IAH"],
  },
  {
    place: { city: "New York", country: "United States", countryCode: "US", latitude: 40.7128, longitude: -74.006, timezone: "America/New_York", confidence: "city" },
    zh: ["纽约", "紐約", "美东", "美東", "新泽西", "新澤西"],
    en: ["new york", "new-york", "newark", "new jersey"],
    codes: ["NYC", "JFK", "EWR"],
  },
  {
    place: { city: "Ashburn", country: "United States", countryCode: "US", latitude: 39.0438, longitude: -77.4874, timezone: "America/New_York", confidence: "city" },
    zh: ["阿什本", "弗吉尼亚", "維吉尼亞", "华盛顿", "華盛頓"],
    en: ["ashburn", "virginia", "washington"],
    codes: ["IAD"],
  },
  {
    place: { city: "Miami", country: "United States", countryCode: "US", latitude: 25.7617, longitude: -80.1918, timezone: "America/New_York", confidence: "city" },
    zh: ["迈阿密", "邁阿密"],
    en: ["miami"],
    codes: ["MIA"],
  },
  {
    place: { city: "Atlanta", country: "United States", countryCode: "US", latitude: 33.749, longitude: -84.388, timezone: "America/New_York", confidence: "city" },
    zh: ["亚特兰大", "亞特蘭大"],
    en: ["atlanta"],
    codes: ["ATL"],
  },
  {
    place: { city: "Boston", country: "United States", countryCode: "US", latitude: 42.3601, longitude: -71.0589, timezone: "America/New_York", confidence: "city" },
    zh: ["波士顿", "波士頓"],
    en: ["boston"],
    codes: ["BOS"],
  },
  {
    place: { city: "Honolulu", country: "United States", countryCode: "US", latitude: 21.3069, longitude: -157.8583, timezone: "Pacific/Honolulu", confidence: "city" },
    zh: ["夏威夷", "檀香山"],
    en: ["honolulu", "hawaii"],
    codes: ["HNL"],
  },

  // Japan
  {
    place: { city: "Tokyo", country: "Japan", countryCode: "JP", latitude: 35.6762, longitude: 139.6503, timezone: "Asia/Tokyo", confidence: "city" },
    zh: ["东京", "東京"],
    en: ["tokyo"],
    codes: ["NRT", "HND", "TYO"],
  },
  {
    place: { city: "Osaka", country: "Japan", countryCode: "JP", latitude: 34.6937, longitude: 135.5023, timezone: "Asia/Tokyo", confidence: "city" },
    zh: ["大阪"],
    en: ["osaka"],
    codes: ["KIX", "OSA"],
  },

  // Greater China & East Asia
  {
    place: { city: "Hong Kong", country: "Hong Kong", countryCode: "HK", latitude: 22.3193, longitude: 114.1694, timezone: "Asia/Hong_Kong", confidence: "city" },
    zh: ["香港"],
    en: ["hong kong", "hongkong"],
    codes: ["HKG"],
  },
  {
    place: { city: "Macau", country: "Macau", countryCode: "MO", latitude: 22.1987, longitude: 113.5439, timezone: "Asia/Macau", confidence: "city" },
    zh: ["澳门", "澳門"],
    en: ["macau", "macao"],
    codes: ["MFM"],
  },
  {
    place: { city: "Taipei", country: "Taiwan", countryCode: "TW", latitude: 25.033, longitude: 121.5654, timezone: "Asia/Taipei", confidence: "city" },
    zh: ["台北", "臺北", "台湾", "台灣", "彰化", "高雄", "台中"],
    en: ["taipei", "taiwan"],
    codes: ["TPE", "KHH"],
  },
  {
    place: { city: "Singapore", country: "Singapore", countryCode: "SG", latitude: 1.3521, longitude: 103.8198, timezone: "Asia/Singapore", confidence: "city" },
    zh: ["新加坡", "狮城", "獅城"],
    en: ["singapore"],
    codes: ["SGP", "SIN"],
  },
  {
    place: { city: "Seoul", country: "South Korea", countryCode: "KR", latitude: 37.5665, longitude: 126.978, timezone: "Asia/Seoul", confidence: "city" },
    zh: ["首尔", "首爾", "韩国", "韓國", "春川", "仁川"],
    en: ["seoul", "korea"],
    codes: ["ICN", "SEL"],
  },

  // Europe
  {
    place: { city: "London", country: "United Kingdom", countryCode: "GB", latitude: 51.5074, longitude: -0.1278, timezone: "Europe/London", confidence: "city" },
    zh: ["伦敦", "倫敦", "英国", "英國"],
    en: ["london", "manchester"],
    codes: ["LHR"],
  },
  {
    place: { city: "Frankfurt", country: "Germany", countryCode: "DE", latitude: 50.1109, longitude: 8.6821, timezone: "Europe/Berlin", confidence: "city" },
    zh: ["法兰克福", "法蘭克福", "柏林", "慕尼黑", "德国", "德國"],
    en: ["frankfurt", "berlin", "munich"],
    codes: ["FRA"],
  },
  {
    place: { city: "Amsterdam", country: "Netherlands", countryCode: "NL", latitude: 52.3676, longitude: 4.9041, timezone: "Europe/Amsterdam", confidence: "city" },
    zh: ["阿姆斯特丹", "荷兰", "荷蘭"],
    en: ["amsterdam", "netherlands", "holland"],
    codes: ["AMS"],
  },
  {
    place: { city: "Paris", country: "France", countryCode: "FR", latitude: 48.8566, longitude: 2.3522, timezone: "Europe/Paris", confidence: "city" },
    zh: ["巴黎", "马赛", "法国", "法國"],
    en: ["paris", "marseille", "france"],
    codes: ["CDG"],
  },
  {
    place: { city: "Zurich", country: "Switzerland", countryCode: "CH", latitude: 47.3769, longitude: 8.5417, timezone: "Europe/Zurich", confidence: "city" },
    zh: ["苏黎世", "蘇黎世", "瑞士"],
    en: ["zurich", "geneva", "switzerland"],
    codes: ["ZRH"],
  },
  {
    place: { city: "Stockholm", country: "Sweden", countryCode: "SE", latitude: 59.3293, longitude: 18.0686, timezone: "Europe/Stockholm", confidence: "city" },
    zh: ["斯德哥尔摩", "瑞典"],
    en: ["stockholm", "sweden"],
    codes: ["ARN"],
  },
  {
    place: { city: "Dublin", country: "Ireland", countryCode: "IE", latitude: 53.3498, longitude: -6.2603, timezone: "Europe/Dublin", confidence: "city" },
    zh: ["都柏林", "爱尔兰", "愛爾蘭"],
    en: ["dublin", "ireland"],
    codes: ["DUB"],
  },
  {
    place: { city: "Milan", country: "Italy", countryCode: "IT", latitude: 45.4642, longitude: 9.19, timezone: "Europe/Rome", confidence: "city" },
    zh: ["米兰", "米蘭", "罗马", "意大利", "義大利"],
    en: ["milan", "rome", "italy"],
    codes: ["MXP"],
  },
  {
    place: { city: "Madrid", country: "Spain", countryCode: "ES", latitude: 40.4168, longitude: -3.7038, timezone: "Europe/Madrid", confidence: "city" },
    zh: ["马德里", "巴塞罗那", "西班牙"],
    en: ["madrid", "barcelona", "spain"],
    codes: ["MAD"],
  },
  {
    place: { city: "Warsaw", country: "Poland", countryCode: "PL", latitude: 52.2297, longitude: 21.0122, timezone: "Europe/Warsaw", confidence: "city" },
    zh: ["华沙", "華沙", "波兰", "波蘭"],
    en: ["warsaw", "poland"],
    codes: ["WAW"],
  },
  {
    place: { city: "Helsinki", country: "Finland", countryCode: "FI", latitude: 60.1699, longitude: 24.9384, timezone: "Europe/Helsinki", confidence: "city" },
    zh: ["赫尔辛基", "芬兰", "芬蘭"],
    en: ["helsinki", "finland"],
    codes: ["HEL"],
  },
  {
    place: { city: "Vienna", country: "Austria", countryCode: "AT", latitude: 48.2082, longitude: 16.3738, timezone: "Europe/Vienna", confidence: "city" },
    zh: ["维也纳", "奥地利", "奧地利"],
    en: ["vienna", "austria"],
    codes: ["VIE"],
  },
  {
    place: { city: "Istanbul", country: "Turkey", countryCode: "TR", latitude: 41.0082, longitude: 28.9784, timezone: "Europe/Istanbul", confidence: "city" },
    zh: ["伊斯坦布尔", "土耳其"],
    en: ["istanbul", "turkey", "turkiye"],
    codes: ["IST"],
  },
  {
    place: { city: "Moscow", country: "Russia", countryCode: "RU", latitude: 55.7558, longitude: 37.6173, timezone: "Europe/Moscow", confidence: "city" },
    zh: ["莫斯科", "圣彼得堡"],
    en: ["moscow"],
    codes: ["SVO"],
  },

  // Canada & Oceania
  {
    place: { city: "Vancouver", country: "Canada", countryCode: "CA", latitude: 49.2827, longitude: -123.1207, timezone: "America/Vancouver", confidence: "city" },
    zh: ["温哥华", "溫哥華"],
    en: ["vancouver"],
    codes: ["YVR"],
  },
  {
    place: { city: "Toronto", country: "Canada", countryCode: "CA", latitude: 43.6532, longitude: -79.3832, timezone: "America/Toronto", confidence: "city" },
    zh: ["多伦多", "多倫多", "蒙特利尔", "蒙特婁"],
    en: ["toronto", "montreal"],
    codes: ["YYZ", "YUL"],
  },
  {
    place: { city: "Sydney", country: "Australia", countryCode: "AU", latitude: -33.8688, longitude: 151.2093, timezone: "Australia/Sydney", confidence: "city" },
    zh: ["悉尼", "雪梨", "墨尔本", "墨爾本"],
    en: ["sydney", "melbourne"],
    codes: ["SYD", "MEL"],
  },
  {
    place: { city: "Perth", country: "Australia", countryCode: "AU", latitude: -31.9505, longitude: 115.8605, timezone: "Australia/Perth", confidence: "city" },
    zh: ["珀斯"],
    en: ["perth"],
    codes: ["PER"],
  },
  {
    place: { city: "Auckland", country: "New Zealand", countryCode: "NZ", latitude: -36.8485, longitude: 174.7633, timezone: "Pacific/Auckland", confidence: "city" },
    zh: ["奥克兰", "新西兰", "紐西蘭"],
    en: ["auckland", "new zealand"],
    codes: ["AKL"],
  },

  // South / SE Asia, Middle East, LatAm
  {
    place: { city: "Mumbai", country: "India", countryCode: "IN", latitude: 19.076, longitude: 72.8777, timezone: "Asia/Kolkata", confidence: "city" },
    zh: ["孟买", "班加罗尔", "新德里", "印度"],
    en: ["mumbai", "bangalore", "delhi", "india"],
    codes: ["BOM"],
  },
  {
    place: { city: "Kuala Lumpur", country: "Malaysia", countryCode: "MY", latitude: 3.139, longitude: 101.6869, timezone: "Asia/Kuala_Lumpur", confidence: "city" },
    zh: ["吉隆坡", "马来西亚", "馬來西亞", "马来"],
    en: ["kuala lumpur", "malaysia"],
    codes: ["KUL"],
  },
  {
    place: { city: "Bangkok", country: "Thailand", countryCode: "TH", latitude: 13.7563, longitude: 100.5018, timezone: "Asia/Bangkok", confidence: "city" },
    zh: ["曼谷", "泰国", "泰國"],
    en: ["bangkok", "thailand"],
    codes: ["BKK"],
  },
  {
    place: { city: "Ho Chi Minh City", country: "Vietnam", countryCode: "VN", latitude: 10.8231, longitude: 106.6297, timezone: "Asia/Ho_Chi_Minh", confidence: "city" },
    zh: ["胡志明", "河内", "越南"],
    en: ["ho chi minh", "hanoi", "vietnam"],
    codes: ["SGN"],
  },
  {
    place: { city: "Manila", country: "Philippines", countryCode: "PH", latitude: 14.5995, longitude: 120.9842, timezone: "Asia/Manila", confidence: "city" },
    zh: ["马尼拉", "菲律宾", "菲律賓"],
    en: ["manila", "philippines"],
    codes: ["MNL"],
  },
  {
    place: { city: "Jakarta", country: "Indonesia", countryCode: "ID", latitude: -6.2088, longitude: 106.8456, timezone: "Asia/Jakarta", confidence: "city" },
    zh: ["雅加达", "印尼", "印度尼西亚"],
    en: ["jakarta", "indonesia"],
    codes: ["CGK"],
  },
  {
    place: { city: "Dubai", country: "United Arab Emirates", countryCode: "AE", latitude: 25.2048, longitude: 55.2708, timezone: "Asia/Dubai", confidence: "city" },
    zh: ["迪拜", "杜拜", "阿联酋", "阿聯酋"],
    en: ["dubai", "uae"],
    codes: ["DXB"],
  },
  {
    place: { city: "Sao Paulo", country: "Brazil", countryCode: "BR", latitude: -23.5505, longitude: -46.6333, timezone: "America/Sao_Paulo", confidence: "city" },
    zh: ["圣保罗", "聖保羅", "巴西"],
    en: ["sao paulo", "brazil"],
    codes: ["GRU"],
  },
  {
    place: { city: "Buenos Aires", country: "Argentina", countryCode: "AR", latitude: -34.6037, longitude: -58.3816, timezone: "America/Argentina/Buenos_Aires", confidence: "city" },
    zh: ["布宜诺斯艾利斯", "阿根廷"],
    en: ["buenos aires", "argentina"],
    codes: ["EZE"],
  },
  {
    place: { city: "Mexico City", country: "Mexico", countryCode: "MX", latitude: 19.4326, longitude: -99.1332, timezone: "America/Mexico_City", confidence: "city" },
    zh: ["墨西哥城", "墨西哥"],
    en: ["mexico"],
    codes: ["MEX"],
  },
  {
    place: { city: "Johannesburg", country: "South Africa", countryCode: "ZA", latitude: -26.2041, longitude: 28.0473, timezone: "Africa/Johannesburg", confidence: "city" },
    zh: ["约翰内斯堡", "南非"],
    en: ["johannesburg", "south africa"],
    codes: ["JNB"],
  },
];

// ── Country-level dictionary (keyed by ISO 3166-1 alpha-2) ───────────────────

const COUNTRY_PLACES: Record<string, GeoPlace> = {
  HK: { city: "Hong Kong", country: "Hong Kong", countryCode: "HK", latitude: 22.3193, longitude: 114.1694, timezone: "Asia/Hong_Kong", confidence: "city" },
  MO: { city: "Macau", country: "Macau", countryCode: "MO", latitude: 22.1987, longitude: 113.5439, timezone: "Asia/Macau", confidence: "city" },
  TW: { city: "Taipei", country: "Taiwan", countryCode: "TW", latitude: 25.033, longitude: 121.5654, timezone: "Asia/Taipei", confidence: "country" },
  SG: { city: "Singapore", country: "Singapore", countryCode: "SG", latitude: 1.3521, longitude: 103.8198, timezone: "Asia/Singapore", confidence: "city" },
  JP: { city: "Tokyo", country: "Japan", countryCode: "JP", latitude: 35.6762, longitude: 139.6503, timezone: "Asia/Tokyo", confidence: "country" },
  KR: { city: "Seoul", country: "South Korea", countryCode: "KR", latitude: 37.5665, longitude: 126.978, timezone: "Asia/Seoul", confidence: "country" },
  US: { city: "Los Angeles", country: "United States", countryCode: "US", latitude: 34.0522, longitude: -118.2437, timezone: "America/Los_Angeles", confidence: "country" },
  CA: { city: "Toronto", country: "Canada", countryCode: "CA", latitude: 43.6532, longitude: -79.3832, timezone: "America/Toronto", confidence: "country" },
  GB: { city: "London", country: "United Kingdom", countryCode: "GB", latitude: 51.5074, longitude: -0.1278, timezone: "Europe/London", confidence: "country" },
  DE: { city: "Frankfurt", country: "Germany", countryCode: "DE", latitude: 50.1109, longitude: 8.6821, timezone: "Europe/Berlin", confidence: "country" },
  NL: { city: "Amsterdam", country: "Netherlands", countryCode: "NL", latitude: 52.3676, longitude: 4.9041, timezone: "Europe/Amsterdam", confidence: "country" },
  FR: { city: "Paris", country: "France", countryCode: "FR", latitude: 48.8566, longitude: 2.3522, timezone: "Europe/Paris", confidence: "country" },
  CH: { city: "Zurich", country: "Switzerland", countryCode: "CH", latitude: 47.3769, longitude: 8.5417, timezone: "Europe/Zurich", confidence: "country" },
  SE: { city: "Stockholm", country: "Sweden", countryCode: "SE", latitude: 59.3293, longitude: 18.0686, timezone: "Europe/Stockholm", confidence: "country" },
  NO: { city: "Oslo", country: "Norway", countryCode: "NO", latitude: 59.9139, longitude: 10.7522, timezone: "Europe/Oslo", confidence: "country" },
  DK: { city: "Copenhagen", country: "Denmark", countryCode: "DK", latitude: 55.6761, longitude: 12.5683, timezone: "Europe/Copenhagen", confidence: "country" },
  FI: { city: "Helsinki", country: "Finland", countryCode: "FI", latitude: 60.1699, longitude: 24.9384, timezone: "Europe/Helsinki", confidence: "country" },
  IE: { city: "Dublin", country: "Ireland", countryCode: "IE", latitude: 53.3498, longitude: -6.2603, timezone: "Europe/Dublin", confidence: "country" },
  IT: { city: "Milan", country: "Italy", countryCode: "IT", latitude: 45.4642, longitude: 9.19, timezone: "Europe/Rome", confidence: "country" },
  ES: { city: "Madrid", country: "Spain", countryCode: "ES", latitude: 40.4168, longitude: -3.7038, timezone: "Europe/Madrid", confidence: "country" },
  PT: { city: "Lisbon", country: "Portugal", countryCode: "PT", latitude: 38.7223, longitude: -9.1393, timezone: "Europe/Lisbon", confidence: "country" },
  PL: { city: "Warsaw", country: "Poland", countryCode: "PL", latitude: 52.2297, longitude: 21.0122, timezone: "Europe/Warsaw", confidence: "country" },
  AT: { city: "Vienna", country: "Austria", countryCode: "AT", latitude: 48.2082, longitude: 16.3738, timezone: "Europe/Vienna", confidence: "country" },
  BE: { city: "Brussels", country: "Belgium", countryCode: "BE", latitude: 50.8503, longitude: 4.3517, timezone: "Europe/Brussels", confidence: "country" },
  CZ: { city: "Prague", country: "Czechia", countryCode: "CZ", latitude: 50.0755, longitude: 14.4378, timezone: "Europe/Prague", confidence: "country" },
  RO: { city: "Bucharest", country: "Romania", countryCode: "RO", latitude: 44.4268, longitude: 26.1025, timezone: "Europe/Bucharest", confidence: "country" },
  HU: { city: "Budapest", country: "Hungary", countryCode: "HU", latitude: 47.4979, longitude: 19.0402, timezone: "Europe/Budapest", confidence: "country" },
  GR: { city: "Athens", country: "Greece", countryCode: "GR", latitude: 37.9838, longitude: 23.7275, timezone: "Europe/Athens", confidence: "country" },
  TR: { city: "Istanbul", country: "Turkey", countryCode: "TR", latitude: 41.0082, longitude: 28.9784, timezone: "Europe/Istanbul", confidence: "country" },
  RU: { city: "Moscow", country: "Russia", countryCode: "RU", latitude: 55.7558, longitude: 37.6173, timezone: "Europe/Moscow", confidence: "country" },
  UA: { city: "Kyiv", country: "Ukraine", countryCode: "UA", latitude: 50.4501, longitude: 30.5234, timezone: "Europe/Kyiv", confidence: "country" },
  AU: { city: "Sydney", country: "Australia", countryCode: "AU", latitude: -33.8688, longitude: 151.2093, timezone: "Australia/Sydney", confidence: "country" },
  NZ: { city: "Auckland", country: "New Zealand", countryCode: "NZ", latitude: -36.8485, longitude: 174.7633, timezone: "Pacific/Auckland", confidence: "country" },
  IN: { city: "Mumbai", country: "India", countryCode: "IN", latitude: 19.076, longitude: 72.8777, timezone: "Asia/Kolkata", confidence: "country" },
  MY: { city: "Kuala Lumpur", country: "Malaysia", countryCode: "MY", latitude: 3.139, longitude: 101.6869, timezone: "Asia/Kuala_Lumpur", confidence: "country" },
  TH: { city: "Bangkok", country: "Thailand", countryCode: "TH", latitude: 13.7563, longitude: 100.5018, timezone: "Asia/Bangkok", confidence: "country" },
  VN: { city: "Ho Chi Minh City", country: "Vietnam", countryCode: "VN", latitude: 10.8231, longitude: 106.6297, timezone: "Asia/Ho_Chi_Minh", confidence: "country" },
  PH: { city: "Manila", country: "Philippines", countryCode: "PH", latitude: 14.5995, longitude: 120.9842, timezone: "Asia/Manila", confidence: "country" },
  ID: { city: "Jakarta", country: "Indonesia", countryCode: "ID", latitude: -6.2088, longitude: 106.8456, timezone: "Asia/Jakarta", confidence: "country" },
  AE: { city: "Dubai", country: "United Arab Emirates", countryCode: "AE", latitude: 25.2048, longitude: 55.2708, timezone: "Asia/Dubai", confidence: "country" },
  IL: { city: "Tel Aviv", country: "Israel", countryCode: "IL", latitude: 32.0853, longitude: 34.7818, timezone: "Asia/Jerusalem", confidence: "country" },
  SA: { city: "Riyadh", country: "Saudi Arabia", countryCode: "SA", latitude: 24.7136, longitude: 46.6753, timezone: "Asia/Riyadh", confidence: "country" },
  BR: { city: "Sao Paulo", country: "Brazil", countryCode: "BR", latitude: -23.5505, longitude: -46.6333, timezone: "America/Sao_Paulo", confidence: "country" },
  AR: { city: "Buenos Aires", country: "Argentina", countryCode: "AR", latitude: -34.6037, longitude: -58.3816, timezone: "America/Argentina/Buenos_Aires", confidence: "country" },
  CL: { city: "Santiago", country: "Chile", countryCode: "CL", latitude: -33.4489, longitude: -70.6693, timezone: "America/Santiago", confidence: "country" },
  MX: { city: "Mexico City", country: "Mexico", countryCode: "MX", latitude: 19.4326, longitude: -99.1332, timezone: "America/Mexico_City", confidence: "country" },
  CO: { city: "Bogota", country: "Colombia", countryCode: "CO", latitude: 4.711, longitude: -74.0721, timezone: "America/Bogota", confidence: "country" },
  ZA: { city: "Johannesburg", country: "South Africa", countryCode: "ZA", latitude: -26.2041, longitude: 28.0473, timezone: "Africa/Johannesburg", confidence: "country" },
  NG: { city: "Lagos", country: "Nigeria", countryCode: "NG", latitude: 6.5244, longitude: 3.3792, timezone: "Africa/Lagos", confidence: "country" },
  EG: { city: "Cairo", country: "Egypt", countryCode: "EG", latitude: 30.0444, longitude: 31.2357, timezone: "Africa/Cairo", confidence: "country" },
  PK: { city: "Karachi", country: "Pakistan", countryCode: "PK", latitude: 24.8607, longitude: 67.0011, timezone: "Asia/Karachi", confidence: "country" },
  KZ: { city: "Almaty", country: "Kazakhstan", countryCode: "KZ", latitude: 43.222, longitude: 76.8512, timezone: "Asia/Almaty", confidence: "country" },
  CN: { city: "Shanghai", country: "China", countryCode: "CN", latitude: 31.2304, longitude: 121.4737, timezone: "Asia/Shanghai", confidence: "country" },
};

/**
 * Chinese IEPL/IPLC/IX transit route pairs: [OriginInChina][ExitDestination].
 * E.g. "沪日" (Shanghai -> Japan) MUST map to JP, never CN/Shanghai!
 */
const TRANSIT_DEST_MAP: Record<string, string> = {
  港: "HK",
  日: "JP",
  美: "US",
  新: "SG",
  坡: "SG",
  台: "TW",
  臺: "TW",
  韩: "KR",
  韓: "KR",
  英: "GB",
  德: "DE",
  法: "FR",
  荷: "NL",
  澳: "AU",
  加: "CA",
  俄: "RU",
  印: "IN",
  土: "TR",
  马: "MY",
  泰: "TH",
  越: "VN",
};

const TRANSIT_REGEX = /[沪滬深广廣粤粵京苏蘇杭厦廈莞豫川渝鄂浙闽閩]([港日美新坡台臺韩韓英德法荷澳加俄印土马泰越])/;

const COUNTRY_NAME_PATTERNS: Array<{ code: string; zh?: string[]; en?: string[]; codes?: string[] }> = [
  { code: "US", zh: ["美国", "美國", "美家宽", "美国家宽", "美原生"], en: ["united states", "usa", "america"], codes: ["US"] },
  { code: "JP", zh: ["日本"], en: ["japan"], codes: ["JP"] },
  { code: "HK", zh: ["香港"], en: ["hong kong", "hongkong"], codes: ["HK"] },
  { code: "SG", zh: ["新加坡", "狮城"], en: ["singapore"], codes: ["SG"] },
  { code: "TW", zh: ["台湾", "台灣"], en: ["taiwan"], codes: ["TW"] },
  { code: "KR", zh: ["韩国", "韓國"], en: ["south korea", "korea"], codes: ["KR"] },
  // Note: intentionally omit "GB" from uppercase ASCII codes because "GB" commonly
  // denotes Gigabytes (e.g. "500 GB remaining" / "10x per GB") in Clash subscriptions.
  // UK flag emoji 🇬🇧, "UK", "United Kingdom", "Britain", "London", and "英国" all map to GB.
  { code: "GB", zh: ["英国", "英國"], en: ["united kingdom", "britain"], codes: ["UK"] },
  { code: "DE", zh: ["德国", "德國"], en: ["germany"], codes: ["DE"] },
  { code: "NL", zh: ["荷兰", "荷蘭"], en: ["netherlands"], codes: ["NL"] },
  { code: "FR", zh: ["法国", "法國"], en: ["france"], codes: ["FR"] },
  { code: "CA", zh: ["加拿大"], en: ["canada"], codes: ["CA"] },
  { code: "AU", zh: ["澳大利亚", "澳洲", "澳大利亞"], en: ["australia"], codes: ["AU"] },
  { code: "RU", zh: ["俄罗斯", "俄羅斯", "俄国"], en: ["russia"], codes: ["RU"] },
  { code: "CH", zh: ["瑞士"], en: ["switzerland"], codes: ["CH"] },
  { code: "SE", zh: ["瑞典"], en: ["sweden"], codes: ["SE"] },
  { code: "NO", zh: ["挪威"], en: ["norway"], codes: ["NO"] },
  { code: "DK", zh: ["丹麦", "丹麥"], en: ["denmark"], codes: ["DK"] },
  { code: "FI", zh: ["芬兰", "芬蘭"], en: ["finland"], codes: ["FI"] },
  { code: "IE", zh: ["爱尔兰", "愛爾蘭"], en: ["ireland"], codes: ["IE"] },
  { code: "IT", zh: ["意大利", "義大利"], en: ["italy"], codes: ["IT"] },
  { code: "ES", zh: ["西班牙"], en: ["spain"], codes: ["ES"] },
  { code: "PT", zh: ["葡萄牙"], en: ["portugal"], codes: ["PT"] },
  { code: "PL", zh: ["波兰", "波蘭"], en: ["poland"], codes: ["PL"] },
  { code: "AT", zh: ["奥地利", "奧地利"], en: ["austria"], codes: ["AT"] },
  { code: "BE", zh: ["比利时", "比利時"], en: ["belgium"], codes: ["BE"] },
  { code: "CZ", zh: ["捷克"], en: ["czech", "czechia"], codes: ["CZ"] },
  { code: "RO", zh: ["罗马尼亚"], en: ["romania"], codes: ["RO"] },
  { code: "HU", zh: ["匈牙利"], en: ["hungary"], codes: ["HU"] },
  { code: "GR", zh: ["希腊", "希臘"], en: ["greece"], codes: ["GR"] },
  { code: "TR", zh: ["土耳其"], en: ["turkey", "turkiye"], codes: ["TR"] },
  { code: "UA", zh: ["乌克兰", "烏克蘭"], en: ["ukraine"], codes: ["UA"] },
  { code: "IN", zh: ["印度"], en: ["india"], codes: ["IN"] },
  { code: "MY", zh: ["马来西亚", "馬來西亞"], en: ["malaysia"], codes: ["MY"] },
  { code: "TH", zh: ["泰国", "泰國"], en: ["thailand"], codes: ["TH"] },
  { code: "VN", zh: ["越南"], en: ["vietnam"], codes: ["VN"] },
  { code: "PH", zh: ["菲律宾", "菲律賓"], en: ["philippines"], codes: ["PH"] },
  { code: "ID", zh: ["印尼", "印度尼西亚"], en: ["indonesia"], codes: ["ID"] },
  { code: "AE", zh: ["阿联酋", "阿聯酋", "迪拜"], en: ["uae", "emirates"], codes: ["AE"] },
  { code: "IL", zh: ["以色列"], en: ["israel"], codes: ["IL"] },
  { code: "SA", zh: ["沙特"], en: ["saudi"], codes: ["SA"] },
  { code: "BR", zh: ["巴西"], en: ["brazil"], codes: ["BR"] },
  { code: "AR", zh: ["阿根廷"], en: ["argentina"], codes: ["AR"] },
  { code: "CL", zh: ["智利"], en: ["chile"], codes: ["CL"] },
  { code: "MX", zh: ["墨西哥"], en: ["mexico"], codes: ["MX"] },
  { code: "CO", zh: ["哥伦比亚"], en: ["colombia"], codes: ["CO"] },
  { code: "ZA", zh: ["南非"], en: ["south africa"], codes: ["ZA"] },
  { code: "NG", zh: ["尼日利亚", "奈及利亞"], en: ["nigeria"], codes: ["NG"] },
  { code: "EG", zh: ["埃及"], en: ["egypt"], codes: ["EG"] },
  { code: "PK", zh: ["巴基斯坦"], en: ["pakistan"], codes: ["PK"] },
  { code: "KZ", zh: ["哈萨克斯坦"], en: ["kazakhstan"], codes: ["KZ"] },
  { code: "NZ", zh: ["新西兰", "紐西蘭"], en: ["new zealand"], codes: ["NZ"] },
  { code: "MO", zh: ["澳门", "澳門"], en: ["macau", "macao"], codes: ["MO"] },
];

/**
 * Extract ISO alpha-2 country code from regional indicator flag emojis (e.g. 🇺🇸 -> "US").
 * Note: Returns the LAST flag if a node name shows a transit arrow like 🇨🇳→🇯🇵.
 */
export function extractFlagCountryCode(text: string): string | null {
  const matches = [...text.matchAll(/[\u{1F1E6}-\u{1F1FF}]{2}/gu)];
  if (matches.length === 0) return null;
  const last = matches[matches.length - 1][0];
  const cp1 = last.codePointAt(0);
  const cp2 = last.codePointAt(2);
  if (cp1 === undefined || cp2 === undefined) return null;
  const c1 = String.fromCharCode(65 + (cp1 - 0x1f1e6));
  const c2 = String.fromCharCode(65 + (cp2 - 0x1f1e6));
  return `${c1}${c2}`;
}

/** Match an ASCII token with non-letter boundaries (case-insensitive for full names). */
function matchesAsciiToken(lowerText: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[^a-z])${escaped}(?:$|[^a-z])`, "i");
  return re.test(lowerText);
}

/** Match an UPPERCASE IATA/ISO code strictly case-sensitively on raw text (so "per" / "no" / "in" never misfire). */
function matchesUppercaseCode(rawText: string, code: string): boolean {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[^A-Za-z])${escaped}(?:$|[^A-Za-z])`);
  return re.test(rawText);
}

function buildEntry(nodeName: string, place: GeoPlace, nowMs: number): NodeLocationEntry {
  const location: Location = {
    latitude: place.latitude,
    longitude: place.longitude,
    accuracy: DEFAULT_ACCURACY_M,
  };
  const timezone = computeTimezoneFromIana(place.timezone);
  const locationName: LocationName = {
    city: place.city,
    country: place.country,
    displayName: place.city === place.country ? place.city : `${place.city}, ${place.country}`,
  };
  return {
    nodeName,
    location,
    timezone,
    locationName,
    source: "inferred",
    confidence: place.confidence,
    countryCode: place.countryCode,
    multiTimezoneCountry:
      place.confidence === "country" && MULTI_TIMEZONE_COUNTRIES.has(place.countryCode),
    updatedAt: nowMs,
  };
}

/**
 * Infer geographic coordinates and IANA timezone from a proxy node name
 * (and optional fallback policy group name, e.g. "Japan" or "United States").
 *
 * Resolution priority:
 *   1. City-level match in `nodeName` (most accurate, solves multi-timezone countries)
 *   2. Chinese transit pair in `nodeName` (e.g. "沪日" -> JP, avoids false CN entry match)
 *   3. Flag emoji in `nodeName` (e.g. 🇺🇸 -> US)
 *   4. Country name / code in `nodeName`
 *   5. Same cascade against optional `fallbackGroupName`
 */
export function inferNodeLocation(
  nodeName: string,
  fallbackGroupName?: string,
  nowMs = Date.now()
): NodeLocationEntry | null {
  const place = parsePlaceFromLabel(nodeName) ?? (fallbackGroupName ? parsePlaceFromLabel(fallbackGroupName) : null);
  if (!place) return null;
  return buildEntry(nodeName, place, nowMs);
}

function parsePlaceFromLabel(raw: string): GeoPlace | null {
  const text = raw.trim();
  if (!text) return null;
  const lower = text.toLowerCase();

  // 1. Exact city matches (highest precision)
  for (const item of CITY_PATTERNS) {
    if (item.zh?.some((kw) => text.includes(kw))) {
      return item.place;
    }
    if (item.en?.some((kw) => matchesAsciiToken(lower, kw))) {
      return item.place;
    }
    if (item.codes?.some((code) => matchesUppercaseCode(text, code))) {
      return item.place;
    }
  }

  // 2. Chinese transit pair (e.g. "沪日IX-T" -> JP, "深港" -> HK)
  const transitMatch = text.match(TRANSIT_REGEX);
  if (transitMatch) {
    const code = TRANSIT_DEST_MAP[transitMatch[1]];
    if (code && COUNTRY_PLACES[code]) {
      return COUNTRY_PLACES[code];
    }
  }

  // 3. Regional flag emoji (use the last flag for transit labels like 🇨🇳→🇯🇵)
  const flagCode = extractFlagCountryCode(text);
  if (flagCode && COUNTRY_PLACES[flagCode]) {
    return COUNTRY_PLACES[flagCode];
  }

  // 4. Country name / uppercase ISO 2-letter code
  for (const item of COUNTRY_NAME_PATTERNS) {
    if (item.zh?.some((kw) => text.includes(kw))) {
      return COUNTRY_PLACES[item.code] ?? null;
    }
  }
  for (const item of COUNTRY_NAME_PATTERNS) {
    if (item.en?.some((kw) => matchesAsciiToken(lower, kw))) {
      return COUNTRY_PLACES[item.code] ?? null;
    }
  }
  for (const item of COUNTRY_NAME_PATTERNS) {
    if (item.codes?.some((code) => matchesUppercaseCode(text, code))) {
      return COUNTRY_PLACES[item.code] ?? null;
    }
  }

  return null;
}

/**
 * Look up a canonical GeoPlace by ISO country code (used when GeoIP returns a country code).
 */
export function countryCodeToTimezoneMultiFlag(countryCode: string | undefined): boolean {
  return !!countryCode && MULTI_TIMEZONE_COUNTRIES.has(countryCode.toUpperCase());
}
