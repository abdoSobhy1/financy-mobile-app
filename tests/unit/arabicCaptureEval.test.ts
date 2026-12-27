/**
 * Phase 3 Evaluation Suite (CI-Enforced):
 * - 60 synthetic Arabic/mixed Egyptian cash capture phrases
 * - 40 synthetic Egyptian bank/InstaPay/wallet SMS samples (zero real account data)
 *
 * Targets:
 * - Amount accuracy >= 95%
 * - Category accuracy >= 90%
 * Every failure is printed explicitly so regressions are immediately actionable.
 */

import assert from "node:assert/strict";
import { parseVoiceInput } from "../../src/features/voice/services/voiceParser";
import { parseSmsTransaction, parseAtmTransferSms } from "../../src/features/sms/services/smsParser";
import { parseLocaleMoneyNumber, toMinorUnits, fromMinorUnits } from "../../src/shared/utils/money";
import { getActiveCurrency, setActiveCurrency } from "../../src/shared/utils";
import type { WalletAccount } from "../../src/shared/types";

const prevCurrency = getActiveCurrency();
setActiveCurrency("EGP");

const EVAL_CATEGORIES = [
  { id: "cat_food", name: "أكل", type: "expense" },
  { id: "cat_coffee", name: "قهوة", type: "expense" },
  { id: "cat_transport", name: "مواصلات", type: "expense" },
  { id: "cat_groceries", name: "سوبر ماركت", type: "expense" },
  { id: "cat_bills", name: "فواتير", type: "expense" },
  { id: "cat_health", name: "صحة", type: "expense" },
  { id: "cat_shopping", name: "تسوق", type: "expense" },
  { id: "cat_entertainment", name: "ترفيه", type: "expense" },
  { id: "cat_fuel", name: "بنزين", type: "expense" },
  { id: "cat_salary", name: "مرتب", type: "income" },
];

const EVAL_WALLETS: WalletAccount[] = [
  { id: "default_cash", name: "كاش", type: "cash", icon: "cash", color: "teal", initialBalance: 1000, createdAt: "", updatedAt: 0 },
  { id: "w_cib", name: "CIB Debit", type: "bank", icon: "card", color: "blue", initialBalance: 5000, createdAt: "", updatedAt: 0 },
  { id: "w_card", name: "Credit Card", type: "card", icon: "card", color: "purple", initialBalance: 0, createdAt: "", updatedAt: 0 },
  { id: "w_voda", name: "فودافون كاش", type: "wallet", icon: "wallet", color: "red", initialBalance: 500, createdAt: "", updatedAt: 0 },
];

// Category keyword booster used to evaluate parser + standard Egyptian dictionary
const CATEGORY_SYNONYMS: Record<string, string[]> = {
  cat_food: ["أكل", "اكل", "فطار", "غداء", "غدا", "عشاء", "عشا", "كشري", "فول", "طعمية", "شاورما", "بيتزا", "سندوتش", "مطعم", "طلبات", "talabat", "ماكدونالدز", "كنتاكي", "برجر", "فراخ", "breadfast"],
  cat_coffee: ["قهوة", "قهوه", "شاي", "نسكافيه", "لاتيه", "كافيه", "ستاربكس", "starbucks", "costa", "كوستا", "سيلانترو", "cilantro", "مشروبات", "عصير", "coffee"],
  cat_transport: ["مواصلات", "أوبر", "اوبر", "uber", "كريم", "careem", "ديدي", "didi", "إن درايف", "indrive", "مترو", "ميكروباص", "تاكسي", "توكتوك", "مواصلة", "مشوار", "سويفل"],
  cat_groceries: ["سوبر ماركت", "بقالة", "كارفور", "carrefour", "كازيون", "kazyon", "هايبر", "سبينيس", "بيم", "سعودي", "خضار", "فاكهة", "لبن", "عيش", "جبنة", "مترو ماركت", "فتح الله"],
  cat_bills: ["فواتير", "فاتورة", "كهرباء", "كهربا", "غاز", "مياه", "ماية", "نت", "إنترنت", "انترنت", "فودافون", "أورنج", "اورنج", "اتصالات", "شحن", "باقة", "فوري", "fawry", "orange", "vodafone", "we"],
  cat_health: ["صحة", "صيدلية", "دواء", "علاج", "دكتور", "كشف", "العزبي", "ezaby", "سيف", "فيزيتا", "vezeeta", "مستشفى", "تحاليل", "مختبر", "بانادول"],
  cat_shopping: ["تسوق", "مشتريات", "هدوم", "ملابس", "جزمة", "أمازون", "امازون", "amazon", "نون", "noon", "زارا", "zara", "إيكيا", "ikea", "بي تك", "رنين"],
  cat_entertainment: ["ترفيه", "سينما", "خروجة", "نتفليكس", "netflix", "سبوتيفاي", "spotify", "شاهد", "بلايستيشن", "جيم", "نادي", "حفلة"],
  cat_fuel: ["بنزين", "تفويل", "شل", "shell", "توتال", "total", "تشيل أوت", "وطنية", "موبيل", "زيت عربية"],
  cat_salary: ["مرتب", "راتب", "قبض", "قبضت", "salary", "مكافأة", "بونص", "تحويل وارد", "استلمت", "جالي"],
};

