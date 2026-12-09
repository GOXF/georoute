/**
 * SpeechSynthesis voice list filtering (anti-locale-leak override).
 *
 * `speechSynthesis.getVoices()` normally exposes OS-installed TTS voices such
 * as "Microsoft Huihui - Chinese (Simplified, PRC) (zh-CN)", which directly
 * contradicts a spoofed Reported Language like `en-US` or `ja-JP`.
 *
 * Design rule: we NEVER synthesize fake SpeechSynthesisVoice objects (which
 * fail `instanceof SpeechSynthesisVoice` and WebIDL brand checks). Instead,
 * when spoofing + Reported Language + voice filtering are active, we filter
 * the engine's real native voice list down to voices matching the spoofed
 * language via `filterVoicesForLocale`.
 */

import { spoofingEnabled, localeData } from "./state";
import { installOverride } from "./function-masking";
import { seedFromBootstrap } from "./bootstrap";
import { filterVoicesForLocale } from "@/shared/locale/speech-voices";
import { createLogger } from "@/shared/utils/debug-logger";

export { filterVoicesForLocale };

const logger = createLogger("INJ");

/**
 * Install the `SpeechSynthesis.prototype.getVoices` override on a target realm
 * (top-level window or same-origin iframe).
 */
export function installSpeechOverridesOn(win: Window & typeof globalThis): void {
  try {
    const SpeechSynthCtor = (
      win as unknown as { SpeechSynthesis?: { prototype?: object } }
    ).SpeechSynthesis;
    const proto = SpeechSynthCtor?.prototype;
    if (!proto) return;

    const desc = Object.getOwnPropertyDescriptor(proto, "getVoices");
    const nativeGetVoices = desc?.value as
      | ((this: SpeechSynthesis) => SpeechSynthesisVoice[])
      | undefined;
    if (typeof nativeGetVoices !== "function") return;

    installOverride(
      proto,
      "getVoices",
      function (this: SpeechSynthesis): SpeechSynthesisVoice[] {
        // Call native first so invalid `this` throws the genuine WebIDL TypeError
        const nativeVoices = Reflect.apply(nativeGetVoices, this, []) as SpeechSynthesisVoice[];
        try {
          seedFromBootstrap();
          if (spoofingEnabled && localeData?.tag && localeData.filterVoices !== false) {
            return filterVoicesForLocale(nativeVoices, localeData.tag);
          }
        } catch (error) {
          logger.error("Error filtering speechSynthesis voices:", error);
        }
        return nativeVoices;
      },
      nativeGetVoices.length
    );
  } catch (error) {
    logger.debug("SpeechSynthesis override skipped:", error);
  }
}

/** Install the SpeechSynthesis override on the top-level realm. */
export function installSpeechOverrides(): void {
  installSpeechOverridesOn(globalThis as Window & typeof globalThis);
}
