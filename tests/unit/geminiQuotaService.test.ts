function assert(condition: boolean, message?: string) {
  if (!condition) {
    throw new Error(`Assertion failed! ${message || ""}`);
  }
}

function assertStrictEqual(actual: any, expected: any, message?: string) {
  if (actual !== expected) {
    throw new Error(`Assertion failed! Expected: ${expected}, Got: ${actual}. ${message || ""}`);
  }
}

import {
  getTodayDateString,
  getDailyGeminiUsage,
  getModelCooldownRemainingSeconds,
  isModelRateLimitedToday,
  isPerMinuteRateLimitError,
  markModelRateLimited,
  parseRpmCooldownMs,
  recordModelSuccess,
  getAvailableGeminiModels,
  getActiveGeminiModelInfo,
  resetDailyGeminiUsage,
  isRateLimitError,
  GEMINI_FALLBACK_MODELS,
  GEMINI_MODEL_METADATA,
  GEMINI_TTS_FALLBACK_MODELS,
  HIGH_QUOTA_BACKGROUND_MODELS,
  GEMINI_USAGE_STORAGE_KEY,
} from "../../src/infrastructure/ai/geminiQuotaService";
import AsyncStorage from "@react-native-async-storage/async-storage";

async function runGeminiQuotaTests() {
  console.log("Running geminiQuotaService unit tests...\n");

  const day1 = new Date("2026-10-29T10:00:00Z");
  const day2 = new Date("2026-10-30T10:00:00Z");

  await AsyncStorage.removeItem(GEMINI_USAGE_STORAGE_KEY);

  // Test 1: getTodayDateString produces YYYY-MM-DD
  {
    const str = getTodayDateString(day1);
    assertStrictEqual(str, "2026-10-29", "Test 1: Date formatting failed");
    console.log("✓ Test 1: Date formatting passed");
  }

  // Test 2: getDailyGeminiUsage initializes fresh structure
  {
    const usage = await getDailyGeminiUsage(day1);
    assertStrictEqual(usage.date, "2026-10-29", "Test 2: Date mismatch");
    assertStrictEqual(Object.keys(usage.models).length, 0, "Test 2: Expected empty models");
    console.log("✓ Test 2: Fresh daily usage initialization passed");
  }

  // Test 3: recordModelSuccess tracks counts
  {
    await recordModelSuccess("gemini-3.6-flash", day1);
    await recordModelSuccess("gemini-3.6-flash", day1);

    const usage = await getDailyGeminiUsage(day1);
    assertStrictEqual(usage.models["gemini-3.6-flash"].requestCount, 2, "Test 3: Count should be 2");
    assertStrictEqual(usage.models["gemini-3.6-flash"].isRateLimited, false, "Test 3: Should not be limited");
    assert(Boolean(usage.models["gemini-3.6-flash"].lastUsedAt), "Test 3: lastUsedAt should be defined");
    console.log("✓ Test 3: Request count and lastUsedAt tracking passed");
  }

  // Test 4: markModelRateLimited flags model
  {
    const wasLimited = await isModelRateLimitedToday("gemini-3.6-flash", day1);
    assertStrictEqual(wasLimited, false, "Test 4: Should not be limited yet");

    await markModelRateLimited("gemini-3.6-flash", "Quota exceeded (429)", day1);

    const isLimitedNow = await isModelRateLimitedToday("gemini-3.6-flash", day1);
    assertStrictEqual(isLimitedNow, true, "Test 4: Model should be flagged rate-limited");
    const usage = await getDailyGeminiUsage(day1);
    assertStrictEqual(usage.models["gemini-3.6-flash"].isRateLimited, true, "Test 4: flag mismatch");
    assertStrictEqual(usage.models["gemini-3.6-flash"].lastError, "Quota exceeded (429)", "Test 4: lastError mismatch");
    console.log("✓ Test 4: Rate limit flagging and error message persistence passed");
  }

  // Test 5: getAvailableGeminiModels excludes rate-limited models and promotes next lower ranked model
  {
    const after36 = await getAvailableGeminiModels("gemini-3.6-flash", day1);
    assert(!after36.includes("gemini-3.6-flash"), "Test 5: 3.6-flash must be excluded");
    assertStrictEqual(after36[0], "gemini-3-flash", "Test 5: 3-flash should be next lower ranked candidate");
    assertStrictEqual(after36[1], "gemini-3.5-flash-lite", "Test 5: 3.5-flash-lite should be 2nd lower candidate");

    // Also rate-limit 3-flash
    await markModelRateLimited("gemini-3-flash", "429", day1);
    const after3Flash = await getAvailableGeminiModels("gemini-3.6-flash", day1);
    assert(!after3Flash.includes("gemini-3.6-flash"), "Test 5: 3.6-flash excluded");
    assert(!after3Flash.includes("gemini-3-flash"), "Test 5: 3-flash excluded");
    assertStrictEqual(after3Flash[0], "gemini-3.5-flash-lite", "Test 5: 3.5-flash-lite promoted to candidate");
    console.log("✓ Test 5: Ranked fallback promotion (3.6 -> 3-flash -> 3.5-lite) passed");
  }

  // Test 6: getActiveGeminiModelInfo returns status
  {
    const info = await getActiveGeminiModelInfo("gemini-3.6-flash", day1);
    assertStrictEqual(info.activeModel, "gemini-3.5-flash-lite", "Test 6: Active model mismatch");
    assertStrictEqual(info.isFallback, true, "Test 6: Should indicate fallback");
    assert(info.rateLimitedModels.includes("gemini-3.6-flash"), "Test 6: rateLimitedModels missing 3.6");
    assert(info.rateLimitedModels.includes("gemini-3-flash"), "Test 6: rateLimitedModels missing 3-flash");
    assertStrictEqual(info.availableCount, GEMINI_FALLBACK_MODELS.length - 2, "Test 6: Count mismatch");
    console.log("✓ Test 6: getActiveGeminiModelInfo passed");
  }

  // Test 7: Automatic day change reset
  {
    // On Day 1: 3.6 is limited
    assertStrictEqual(await isModelRateLimitedToday("gemini-3.6-flash", day1), true, "Test 7: Limited on Day 1");

    // On Day 2: Day change reset!
    const day2Usage = await getDailyGeminiUsage(day2);
    assertStrictEqual(day2Usage.date, "2026-10-30", "Test 7: Day 2 date mismatch");
    assertStrictEqual(day2Usage.models["gemini-3.6-flash"], undefined, "Test 7: Model record reset");
    assertStrictEqual(await isModelRateLimitedToday("gemini-3.6-flash", day2), false, "Test 7: Not limited on Day 2");

    const availableDay2 = await getAvailableGeminiModels("gemini-3.6-flash", day2);
    assertStrictEqual(availableDay2[0], "gemini-3.6-flash", "Test 7: 3.6-flash restored to primary on Day 2");
    console.log("✓ Test 7: Next-day automatic quota reset passed");
  }

  // Test 8: Manual resetDailyGeminiUsage
  {
    await markModelRateLimited("gemini-3.6-flash", "429", day1);
    assertStrictEqual(await isModelRateLimitedToday("gemini-3.6-flash", day1), true, "Test 8: Limited");

    await resetDailyGeminiUsage(day1);
    assertStrictEqual(await isModelRateLimitedToday("gemini-3.6-flash", day1), false, "Test 8: Cleared");
    console.log("✓ Test 8: Manual resetDailyGeminiUsage passed");
  }

  // Test 9: isRateLimitError detection
  {
    assertStrictEqual(isRateLimitError(429), true, "Test 9.1: HTTP 429");
    assertStrictEqual(isRateLimitError(200, { status: "RESOURCE_EXHAUSTED" }), true, "Test 9.2: RESOURCE_EXHAUSTED");
    assertStrictEqual(isRateLimitError(500, null, "Resource has been exhausted (check quota)"), true, "Test 9.3: Quota in text");
    assertStrictEqual(isRateLimitError(400, null, "Rate limit exceeded"), true, "Test 9.4: Rate limit in text");
    assertStrictEqual(isRateLimitError(500, null, "Internal server error"), false, "Test 9.5: Normal 500");
    console.log("✓ Test 9: isRateLimitError detection passed");
  }

  // Test 10: Active model catalog (Gemini 4 Hydrogen, Gemma 4, 4x TTS fallback, 2.5-pro migration)
  {
    assert(Boolean(GEMINI_MODEL_METADATA["gemini-4-hydrogen"]), "Test 10: gemini-4-hydrogen metadata missing");
    assert(Boolean(GEMINI_MODEL_METADATA["gemma-4-31b"]), "Test 10: gemma-4-31b metadata missing");
    assertStrictEqual(GEMINI_MODEL_METADATA["gemma-4-31b"].rpd, 14400, "Test 10: gemma-4-31b RPD mismatch");
    assert(HIGH_QUOTA_BACKGROUND_MODELS.includes("gemma-4-31b"), "Test 10: background models should include gemma-4-31b");
    assert(GEMINI_TTS_FALLBACK_MODELS.length >= 4, "Test 10: expected 4+ TTS fallback models");

    const migrated = await getAvailableGeminiModels("gemini-2.5-pro", day2);
    assertStrictEqual(migrated[0], "gemini-4-hydrogen", "Test 10: deprecated gemini-2.5-pro should migrate to gemini-4-hydrogen");
    console.log("✓ Test 10: Gemini 4 Hydrogen, Gemma 4 & 4x TTS fallback catalog passed");
  }

  // Test 11: RPM / Per-Minute 429 cooldown expires after ~1 min and NEVER locks model for the whole day
  {
    await resetDailyGeminiUsage(day2);

    assertStrictEqual(
      isPerMinuteRateLimitError(
        "Quota exceeded [GenerateRequestsPerMinutePerProjectPerModel, retryDelay:32s]",
      ),
      true,
      "Test 11.1: PerMinute quotaId + retryDelay must be detected as RPM",
    );
    assertStrictEqual(
      isPerMinuteRateLimitError("Please retry in 28.4s."),
      true,
      "Test 11.2: 'Please retry in Xs' must be detected as RPM",
    );
    assertStrictEqual(
      isPerMinuteRateLimitError(
        "Quota exceeded [GenerateRequestsPerDayPerProjectPerModel]",
      ),
      false,
      "Test 11.3: PerDay quotaId must be treated as daily RPD, not RPM",
    );
    assertStrictEqual(
      parseRpmCooldownMs("Quota exceeded [retryDelay:32s]"),
      35_000,
      "Test 11.4: retryDelay:32s should add 3s safety buffer -> 35s",
    );

    // Mark gemini-helium with an RPM error -> should set cooldownUntil ONLY, NOT isRateLimited=true!
    await markModelRateLimited(
      "gemini-helium",
      "You exceeded your current quota [GenerateRequestsPerMinutePerProjectPerModel, retryDelay:20s]",
      day2,
    );
    const duringCooldown = await getDailyGeminiUsage(day2);
    const heliumRec = duringCooldown.models["gemini-helium"];
    assertStrictEqual(heliumRec.isRateLimited, false, "Test 11.5: RPM must NOT lock isRateLimited for the whole day");
    assert(Boolean(heliumRec.cooldownUntil), "Test 11.6: RPM must set cooldownUntil");
    assert(
      getModelCooldownRemainingSeconds(heliumRec) > 0,
      "Test 11.7: Remaining cooldown seconds should be > 0",
    );
    assertStrictEqual(
      await isModelRateLimitedToday("gemini-helium", day2),
      true,
      "Test 11.8: Model is temporarily unavailable during active RPM cooldown",
    );

    // Simulate 1 minute passing (cooldown expired): model must automatically become available again!
    duringCooldown.models["gemini-helium"].cooldownUntil = new Date(Date.now() - 1000).toISOString();
    await AsyncStorage.setItem(GEMINI_USAGE_STORAGE_KEY, JSON.stringify(duringCooldown));
    assertStrictEqual(
      await isModelRateLimitedToday("gemini-helium", day2),
      false,
      "Test 11.9: Model must automatically recover after RPM cooldown expires",
    );
    const afterCooldown = await getAvailableGeminiModels("gemini-helium", day2);
    assertStrictEqual(
      afterCooldown[0],
      "gemini-helium",
      "Test 11.10: gemini-helium must be selectable/primary again after cooldown expires",
    );
    console.log("✓ Test 11: RPM cooldown (vs daily RPD) and automatic post-minute recovery passed");
  }

  console.log("\nAll geminiQuotaService unit tests passed successfully! 🚀\n");
}

runGeminiQuotaTests().catch((err) => {
  console.error("geminiQuotaService test failed:", err);
  process.exit(1);
});