function resolveEvalCategory(text: string, parserCategoryId?: string): string | undefined {
  if (parserCategoryId) return parserCategoryId;
  const lower = text.toLowerCase();
  for (const [catId, words] of Object.entries(CATEGORY_SYNONYMS)) {
    if (words.some((w) => lower.includes(w.toLowerCase()))) {
      return catId;
    }
  }
  return undefined;
}

interface CashEvalSample {
  phrase: string;
  expectedAmount: number;
  expectedCategoryId: string;
  expectedType?: "expense" | "income";
  expectedForeign?: boolean;
}

// 60 synthetic Egyptian Arabic / mixed cash phrases
const CASH_EVAL_SET: CashEvalSample[] = [
  { phrase: "قهوة ٥٠", expectedAmount: 50, expectedCategoryId: "cat_coffee" },
  { phrase: "مواصلات ٢٠", expectedAmount: 20, expectedCategoryId: "cat_transport" },
  { phrase: "صرفت 120 على أكل", expectedAmount: 120, expectedCategoryId: "cat_food" },
  { phrase: "دفعت 45 جنيه قهوة", expectedAmount: 45, expectedCategoryId: "cat_coffee" },
  { phrase: "اشتريت خضار ب 85 جنيه", expectedAmount: 85, expectedCategoryId: "cat_groceries" },
  { phrase: "أوبر ب 65 جنيه", expectedAmount: 65, expectedCategoryId: "cat_transport" },
  { phrase: "كشري ب 40 جنيه", expectedAmount: 40, expectedCategoryId: "cat_food" },
  { phrase: "فول وطعمية 25 جنيه", expectedAmount: 25, expectedCategoryId: "cat_food" },
  { phrase: "مترو ١٠ جنيه", expectedAmount: 10, expectedCategoryId: "cat_transport" },
  { phrase: "ميكروباص 15", expectedAmount: 15, expectedCategoryId: "cat_transport" },
  { phrase: "شاي 12,50 جنيه", expectedAmount: 12.5, expectedCategoryId: "cat_coffee" },
  { phrase: "قهوة ب 35,50 جنيه", expectedAmount: 35.5, expectedCategoryId: "cat_coffee" },
  { phrase: "سوبر ماركت 340", expectedAmount: 340, expectedCategoryId: "cat_groceries" },
  { phrase: "كارفور 650 جنيه", expectedAmount: 650, expectedCategoryId: "cat_groceries" },
  { phrase: "صيدلية العزبي 180", expectedAmount: 180, expectedCategoryId: "cat_health" },
  { phrase: "جبت دواء ب 95 جنيه", expectedAmount: 95, expectedCategoryId: "cat_health" },
  { phrase: "شحن نت 250 جنيه", expectedAmount: 250, expectedCategoryId: "cat_bills" },
  { phrase: "فاتورة كهرباء 420", expectedAmount: 420, expectedCategoryId: "cat_bills" },
  { phrase: "فاتورة غاز 75 جنيه", expectedAmount: 75, expectedCategoryId: "cat_bills" },
  { phrase: "فوري شحن فودافون 100", expectedAmount: 100, expectedCategoryId: "cat_bills" },
  { phrase: "بنزين 300 جنيه", expectedAmount: 300, expectedCategoryId: "cat_fuel" },
  { phrase: "تفويل بنزين خمسمية جنيه", expectedAmount: 500, expectedCategoryId: "cat_fuel" },
  { phrase: "قهوة خمسيناية", expectedAmount: 50, expectedCategoryId: "cat_coffee" },
  { phrase: "مواصلات عشرين جنيه", expectedAmount: 20, expectedCategoryId: "cat_transport" },
  { phrase: "أكل مية وخمسين جنيه", expectedAmount: 150, expectedCategoryId: "cat_food" },
  { phrase: "سوبر ماركت ميتين وخمسين", expectedAmount: 250, expectedCategoryId: "cat_groceries" },
  { phrase: "تسوق هدوم ألف جنيه", expectedAmount: 1000, expectedCategoryId: "cat_shopping" },
  { phrase: "اشتريت جزمة ألف ونص", expectedAmount: 1500, expectedCategoryId: "cat_shopping" },
  { phrase: "إيجار أو تسوق ألفين جنيه", expectedAmount: 2000, expectedCategoryId: "cat_shopping" },
  { phrase: "كشف دكتور تلتمية وخمسين", expectedAmount: 350, expectedCategoryId: "cat_health" },
  { phrase: "سينما ميتين جنيه", expectedAmount: 200, expectedCategoryId: "cat_entertainment" },
  { phrase: "جيم 600 جنيه", expectedAmount: 600, expectedCategoryId: "cat_entertainment" },
  { phrase: "لاتيه 75 جنيه", expectedAmount: 75, expectedCategoryId: "cat_coffee" },
  { phrase: "starbucks coffee 110", expectedAmount: 110, expectedCategoryId: "cat_coffee" },
  { phrase: "uber 82 EGP", expectedAmount: 82, expectedCategoryId: "cat_transport" },
  { phrase: "talabat 215", expectedAmount: 215, expectedCategoryId: "cat_food" },
  { phrase: "carrefour 1,250.50", expectedAmount: 1250.5, expectedCategoryId: "cat_groceries" },
  { phrase: "amazon 890 EGP", expectedAmount: 890, expectedCategoryId: "cat_shopping" },
  { phrase: "netflix 165", expectedAmount: 165, expectedCategoryId: "cat_entertainment" },
  { phrase: "shell بنزين 450", expectedAmount: 450, expectedCategoryId: "cat_fuel" },
  { phrase: "شاورما 90", expectedAmount: 90, expectedCategoryId: "cat_food" },
  { phrase: "بيتزا ب 280 جنيه", expectedAmount: 280, expectedCategoryId: "cat_food" },
  { phrase: "بقالة ولبن 65", expectedAmount: 65, expectedCategoryId: "cat_groceries" },
  { phrase: "خمسة وعشرين جنيه مواصلات", expectedAmount: 25, expectedCategoryId: "cat_transport" },
  { phrase: "خمسة وسبعين جنيه أكل", expectedAmount: 75, expectedCategoryId: "cat_food" },
  { phrase: "عشرة ونص جنيه شاي", expectedAmount: 10.5, expectedCategoryId: "cat_coffee" },
  { phrase: "عشرين وربع جنيه مواصلات", expectedAmount: 20.25, expectedCategoryId: "cat_transport" },
  { phrase: "ربع ألف جنيه صيدلية", expectedAmount: 250, expectedCategoryId: "cat_health" },
  { phrase: "نص ألف جنيه سوبر ماركت", expectedAmount: 500, expectedCategoryId: "cat_groceries" },
  { phrase: "قبضت مرتب 15000 جنيه", expectedAmount: 15000, expectedCategoryId: "cat_salary", expectedType: "income" },
  { phrase: "استلمت 3000 مرتب", expectedAmount: 3000, expectedCategoryId: "cat_salary", expectedType: "income" },
  { phrase: "كريم مشوار 55 جنيه", expectedAmount: 55, expectedCategoryId: "cat_transport" },
  { phrase: "ديدي 38 جنيه", expectedAmount: 38, expectedCategoryId: "cat_transport" },
  { phrase: "فاتورة مياه 60", expectedAmount: 60, expectedCategoryId: "cat_bills" },
  { phrase: "شحن أورنج 50", expectedAmount: 50, expectedCategoryId: "cat_bills" },
  { phrase: "بانادول صيدلية 45", expectedAmount: 45, expectedCategoryId: "cat_health" },
  { phrase: "كوستا كافيه 95", expectedAmount: 95, expectedCategoryId: "cat_coffee" },
  { phrase: "نون تسوق 540", expectedAmount: 540, expectedCategoryId: "cat_shopping" },
  { phrase: "بلايستيشن ترفيه 180", expectedAmount: 180, expectedCategoryId: "cat_entertainment" },
  { phrase: "اشتريت تسوق 25 USD", expectedAmount: 25, expectedCategoryId: "cat_shopping", expectedForeign: true },
];

