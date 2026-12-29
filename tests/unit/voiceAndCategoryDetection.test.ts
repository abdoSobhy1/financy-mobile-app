import assert from "assert";
import { detectCategory, parseVoiceInput } from "../../src/features/voice/services/voiceParser";
import { buildParsedVoiceTransactions } from "../../src/infrastructure/ai/aiService";
import type { Category } from "../../src/shared/types";

console.log("\nRunning voiceAndCategoryDetection unit tests...\n");

const categories = [
  { id: "cat_food", name: "طعام ومشروبات" },
  { id: "cat_cafe", name: "قهوة" },
  { id: "cat_fuel", name: "بنزين ومحروقات" },
  { id: "cat_groceries", name: "سوبرماركت" },
  { id: "cat_entertainment", name: "رفاهية" },
  { id: "cat_salary", name: "راتب شهري" },
];

const mockPastTransactions = [
  { description: "Costa Coffee", categoryId: "cat_cafe" },
  { description: "كارفور المعادي", categoryId: "cat_groceries" },
  { description: "Starbucks Drive Thru", categoryId: "cat_cafe" },
];

// Test 1: Full name category match
const match1 = detectCategory("صرفت 50 جنيه قهوة", categories);
assert.strictEqual(match1, "cat_cafe", "Failed full name category match");
console.log("✓ Test 1: Full name category match passed");

// Test 2: Partial word category match
const match2 = detectCategory("شراء طعام سريع", categories);
assert.strictEqual(match2, "cat_food", "Failed partial word category match");
console.log("✓ Test 2: Partial word category match passed");

// Test 3: ML History matching
const match3 = detectCategory("فاتورة Costa", categories, mockPastTransactions);
assert.strictEqual(match3, "cat_cafe", "Failed ML history category match");
console.log("✓ Test 3: ML History matching based on past transactions passed");

// Test 4: Dictionary fallback matching
const match4 = detectCategory("اندومي وشيبسي", categories);
assert.strictEqual(match4, "cat_entertainment", "Failed dictionary fallback match");
console.log("✓ Test 4: Dictionary fallback category match passed");

// Test 5: Multi-transaction voice parsing
const multiVoice = "صرفت 50 جنيه قهوة و 120 جنيه سوبرماركت";
const parsed = parseVoiceInput(multiVoice, categories);
assert.strictEqual(parsed.length, 2, "Expected 2 transactions from multi-voice input");
assert.strictEqual(parsed[0].amount, 50, "First transaction amount mismatch");
assert.strictEqual(parsed[0].categoryId, "cat_cafe", "First transaction category mismatch");
assert.strictEqual(parsed[1].amount, 120, "Second transaction amount mismatch");
assert.strictEqual(parsed[1].categoryId, "cat_groceries", "Second transaction category mismatch");
console.log("✓ Test 5: Multi-transaction voice input parsing passed");

// Test 6: Gemini voice JSON parsing resolves valid categories, localized amounts, and ignores deleted budgets/categories
const fullCategoriesMap: Record<string, Category> = {
  cat_food: { id: "cat_food", name: "طعام ومشروبات", type: "expense", entryCount: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: 1 },
  cat_other: { id: "cat_other", name: "أخرى", type: "expense", entryCount: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: 1 },
  cat_deleted: { id: "cat_deleted", name: "قديمة", type: "expense", entryCount: 5, createdAt: "2026-01-01T00:00:00Z", updatedAt: 1, deleted: true },
  cat_salary: { id: "cat_salary", name: "راتب شهري", type: "income", entryCount: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: 1 },
};
const testBudgets = [
  { id: "b_active", name: "مصاريفي", categoryId: "cat_food", deleted: false },
  { id: "b_deleted", name: "قديم", categoryId: "cat_other", deleted: true },
];
const geminiRaw = JSON.stringify({
  transcript: "صرفت ١٥٠ جنيه غدا و ٧٥ جنيه حاجة غير معروفة",
  transactions: [
    { amount: "١٥٠ جنيه", type: "expense", description: "غدا", categoryId: "cat_food", date: null },
    { amount: "75", type: "expense", description: "حاجة غير معروفة", categoryId: "cat_deleted", date: null },
  ],
});
const geminiParsed = buildParsedVoiceTransactions(
  geminiRaw,
  "",
  fullCategoriesMap,
  [{ description: "حاجة غير معروفة", categoryId: "cat_deleted", budgetId: "b_deleted" }],
  testBudgets,
);
assert.strictEqual(geminiParsed.transactions.length, 2, "Expected 2 Gemini-parsed transactions");
assert.strictEqual(geminiParsed.transactions[0].amount, 150, "Expected Eastern Arabic amount parsed as 150");
assert.strictEqual(geminiParsed.transactions[0].categoryId, "cat_food", "Expected AI categoryId preserved");
assert.strictEqual(geminiParsed.transactions[0].budgetId, "b_active", "Expected active budget linked");
assert.strictEqual(geminiParsed.transactions[1].categoryId, "cat_other", "Expected fallback to active Other category instead of deleted category");
assert.strictEqual(geminiParsed.transactions[1].budgetId, undefined, "Expected deleted budget NOT linked");
assert.strictEqual(geminiParsed.transactions[1].date instanceof Date && !Number.isNaN(geminiParsed.transactions[1].date.getTime()), true, "Expected valid Date object");
console.log("✓ Test 6: Gemini voice parsing resolves categories, localized amounts, and skips deleted budgets/categories");

// Test 7: Local parser confidence is capped below instant-save (verify screen
// unless an exact learned rule matches); amount+category tops out at 0.85.
assert.ok(
  parsed.every((tx) => tx.confidence <= 0.85),
  `Local voice parse confidence must cap at 0.85, got ${parsed.map((tx) => tx.confidence)}`,
);
assert.strictEqual(parsed[0].confidence, 0.85, "Amount+category+description must cap at 0.85");
console.log("✓ Test 7: Voice parser confidence capped at 0.85 passed");

console.log("\nAll voiceAndCategoryDetection unit tests passed successfully! 🎙️✨\n");