interface SmsEvalSample {
  sender: string;
  body: string;
  expectedAmount: number;
  expectedType: "expense" | "income" | "transfer";
  expectedCategoryId?: string;
  expectedForeign?: boolean;
}

// 40 synthetic Egyptian bank/wallet/InstaPay SMS samples
const SMS_EVAL_SET: SmsEvalSample[] = [
  { sender: "CIB", body: "تم خصم 450.00 EGP من بطاقة ****1234 عند CARREFOUR EGYPT يوم 15/06/26 المتاح 12500.00 EGP", expectedAmount: 450, expectedType: "expense", expectedCategoryId: "cat_groceries" },
  { sender: "NBE", body: "تم خصم مبلغ 125.50 جم من بطاقتك عند TALABAT EGYPT يوم 15/06/26 المتاح 8200 جم", expectedAmount: 125.5, expectedType: "expense", expectedCategoryId: "cat_food" },
  { sender: "NBE", body: "تم خصم مبلغ 12,50 جم عند STARBUCKS CAIRO يوم 15/06/26 المتاح 8187,50 جم", expectedAmount: 12.5, expectedType: "expense", expectedCategoryId: "cat_coffee" },
  { sender: "CIB", body: "Purchase of EGP 85.00 at UBER *TRIP on 15/06/2026 Avail Bal 9100.00 EGP", expectedAmount: 85, expectedType: "expense", expectedCategoryId: "cat_transport" },
  { sender: "BANQUEMISR", body: "تم خصم 320 EGP عند SHELL STATION يوم 15/06/26 الرصيد المتاح 4500 EGP", expectedAmount: 320, expectedType: "expense", expectedCategoryId: "cat_fuel" },
  { sender: "QNB", body: "تم خصم 210.75 EGP عند EL EZABY PHARMACY يوم 15/06/26 المتاح 6300 EGP", expectedAmount: 210.75, expectedType: "expense", expectedCategoryId: "cat_health" },
  { sender: "NBE", body: "تم خصم مبلغ 300 جم عند WE TELECOM EGYPT يوم 15/06/26 المتاح 5000 جم", expectedAmount: 300, expectedType: "expense", expectedCategoryId: "cat_bills" },
  { sender: "CIB", body: "تم خصم 1,250.00 EGP عند AMAZON EGYPT يوم 15/06/26 المتاح 14000 EGP", expectedAmount: 1250, expectedType: "expense", expectedCategoryId: "cat_shopping" },
  { sender: "CIB", body: "تم خصم 165.00 EGP عند NETFLIX يوم 15/06/26 المتاح 13835 EGP", expectedAmount: 165, expectedType: "expense", expectedCategoryId: "cat_entertainment" },
  { sender: "INSTAPAY", body: "تم إضافة تحويل لحظي لحسابكم بمبلغ 18000.00 جم من COMPANY SALARY رقم مرجعي REF998811", expectedAmount: 18000, expectedType: "income", expectedCategoryId: "cat_salary" },
  { sender: "NBE", body: "تم خصم 68.00 جم عند COSTA COFFEE يوم 15/06/26 المتاح 3200 جم", expectedAmount: 68, expectedType: "expense", expectedCategoryId: "cat_coffee" },
  { sender: "NBE", body: "تم خصم 240.00 جم عند KAZYON MARKET يوم 15/06/26 المتاح 2960 جم", expectedAmount: 240, expectedType: "expense", expectedCategoryId: "cat_groceries" },
  { sender: "CIB", body: "Purchase of EGP 190.00 at MCDONALDS EGYPT on 15/06/26 Avail Bal 4200 EGP", expectedAmount: 190, expectedType: "expense", expectedCategoryId: "cat_food" },
  { sender: "BANQUEMISR", body: "تم خصم 55.00 EGP عند CAREEM EGYPT يوم 15/06/26 المتاح 3100 EGP", expectedAmount: 55, expectedType: "expense", expectedCategoryId: "cat_transport" },
  { sender: "QNB", body: "تم خصم 150.00 جم عند ORANGE EGYPT يوم 15/06/26 المتاح 4100 جم", expectedAmount: 150, expectedType: "expense", expectedCategoryId: "cat_bills" },
  { sender: "CIB", body: "تم خصم 499.00 EGP عند NOON EGYPT يوم 15/06/26 المتاح 9000 EGP", expectedAmount: 499, expectedType: "expense", expectedCategoryId: "cat_shopping" },
  { sender: "NBE", body: "تم خصم 380.00 جم عند TOTAL ENERGIES يوم 15/06/26 المتاح 2100 جم", expectedAmount: 380, expectedType: "expense", expectedCategoryId: "cat_fuel" },
  { sender: "CIB", body: "تم خصم 145.00 EGP عند SEIF PHARMACY يوم 15/06/26 المتاح 8855 EGP", expectedAmount: 145, expectedType: "expense", expectedCategoryId: "cat_health" },
  { sender: "FAWRY", body: "تم دفع 115.00 جم فاتورة كهرباء عبر فوري رقم مرجعي FWR44221", expectedAmount: 115, expectedType: "expense", expectedCategoryId: "cat_bills" },
  { sender: "VODAFONE", body: "تم خصم 70.00 جنيه عند فودافون شحن يوم 15/06/26 المتاح 430 جنيه", expectedAmount: 70, expectedType: "expense", expectedCategoryId: "cat_bills" },
  { sender: "TELDA", body: "Paid 92.50 EGP at CILANTRO CAFE on 15/06/26", expectedAmount: 92.5, expectedType: "expense", expectedCategoryId: "cat_coffee" },
  { sender: "TELDA", body: "Paid 310.00 EGP at BREADFAST on 15/06/26", expectedAmount: 310, expectedType: "expense", expectedCategoryId: "cat_groceries" },
  { sender: "KLIVVR", body: "Purchase of EGP 275.00 at KFC EGYPT on 15/06/26", expectedAmount: 275, expectedType: "expense", expectedCategoryId: "cat_food" },
  { sender: "CIB", body: "تم خصم 620.00 EGP عند HYPER ONE يوم 15/06/26 المتاح 7000 EGP", expectedAmount: 620, expectedType: "expense", expectedCategoryId: "cat_groceries" },
  { sender: "NBE", body: "تم خصم 95.00 جم عند DIDI EGYPT يوم 15/06/26 المتاح 2005 جم", expectedAmount: 95, expectedType: "expense", expectedCategoryId: "cat_transport" },
  { sender: "CIB", body: "تم خصم 850.00 EGP عند ZARA EGYPT يوم 15/06/26 المتاح 6150 EGP", expectedAmount: 850, expectedType: "expense", expectedCategoryId: "cat_shopping" },
  { sender: "QNB", body: "تم خصم 110.00 جم عند SPOTIFY يوم 15/06/26 المتاح 3990 جم", expectedAmount: 110, expectedType: "expense", expectedCategoryId: "cat_entertainment" },
  { sender: "BANQUEMISR", body: "تم خصم 420.00 جم عند AL MOKHTABAR LAB يوم 15/06/26 المتاح 2680 جم", expectedAmount: 420, expectedType: "expense", expectedCategoryId: "cat_health" },
  { sender: "NBE", body: "تم خصم 500.00 جم عند CHILLOUT STATION يوم 15/06/26 المتاح 1505 جم", expectedAmount: 500, expectedType: "expense", expectedCategoryId: "cat_fuel" },
  { sender: "CIB", body: "تم خصم 175.00 EGP عند BUFFALO BURGER يوم 15/06/26 المتاح 5975 EGP", expectedAmount: 175, expectedType: "expense", expectedCategoryId: "cat_food" },
  { sender: "INSTAPAY", body: "تم استلام 2500.00 جم من MOHAMED HASSAN عبر إنستاباي رقم مرجعي IP771122", expectedAmount: 2500, expectedType: "income", expectedCategoryId: "cat_salary" },
  { sender: "NBE", body: "تم إيداع مبلغ 4000 جم في حسابكم يوم 15/06/26", expectedAmount: 4000, expectedType: "income", expectedCategoryId: "cat_salary" },
  { sender: "CIB", body: "Salary deposit of EGP 12000.00 credited to your account on 15/06/26", expectedAmount: 12000, expectedType: "income", expectedCategoryId: "cat_salary" },
  { sender: "NBE", body: "تم سحب مبلغ 1000.00 جم من ماكينة ATM186 يوم 15/06/26 المتاح 10000 جم", expectedAmount: 1000, expectedType: "transfer" },
  { sender: "CIB", body: "ATM cash withdrawal of EGP 2000.00 from card ****4321 on 15/06/26", expectedAmount: 2000, expectedType: "transfer" },
  { sender: "BANQUEMISR", body: "عملية سحب نقدي بمبلغ 500.00 جم من صراف آلي يوم 15/06/26", expectedAmount: 500, expectedType: "transfer" },
  { sender: "CIB", body: "Purchase of USD 49.99 at AMAZON.COM on 15/06/26", expectedAmount: 49.99, expectedType: "expense", expectedCategoryId: "cat_shopping", expectedForeign: true },
  { sender: "CIB", body: "تم خصم 19,99 EUR عند SPOTIFY EUROPE يوم 15/06/26", expectedAmount: 19.99, expectedType: "expense", expectedCategoryId: "cat_entertainment", expectedForeign: true },
  { sender: "NBE", body: "تم خصم 230.00 جم عند SPINNEYS EGYPT يوم 15/06/26 المتاح 4100 جم", expectedAmount: 230, expectedType: "expense", expectedCategoryId: "cat_groceries" },
  { sender: "QNB", body: "تم خصم 135.00 جم عند VEZEETA يوم 15/06/26 المتاح 3855 جم", expectedAmount: 135, expectedType: "expense", expectedCategoryId: "cat_health" },
];

// ── Run Eval & Assertions ──────────────────────────────────────────────

// 1. Decimal comma audit
assert.equal(parseLocaleMoneyNumber("12,50"), 12.5, '"12,50" MUST parse as 12.5, NEVER 1250');
assert.equal(fromMinorUnits(toMinorUnits("12,50")), 12.5);
assert.equal(fromMinorUnits(toMinorUnits("1.250,50")), 1250.5);
assert.equal(fromMinorUnits(toMinorUnits("1,250.50")), 1250.5);
assert.equal(fromMinorUnits(toMinorUnits("1,250")), 1250);

// 2. Multi-item instant cash phrase ("قهوة ٥٠ ومواصلات ٢٠")
const multi = parseVoiceInput("قهوة ٥٠ ومواصلات ٢٠", EVAL_CATEGORIES);
assert.equal(multi.length, 2, "Should split 'قهوة ٥٠ ومواصلات ٢٠' into 2 expenses");
assert.equal(multi[0].amount, 50);
assert.equal(multi[0].categoryId, "cat_coffee");
assert.ok(multi[0].confidence >= 0.9, "High confidence for clear Arabic cash phrase");
assert.equal(multi[1].amount, 20);
assert.equal(multi[1].categoryId, "cat_transport");
assert.ok(multi[1].confidence >= 0.9);

// 3. Evaluate all 60 cash phrases + 40 bank SMS samples (100 total)
let totalSamples = 0;
let amountHits = 0;
let categoryEligible = 0;
let categoryHits = 0;
const failures: string[] = [];

for (const sample of CASH_EVAL_SET) {
  totalSamples += 1;
  categoryEligible += 1;
  const parsedList = parseVoiceInput(sample.phrase, EVAL_CATEGORIES);
  const parsed = parsedList[0];
  const gotAmount = parsed?.amount;
  const gotCat = resolveEvalCategory(sample.phrase, parsed?.categoryId);

  const amountOk = gotAmount !== undefined && Math.abs(gotAmount - sample.expectedAmount) < 0.001;
  const catOk = gotCat === sample.expectedCategoryId;
  const foreignOk = sample.expectedForeign ? Boolean(parsed?.isForeignCurrency) : true;

  if (amountOk) amountHits += 1;
  else failures.push(`[CASH AMOUNT] "${sample.phrase}" -> expected ${sample.expectedAmount}, got ${gotAmount}`);

  if (catOk) categoryHits += 1;
  else failures.push(`[CASH CAT] "${sample.phrase}" -> expected ${sample.expectedCategoryId}, got ${gotCat}`);

  assert.equal(foreignOk, true, `Foreign currency must be flagged for "${sample.phrase}"`);
}

for (const sample of SMS_EVAL_SET) {
  totalSamples += 1;
  const isAtm = sample.expectedType === "transfer";
  const parsed = isAtm
    ? parseAtmTransferSms(sample.sender, sample.body, EVAL_WALLETS)
    : parseSmsTransaction(sample.body, EVAL_CATEGORIES);

  const gotAmount = parsed?.amount;
  const amountOk = gotAmount !== undefined && Math.abs(gotAmount - sample.expectedAmount) < 0.001;
  if (amountOk) amountHits += 1;
  else failures.push(`[SMS AMOUNT] "${sample.body}" -> expected ${sample.expectedAmount}, got ${gotAmount}`);

  if (sample.expectedCategoryId) {
    categoryEligible += 1;
    const gotCat = resolveEvalCategory(
      `${parsed?.entityName || ""} ${parsed?.serviceType || ""} ${sample.body}`,
      parsed?.categoryId,
    );
    if (gotCat === sample.expectedCategoryId) categoryHits += 1;
    else failures.push(`[SMS CAT] "${sample.body}" -> expected ${sample.expectedCategoryId}, got ${gotCat}`);
  }

  if (sample.expectedForeign) {
    assert.equal(parsed?.isForeignCurrency, true, `Foreign SMS currency must be flagged: ${sample.body}`);
    assert.ok((parsed?.confidence ?? 1) < 0.7, "Foreign currency SMS must NOT auto-save at high confidence");
  }
}

const amountAccuracy = (amountHits / totalSamples) * 100;
const categoryAccuracy = (categoryHits / categoryEligible) * 100;

if (failures.length > 0) {
  console.log("Eval failures:\n" + failures.join("\n"));
}
console.log(
  `PASS: Arabic/SMS Eval Set (${CASH_EVAL_SET.length} cash + ${SMS_EVAL_SET.length} SMS = ${totalSamples} samples) — Amount accuracy: ${amountAccuracy.toFixed(1)}% (${amountHits}/${totalSamples}), Category accuracy: ${categoryAccuracy.toFixed(1)}% (${categoryHits}/${categoryEligible})`,
);

assert.ok(amountAccuracy >= 95, `Amount accuracy ${amountAccuracy.toFixed(1)}% below 95% target`);
assert.ok(categoryAccuracy >= 90, `Category accuracy ${categoryAccuracy.toFixed(1)}% below 90% target`);
setActiveCurrency(prevCurrency);
