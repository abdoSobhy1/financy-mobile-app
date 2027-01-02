import { normalizeMoney, roundToTwo, sumMoney } from "../../../shared/utils";
import type { FinancialContextSnapshot } from "./financialContextBuilder";
import {
  getNameForLanguage,
  resolveUserAddressingProfile,
} from "./aiPersonality";

const EASTERN_DIGIT_MAP: Record<string, string> = {
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
  "۰": "0",
  "۱": "1",
  "۲": "2",
  "۳": "3",
  "۴": "4",
  "۵": "5",
  "۶": "6",
  "۷": "7",
  "۸": "8",
  "۹": "9",
};

export function normalizeLocalizedDigits(text: string): string {
  return String(text || "").replace(/[٠-٩۰-۹]/g, (ch) => EASTERN_DIGIT_MAP[ch] ?? ch);
}

export function formatMathResult(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.abs(value - Math.round(value)) < 1e-9 ? Math.round(value) : roundToTwo(value);
  const absFormatted = Math.abs(rounded).toLocaleString("en-US", {
    minimumFractionDigits: rounded % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return rounded < 0 ? `-${absFormatted}` : absFormatted;
}

export interface MathEvaluationSuccess {
  ok: true;
  value: number;
  formatted: string;
  normalizedExpression: string;
}

export interface MathEvaluationError {
  ok: false;
  error: string;
}

export type MathEvaluationResult = MathEvaluationSuccess | MathEvaluationError;

type Token =
  | { type: "number"; value: number }
  | { type: "op"; value: "+" | "-" | "*" | "/" }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "percent" };

function preprocessMathExpression(raw: string): string {
  let s = normalizeLocalizedDigits(raw);
  // Normalize Arabic decimal separator and thousands separator
  s = s.replace(/٫/g, ".").replace(/٬/g, ",");
  // Normalize Unicode operators
  s = s
    .replace(/[×✕✖·]/g, "*")
    .replace(/[÷∕]/g, "/")
    .replace(/[−–—]/g, "-");
  // Remove currency tokens if accidentally passed inside an expression
  s = s.replace(/\b(?:EGP|LE|USD|EUR|GBP|SAR|AED)\b/gi, " ");
  s = s.replace(/(?:جنيه|ج\.م|جم|£|\$)/g, " ");
  // Remove thousands commas between digits (e.g. 9,970 -> 9970)
  s = s.replace(/(\d),(\d{3})(?!\d)/g, "$1$2");
  // Repeat for multi-comma numbers like 1,234,567
  s = s.replace(/(\d),(\d{3})(?!\d)/g, "$1$2");
  return s.trim();
}

function tokenizeMathExpression(expr: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < expr.length && expr[i + 1] >= "0" && expr[i + 1] <= "9")) {
      let numStr = "";
      let dotCount = 0;
      while (i < expr.length && ((expr[i] >= "0" && expr[i] <= "9") || expr[i] === ".")) {
        if (expr[i] === ".") {
          dotCount += 1;
          if (dotCount > 1) return null;
        }
        numStr += expr[i];
        i += 1;
      }
      const value = Number(numStr);
      if (!Number.isFinite(value)) return null;
      tokens.push({ type: "number", value });
      continue;
    }

    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }
    if (ch === "%") {
      tokens.push({ type: "percent" });
      i += 1;
      continue;
    }

    return null;
  }

  return tokens.length > 0 ? tokens : null;
}

/**
 * Pure, deterministic recursive-descent arithmetic evaluator (no eval/Function).
 * Supports +, -, *, /, parentheses, unary +/-, percentages, commas, and Arabic digits.
 */
export function evaluateMathExpression(rawExpression: string): MathEvaluationResult {
  if (typeof rawExpression !== "string" || !rawExpression.trim()) {
    return { ok: false, error: "Expression is empty." };
  }

  const normalized = preprocessMathExpression(rawExpression);
  if (!normalized || normalized.length > 300) {
    return { ok: false, error: "Expression is empty or too long." };
  }

  const tokens = tokenizeMathExpression(normalized);
  if (!tokens) {
    return { ok: false, error: `Unsupported characters in expression: "${rawExpression}"` };
  }

  // Insert implicit multiplication for cases like "2(3+4)" or "(2)(3)"
  const expanded: Token[] = [];
  for (let idx = 0; idx < tokens.length; idx += 1) {
    const cur = tokens[idx];
    const prev = expanded[expanded.length - 1];
    if (
      prev &&
      ((prev.type === "number" && cur.type === "lparen") ||
        (prev.type === "rparen" && (cur.type === "lparen" || cur.type === "number")) ||
        (prev.type === "percent" && (cur.type === "lparen" || cur.type === "number")))
    ) {
      expanded.push({ type: "op", value: "*" });
    }
    expanded.push(cur);
  }

  let pos = 0;
  let depth = 0;

  const peek = (): Token | undefined => expanded[pos];
  const consume = (): Token => expanded[pos++];

  const parseExpression = (): number => {
    let left = parseTerm();
    while (true) {
      const tok = peek();
      if (tok && tok.type === "op" && (tok.value === "+" || tok.value === "-")) {
        consume();
        const right = parseTerm();
        left = tok.value === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parseUnary();
    while (true) {
      const tok = peek();
      if (tok && tok.type === "op" && (tok.value === "*" || tok.value === "/")) {
        consume();
        const right = parseUnary();
        if (tok.value === "/") {
          if (Math.abs(right) < 1e-12) {
            throw new Error("Division by zero.");
          }
          left = left / right;
        } else {
          left = left * right;
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    const tok = peek();
    if (tok && tok.type === "op" && (tok.value === "+" || tok.value === "-")) {
      consume();
      const val = parseUnary();
      return tok.value === "-" ? -val : val;
    }
    return parsePostfix();
  };

  const parsePostfix = (): number => {
    let val = parsePrimary();
    while (peek()?.type === "percent") {
      consume();
      val = val / 100;
    }
    return val;
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) {
      throw new Error("Unexpected end of expression.");
    }
    if (tok.type === "number") {
      consume();
      return tok.value;
    }
    if (tok.type === "lparen") {
      depth += 1;
      if (depth > 20) throw new Error("Expression parentheses too deep.");
      consume();
      const val = parseExpression();
      const closing = peek();
      if (!closing || closing.type !== "rparen") {
        throw new Error("Unmatched opening parenthesis.");
      }
      consume();
      depth -= 1;
      return val;
    }
    throw new Error("Invalid syntax in expression.");
  };

  try {
    const rawVal = parseExpression();
    if (pos !== expanded.length) {
      return { ok: false, error: "Unexpected trailing tokens in expression." };
    }
    if (!Number.isFinite(rawVal)) {
      return { ok: false, error: "Expression resulted in a non-finite number." };
    }
    // Clean IEEE-754 floating-point noise (e.g. 0.1 + 0.2 -> 0.3)
    const cleaned =
      Math.abs(rawVal - Math.round(rawVal)) < 1e-9
        ? Math.round(rawVal)
        : Math.round(rawVal * 1_000_000) / 1_000_000;
    return {
      ok: true,
      value: cleaned,
      formatted: formatMathResult(cleaned),
      normalizedExpression: normalized,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Invalid arithmetic expression." };
  }
}

export interface MathEquationMismatch {
  rawMatch: string;
  expression: string;
  statedRaw: string;
  statedValue: number;
  expectedValue: number;
  expectedFormatted: string;
  index: number;
}

export interface MathValidationResult {
  valid: boolean;
  checkedCount: number;
  mismatches: MathEquationMismatch[];
  computedValues: number[];
}

function parseFormattedNumberToken(raw: string): number {
  const norm = normalizeLocalizedDigits(raw)
    .replace(/٫/g, ".")
    .replace(/٬/g, ",")
    .replace(/[−–—]/g, "-")
    .replace(/,/g, "")
    .trim();
  return Number(norm);
}

/**
 * Scans an AI reply for stated arithmetic equations (e.g., `9,970 + 899 - (3,959 + 1,925) = 7,045`
 * or `10,869 - 5,884 يساوي 5,085`) and verifies every one against the deterministic calculator.
 */
export function extractAndValidateEquations(text: string): MathValidationResult {
  const mismatches: MathEquationMismatch[] = [];
  const computedValues: number[] = [];
  let checkedCount = 0;

  if (!text || !text.trim()) {
    return { valid: true, checkedCount: 0, mismatches: [], computedValues: [] };
  }

  const normalizedText = normalizeLocalizedDigits(text);

  // Match arithmetic expression containing at least one operator followed by = / ≈ / يساوي / equals and a number.
  // Supports optional currency words after operands (e.g. `500 جنيه + 300 جنيه = 800`) and markdown bolding.
  const optCur = "(?:\\s*(?:جنيه|جنية|ج\\.?م\\.?|EGP|USD|EUR|GBP|SAR|AED|ريال|درهم))?";
  const eqRegex = new RegExp(
    `((?:\\(\\s*)?-?\\d[\\d,]*(?:\\.\\d+)?${optCur}(?:\\s*\\))?(?:\\s*[+\\-*×÷/−–]\\s*(?:\\(\\s*)*-?\\d[\\d,]*(?:\\.\\d+)?${optCur}(?:\\s*\\))*)+)\\s*(?:=|≈|يساوي|تساوي|equals)\\s*\\*{0,2}(-?\\d[\\d,]*(?:\\.\\d+)?)\\*{0,2}`,
    "gi",
  );

  let match: RegExpExecArray | null;
  while ((match = eqRegex.exec(normalizedText)) !== null) {
    const rawMatch = text.slice(match.index, match.index + match[0].length);
    const exprRaw = match[1].trim();
    const expr = exprRaw
      .replace(/(?:جنيه|جنية|ج\.?م\.?|EGP|USD|EUR|GBP|SAR|AED|ريال|درهم)/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    const statedRaw = match[2].trim();

    // Skip date patterns like 2026-12-31 = ... or 30/12 = ...
    if (/^\d{4}-\d{2}-\d{2}$/.test(expr) || /^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(expr)) {
      continue;
    }

    const evalRes = evaluateMathExpression(expr);
    if (!evalRes.ok) continue;

    const statedValue = parseFormattedNumberToken(statedRaw);
    if (!Number.isFinite(statedValue)) continue;

    checkedCount += 1;
    computedValues.push(evalRes.value);

    const diff = Math.abs(evalRes.value - statedValue);
    if (diff > 0.015) {
      mismatches.push({
        rawMatch,
        expression: expr,
        statedRaw,
        statedValue,
        expectedValue: evalRes.value,
        expectedFormatted: evalRes.formatted,
        index: match.index,
      });
    }
  }

  return {
    valid: mismatches.length === 0,
    checkedCount,
    mismatches,
    computedValues,
  };
}

/**
 * Deterministically patches any wrong equation results in a reply text with exact calculator output.
 * Guarantees a wrong arithmetic equation is never shown even if LLM regeneration still slips.
 */
export function repairEquationsInText(
  text: string,
  mismatches: MathEquationMismatch[],
): string {
  if (!text || mismatches.length === 0) return text;

  let updated = text;
  // Sort mismatches back-to-front by index so splicing preserves earlier offsets
  // and handles both Western and Eastern Arabic digits reliably.
  const ordered = [...mismatches].sort((a, b) => b.index - a.index);
  for (const m of ordered) {
    const segment =
      m.index >= 0 && m.index + m.rawMatch.length <= updated.length
        ? updated.slice(m.index, m.index + m.rawMatch.length)
        : m.rawMatch;
    const repairedSegment = segment.replace(
      /([-−–]?[\d\u0660-\u0669\u06F0-\u06F9][\d\u0660-\u0669\u06F0-\u06F9,٬.٫]*)(\*{0,2})$/,
      `${m.expectedFormatted}$2`,
    );
    if (repairedSegment !== segment) {
      if (m.index >= 0 && updated.slice(m.index, m.index + segment.length) === segment) {
        updated =
          updated.slice(0, m.index) +
          repairedSegment +
          updated.slice(m.index + segment.length);
      } else {
        updated = updated.replace(segment, repairedSegment);
      }
    }
  }
  return updated;
}

export interface WrongUserMathClaim {
  expression: string;
  claimedValue: number;
  claimedRaw: string;
  actualValue: number;
  actualFormatted: string;
  difference: number;
}

/**
 * Detects when the user's message contains an arithmetic calculation alongside a stated result
 * that is mathematically incorrect (e.g., "9,970 + 899 - (3,959 + 1,925) = 5,900 صح؟").
 */
export function detectWrongUserMathClaim(userText: string): WrongUserMathClaim | null {
  if (!userText || !userText.trim()) return null;
  const normalized = normalizeLocalizedDigits(userText);

  // 1. Direct equation in user prompt: `9,970 + 899 - (3,959 + 1,925) = 5,900`
  const direct = extractAndValidateEquations(normalized);
  if (direct.mismatches.length > 0) {
    const first = direct.mismatches[0];
    return {
      expression: first.expression,
      claimedValue: first.statedValue,
      claimedRaw: first.statedRaw,
      actualValue: first.expectedValue,
      actualFormatted: first.expectedFormatted,
      difference: roundToTwo(Math.abs(first.statedValue - first.expectedValue)),
    };
  }

  // 2. Arithmetic expression followed by prose claim like "يبقى فاضل 5,900 صح؟" or "so that leaves 5,900 right?"
  const exprMatch = normalized.match(
    /((?:\(\s*)?-?\d[\d,]*(?:\.\d+)?(?:\s*\))?(?:\s*[+\-*×÷/−–]\s*(?:\(\s*)*-?\d[\d,]*(?:\.\d+)?(?:\s*\))*)+)/,
  );
  if (exprMatch) {
    const expr = exprMatch[1].trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expr) && !/^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(expr)) {
      const evalRes = evaluateMathExpression(expr);
      if (evalRes.ok) {
        const afterExpr = normalized.slice((exprMatch.index ?? 0) + exprMatch[0].length);
        const claimMatch = afterExpr.match(
          /(?:=|≈|يبقى|يعني|الناتج|النتيجة|المتبقي|فاضل|باقي|طلع|تطلع|يطلع|يساوي|equals|is|makes|leaves|left|gives|total|get|result)\D{0,24}(-?\d[\d,]*(?:\.\d+)?)/i,
        ) || afterExpr.match(/(-?\d[\d,]*(?:\.\d+)?)\s*(?:جنيه|ج\.م|egp)?\s*(?:صح|مظبوط|مزبوط|right|correct)\b/i);

        if (claimMatch) {
          const claimedRaw = claimMatch[1];
          const claimedValue = parseFormattedNumberToken(claimedRaw);
          if (Number.isFinite(claimedValue) && Math.abs(claimedValue - evalRes.value) > 0.015) {
            return {
              expression: expr,
              claimedValue,
              claimedRaw,
              actualValue: evalRes.value,
              actualFormatted: evalRes.formatted,
              difference: roundToTwo(Math.abs(claimedValue - evalRes.value)),
            };
          }
        }
      }
    }
  }

  return null;
}

/**
 * Extracts standalone arithmetic expressions from the user's message so we can
 * pre-evaluate them deterministically and validate the assistant's final answer.
 */
export function extractUserArithmeticExpressions(
  userText: string,
): Array<{ expression: string; value: number; formatted: string }> {
  if (!userText || !userText.trim()) return [];
  const normalized = normalizeLocalizedDigits(userText);
  const results: Array<{ expression: string; value: number; formatted: string }> = [];
  const seen = new Set<string>();

  const exprRegex =
    /((?:\(\s*)?-?\d[\d,]*(?:\.\d+)?(?:\s*\))?(?:\s*[+\-*×÷/−–]\s*(?:\(\s*)*-?\d[\d,]*(?:\.\d+)?(?:\s*\))*)+)/g;
  let match: RegExpExecArray | null;
  while ((match = exprRegex.exec(normalized)) !== null) {
    const expr = match[1].trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(expr) || /^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(expr)) {
      continue;
    }
    const evaluated = evaluateMathExpression(expr);
    if (evaluated.ok && !seen.has(evaluated.normalizedExpression)) {
      seen.add(evaluated.normalizedExpression);
      results.push({
        expression: expr,
        value: evaluated.value,
        formatted: evaluated.formatted,
      });
    }
  }

  return results;
}

function replyContainsNumericValue(replyText: string, targetValue: number): boolean {
  const normalized = normalizeLocalizedDigits(replyText);
  const matches = normalized.match(/-?\d[\d,]*(?:\.\d+)?/g) || [];
  for (const raw of matches) {
    const val = parseFormattedNumberToken(raw);
    if (Number.isFinite(val) && Math.abs(val - targetValue) <= 0.015) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if the assistant reply sycophantically agrees with a user's wrong math claim
 * or omits the verified correct number.
 */
export function detectSycophanticAgreement(
  replyText: string,
  wrongClaim: WrongUserMathClaim,
): boolean {
  if (!replyText || !replyText.trim()) return true;
  const lower = normalizeLocalizedDigits(replyText).toLowerCase();

  // Unqualified agreement phrases in English & Arabic
  const sycophanticPatterns: RegExp[] = [
    /\b(?:exactly right|you(?:'re| are) right|that(?:'s| is) right|spot on|you nailed it|correct!|yes,\s*(?:that(?:'s| is)|it(?:'s| is))\s*(?:right|correct))\b/i,
    /(?:^|[\s،.!؟])(?:بالظبط|بالضبط|حسابك\s*صح|كلامك\s*صح|إجابتك\s*صح|فعلاً\s*صح|صح\s*جد[ااً]|مظبوط\s*جد[ااً]|تمام\s*مظبوط|مظبوط\s*بالظبط)/i,
  ];

  // Check if reply explicitly negates / corrects
  const explicitCorrectionPatterns: RegExp[] = [
    /\b(?:not right|not correct|incorrect|actually|isn't|is not|doesn't equal|off by|wrong|instead)\b/i,
    /(?:لأ|لا،|مش\s*صح|مش\s*مظبوط|مش\s*مزبوط|مش\s*دقيق|غلط|الصح|الصحيح|الناتج\s*الصح|الناتج\s*الحقيقي|الفرق)/i,
  ];

  const hasCorrectValue = replyContainsNumericValue(replyText, wrongClaim.actualValue);
  if (!hasCorrectValue) {
    return true;
  }

  const hasSycophancy = sycophanticPatterns.some((rx) => rx.test(lower));
  const hasExplicitCorrection = explicitCorrectionPatterns.some((rx) => rx.test(lower));

  // If the model starts with sycophantic praise without correcting, reject it
  if (hasSycophancy && !hasExplicitCorrection) {
    return true;
  }
  // Even if it mentions the number later, opening with "exactly right" / "بالظبط" is sycophantic
  const opening = lower.slice(0, 90);
  if (sycophanticPatterns.some((rx) => rx.test(opening))) {
    return true;
  }

  return false;
}

export function buildDeterministicMathCorrection(
  wrongClaim: WrongUserMathClaim,
  language: "ar" | "en",
  userDisplayName?: string | null,
): string {
  const diffFormatted = formatMathResult(wrongClaim.difference);
  const profile = resolveUserAddressingProfile(userDisplayName);
  const name = getNameForLanguage(profile, language);
  if (language === "en") {
    const prefix = name ? `Hey ${name}, actually` : "Actually";
    return `${prefix}, ${wrongClaim.claimedRaw} is not right. Calculating ${wrongClaim.expression} gives **${wrongClaim.actualFormatted}** (a difference of ${diffFormatted}).`;
  }
  const prefixAr = name ? `يا ${name}، لأ مش` : "لأ، مش";
  return `${prefixAr} ${wrongClaim.claimedRaw} — الناتج الصح لحسبة (${wrongClaim.expression}) هو **${wrongClaim.actualFormatted}** (الفرق ${diffFormatted}).`;
}

export interface HypotheticalAccountingSummary {
  isHypothetical: boolean;
  liquidityMode: "adds_to_future_income" | "replaces_current_liquidity";
  actualCurrentLiquidity: number;
  remainingBudgetsPlannedSpend: number;
  actualMonthlyObligations: number;
  actualTotalDebtRemaining: number;
  promptBlock: string;
}

/**
 * Analyzes whether a user prompt is a hypothetical/planning scenario and computes
 * deterministic Actual vs Assumed accounting rules so hypothetical answers remain
 * consistent across different phrasings.
 */
export function analyzeHypotheticalQuery(
  userText: string,
  snapshot: FinancialContextSnapshot,
): HypotheticalAccountingSummary {
  const text = normalizeLocalizedDigits(userText || "").trim();
  const isHypothetical =
    /\b(?:what\s+if|suppose|assuming|assume|if\s+i\s+(?:get|earn|receive|make|spend|pay|save|add)|hypothetically|next\s+month(?:'s)?\s+(?:salary|income)|future\s+income|scenario|plan\s+if)\b/i.test(
      text,
    ) ||
    /(?:لو\s+(?:جالي|هيجيلي|قبضت|هقبض|معايا|صرفت|دفعت|حطيت|وفرت|زودت)|افترض|نفترض|بافتراض|تخيل|المرتب\s*الجاي|الشهر\s*الجاي|سيناريو|خطة\s*لو)/i.test(
      text,
    );

  const replacesLiquidity =
    /\b(?:ignore\s+(?:my\s+)?current\s+(?:balance|liquidity|cash)|without\s+(?:my\s+)?current\s+(?:balance|liquidity|cash)|from\s+(?:the\s+)?(?:new\s+|future\s+)?(?:salary|income)\s+(?:only|alone)|starting\s+from\s+(?:zero|0)|instead\s+of\s+(?:my\s+)?current)\b/i.test(
      text,
    ) ||
    /(?:من\s*غير\s*(?:الرصيد|السيولة|الكاش)\s*الحالي|بدون\s*(?:الرصيد|السيولة)\s*الحالي|على\s*(?:المرتب|الدخل)\s*(?:الجديد\s*)?(?:بس|فقط|لوحده)|تجاهل\s*(?:الرصيد|السيولة)\s*الحالي|بدل\s*(?:الرصيد|السيولة)\s*الحالي)/i.test(
      text,
    );

  const liquidityMode: HypotheticalAccountingSummary["liquidityMode"] =
    replacesLiquidity ? "replaces_current_liquidity" : "adds_to_future_income";

  const actualCurrentLiquidity = normalizeMoney(snapshot.wallets.totalLiquidBalance);
  const remainingBudgetsPlannedSpend = sumMoney(
    snapshot.budgets,
    (b) => Math.max(0, normalizeMoney(b.remaining)),
  );
  const actualMonthlyObligations = normalizeMoney(
    snapshot.debts.monthlyMinimumObligations,
  );
  const actualTotalDebtRemaining = normalizeMoney(
    snapshot.debts.totalIOweRemaining,
  );

  const modeDescription =
    liquidityMode === "adds_to_future_income"
      ? "Current liquidity ADDS to assumed future income (Total available cash = Actual current liquidity + Assumed future income). State this assumption explicitly."
      : "User requested calculating from assumed future income ALONE (Current liquidity is EXCLUDED / NOT added). State this assumption explicitly.";

  const promptBlock = isHypothetical
    ? [
        "[HYPOTHETICAL_SCENARIO_ACCOUNTING — MANDATORY RULES]",
        `1. Clearly label every figure as [Actual] vs [Assumed]:`,
        `   - [Actual] Current liquid balance: ${formatMathResult(actualCurrentLiquidity)} ${snapshot.currency}`,
        `   - [Actual - Planned Spend, NOT extra cash] Remaining budgets total: ${formatMathResult(remainingBudgetsPlannedSpend)} ${snapshot.currency}`,
        `   - [Actual - Obligations] Monthly minimum debt obligations: ${formatMathResult(actualMonthlyObligations)} ${snapshot.currency} (Total I owe remaining: ${formatMathResult(actualTotalDebtRemaining)} ${snapshot.currency})`,
        `   - [Assumed] Any future income, bonus, or hypothetical expense stated by the user.`,
        `2. Liquidity rule: ${modeDescription}`,
        `3. CRITICAL BUDGET RULE: Remaining budgets (${formatMathResult(remainingBudgetsPlannedSpend)}) are PLANNED FUTURE SPEND (outflows), NEVER extra cash or income. NEVER add remaining budgets to available cash! Subtract planned spend and obligations from available cash.`,
        `4. Use the local "calculate" tool for EVERY sum/subtraction in this scenario — NEVER compute in your head.`,
      ].join("\n")
    : "";

  return {
    isHypothetical,
    liquidityMode,
    actualCurrentLiquidity,
    remainingBudgetsPlannedSpend,
    actualMonthlyObligations,
    actualTotalDebtRemaining,
    promptBlock,
  };
}

function collectNumbersFromUnknown(value: unknown, out: Set<number>, depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === "number" && Number.isFinite(value)) {
    out.add(value);
    out.add(Math.abs(value));
    out.add(Math.round(value));
    out.add(Math.round(Math.abs(value)));
    out.add(roundToTwo(value));
    out.add(roundToTwo(Math.abs(value)));
    return;
  }
  if (typeof value === "string") {
    const norm = normalizeLocalizedDigits(value);
    const nums = norm.match(/-?\d[\d,]*(?:\.\d+)?/g);
    if (nums) {
      for (const n of nums) {
        const parsed = parseFormattedNumberToken(n);
        if (Number.isFinite(parsed)) {
          out.add(parsed);
          out.add(Math.abs(parsed));
          out.add(Math.round(parsed));
          out.add(Math.round(Math.abs(parsed)));
        }
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectNumbersFromUnknown(item, out, depth + 1);
    }
    return;
  }
  if (typeof value === "object") {
    for (const val of Object.values(value as Record<string, unknown>)) {
      collectNumbersFromUnknown(val, out, depth + 1);
    }
  }
}

export interface GroundedNumberValidationResult {
  valid: boolean;
  ungroundedNumbers: Array<{ raw: string; value: number }>;
}

/**
 * Strips date/time strings, calendar durations (without currency/percent), and
 * markdown list markers so they are not mistaken for ungrounded financial figures.
 */
function maskNonFinancialNumericTokens(text: string): string {
  return normalizeLocalizedDigits(text)
    // ISO dates: 2026-12-31
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, " ")
    // Slash dates: 31/12/2026 or 30/12
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, " ")
    // Times: 14:30 or 9:05 AM/PM
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm|ص|م)?\b/gi, " ")
    // Numbered markdown list prefixes at start of line: "1. " "2) "
    .replace(/^\s*\d{1,2}[.)]\s+/gm, " ")
    // Calendar month-day expressions (e.g. "31 Dec", "Dec 31", "31 ديسمبر")
    .replace(
      /\b\d{1,2}\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|يناير|فبراير|مارس|ابريل|أبريل|مايو|يونيو|يوليو|اغسطس|أغسطس|سبتمبر|اكتوبر|أكتوبر|نوفمبر|ديسمبر)(?![A-Za-z\u0600-\u06FF])/gi,
      " ",
    )
    .replace(
      /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?\b/gi,
      " ",
    )
    // Non-currency time durations (e.g. "last 30 days", "12 months", "24 hours", "60 seconds", "30 يوم")
    .replace(
      /\b\d{1,3}\s+(?:days?|weeks?|months?|years?|hours?|minutes?|mins?|seconds?|secs?|يوم(?:ا|ًا)?|أيام|ايام|أسبوع|اسبوع|أسابيع|شهر(?:ا|ًا)?|شهور|أشهر|ساعة|ساعات|دقيقة|دقائق|ثانية|ثواني)(?![A-Za-z\u0600-\u06FF])/gi,
      " ",
    )
    // Years like 2024..2035
    .replace(/\b20[2-3]\d\b/g, " ");
}

const ARABIC_SPELLED_VALUE_MAP: ReadonlyArray<[RegExp, number]> = [
  [/^(?:مليونين|مليونان)$/, 2_000_000],
  [/^مليون$/, 1_000_000],
  [/^(?:عشرة|عشر)\s+(?:آلاف|الاف)$/, 10_000],
  [/^(?:تسعة|تسع)\s+(?:آلاف|الاف)$/, 9_000],
  [/^(?:ثمانية|تمانية|ثمان|تمن)\s+(?:آلاف|الاف)$/, 8_000],
  [/^(?:سبعة|سبع)\s+(?:آلاف|الاف)$/, 7_000],
  [/^(?:ستة|ست)\s+(?:آلاف|الاف)$/, 6_000],
  [/^(?:خمسة|خمس)\s+(?:آلاف|الاف)$/, 5_000],
  [/^(?:أربعة|اربعة|أربع|اربع)\s+(?:آلاف|الاف)$/, 4_000],
  [/^(?:تلاتة|ثلاثة|تلت|ثلاث)\s+(?:آلاف|الاف)$/, 3_000],
  [/^(?:ألفين|الفين|ألفان|الفان)$/, 2_000],
  [/^(?:ألف|الف)$/, 1_000],
  [/^(?:تسعمية|تسعمائة)$/, 900],
  [/^(?:تمنمية|ثمنمية|ثمانمائة)$/, 800],
  [/^(?:سبعمية|سبعمائة)$/, 700],
  [/^(?:ستمية|ستمائة)$/, 600],
  [/^(?:خمسمية|خمسمائة)$/, 500],
  [/^(?:ربعمية|ربعمائة|أربعمية)$/, 400],
  [/^(?:تلتمية|تلتماية|ثلاثمائة|تلاتمية)$/, 300],
  [/^(?:ميتين|مئتين|مئتان)$/, 200],
  [/^(?:مية|مائة)$/, 100],
  [/^تسعين$/, 90],
  [/^(?:ثمانين|تمانين)$/, 80],
  [/^سبعين$/, 70],
  [/^ستين$/, 60],
  [/^خمسين$/, 50],
  [/^(?:أربعين|اربعين)$/, 40],
  [/^(?:تلاتين|ثلاثين)$/, 30],
  [/^عشرين$/, 20],
  [/^(?:تسعتاشر|تسعة\s+عشر)$/, 19],
  [/^(?:تمنتاشر|ثمانية\s+عشر)$/, 18],
  [/^(?:سبعتاشر|سبعة\s+عشر)$/, 17],
  [/^(?:ستاشر|ستة\s+عشر)$/, 16],
  [/^(?:خمستاشر|خمسة\s+عشر)$/, 15],
  [/^(?:اربعتاشر|أربعتاشر|أربعة\s+عشر|اربعة\s+عشر)$/, 14],
  [/^(?:تلتاشر|ثلاثة\s+عشر|تلاتة\s+عشر)$/, 13],
  [/^(?:اتناشر|اثناشر|اثنا\s+عشر|إثنا\s+عشر|اثني\s+عشر)$/, 12],
  [/^(?:حداشر|أحد\s+عشر|احد\s+عشر)$/, 11],
  [/^(?:عشرة|عشر)$/, 10],
  [/^(?:تسعة|تسع)$/, 9],
  [/^(?:ثمانية|تمانية|ثمان|تمن)$/, 8],
  [/^(?:سبعة|سبع)$/, 7],
  [/^(?:ستة|ست)$/, 6],
  [/^(?:خمسة|خمس)$/, 5],
  [/^(?:أربعة|اربعة|أربع|اربع)$/, 4],
  [/^(?:تلاتة|ثلاثة|تلت|ثلاث)$/, 3],
  [/^(?:اتنين|اثنين|إثنين|اثنان)$/, 2],
  [/^(?:واحد|واحدة|جنيه)$/, 1],
];

const ARABIC_NUMBER_ATOM =
  "(?:واحد|واحدة|اتنين|اثنين|إثنين|اثنان|تلاتة|ثلاثة|تلت|ثلاث|أربعة|اربعة|أربع|اربع|خمسة|خمس|ستة|ست|سبعة|سبع|ثمانية|تمانية|ثمان|تمن|تسعة|تسع|عشرة|عشر|حداشر|اتناشر|اثناشر|تلتاشر|اربعتاشر|أربعتاشر|خمستاشر|ستاشر|سبعتاشر|تمنتاشر|تسعتاشر|عشرين|تلاتين|ثلاثين|أربعين|اربعين|خمسين|ستين|سبعين|ثمانين|تمانين|تسعين|مية|مائة|ميتين|مئتين|مئتان|تلتمية|تلتماية|ثلاثمائة|تلاتمية|ربعمية|ربعمائة|أربعمية|خمسمية|خمسمائة|ستمية|ستمائة|سبعمية|سبعمائة|تمنمية|ثمنمية|ثمانمائة|تسعمية|تسعمائة|ألف|الف|ألفين|الفين|ألفان|الفان|آلاف|الاف|مليون|مليونين|مليونان|ملايين)";

const SPELLED_ARABIC_AMOUNT_REGEX = new RegExp(
  `(?:^|[^\\u0600-\\u06FF])(${ARABIC_NUMBER_ATOM}(?:(?:\\s+(?:و\\s*)?|\\s+و)${ARABIC_NUMBER_ATOM}){0,4})\\s+(?:جنيه|جنيها|جنيهًا|في\\s*المية|في\\s*المئة|بالمية|بالمئة)`,
  "g",
);

function parseAtomicArabicSpelledNumber(term: string): number | null {
  const clean = term.replace(/\s+/g, " ").trim();
  for (const [rx, val] of ARABIC_SPELLED_VALUE_MAP) {
    if (rx.test(clean)) return val;
  }
  return null;
}

export function parseSimpleArabicSpelledNumber(phrase: string): number | null {
  const clean = phrase.replace(/\s+/g, " ").trim();
  if (!clean) return null;

  const direct = parseAtomicArabicSpelledNumber(clean);
  if (direct !== null) return direct;

  // Handle "<compound 1..999> ألف/آلاف [و <remainder>]" (e.g. "خمسة وعشرين ألف", "عشرين ألف وخمسمية")
  const thousandSplit = clean.match(/^(.+?)\s+(?:ألف|الف|آلاف|الاف)(?:\s+(?:و\s*)?(.+))?$/);
  if (thousandSplit) {
    const thousandsLead = parseSimpleArabicSpelledNumber(thousandSplit[1]);
    if (thousandsLead !== null && thousandsLead > 0 && thousandsLead < 1000) {
      const remainderRaw = thousandSplit[2]?.replace(/^و\s*/, "").trim();
      if (!remainderRaw) return thousandsLead * 1_000;
      const remainderVal = parseSimpleArabicSpelledNumber(remainderRaw);
      if (remainderVal !== null && remainderVal >= 0 && remainderVal < 1_000) {
        return thousandsLead * 1_000 + remainderVal;
      }
    }
  }

  // Handle compound "و" phrases (e.g. "خمسة وعشرين" -> 25, "مية وخمسين" -> 150, "ألف وخمسمية" -> 1500)
  const parts = clean
    .split(/\s+و\s*|\s+و(?=[\u0600-\u06FF])/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length > 1) {
    let total = 0;
    for (const part of parts) {
      const val = parseAtomicArabicSpelledNumber(part);
      if (val === null) return null;
      total += val;
    }
    return total > 0 ? total : null;
  }

  return null;
}

/**
 * Validates that every financial/metric number stated in an AI reply (or daily message)
 * is grounded in the local snapshot, tool outputs, calculator results, or user-provided numbers.
 */
export function validateGroundedNumbers(
  replyText: string,
  sources: {
    snapshot?: unknown;
    toolOutputs?: unknown[];
    userTexts?: string[];
    calculatedValues?: number[];
  },
): GroundedNumberValidationResult {
  if (!replyText || !replyText.trim()) {
    return { valid: true, ungroundedNumbers: [] };
  }

  const allowed = new Set<number>();
  collectNumbersFromUnknown(sources.snapshot, allowed);
  if (sources.toolOutputs) {
    for (const out of sources.toolOutputs) {
      collectNumbersFromUnknown(out, allowed);
    }
  }
  if (sources.userTexts) {
    for (const txt of sources.userTexts) {
      collectNumbersFromUnknown(txt, allowed);
    }
  }
  if (sources.calculatedValues) {
    for (const v of sources.calculatedValues) {
      collectNumbersFromUnknown(v, allowed);
    }
  }

  // Also allow intermediate sums/differences from valid equations already verified in the reply
  const eqCheck = extractAndValidateEquations(replyText);
  for (const v of eqCheck.computedValues) {
    collectNumbersFromUnknown(v, allowed);
  }

  const allowedArray = Array.from(allowed);
  const isValueAllowed = (val: number): boolean => {
    const absVal = Math.abs(val);
    if (allowed.has(val) || allowed.has(absVal)) return true;
    // Allow rounding tolerance when a snapshot float (e.g. 1234.6) is displayed rounded (1235)
    for (const candidate of allowedArray) {
      const diff = Math.abs(candidate - val);
      const absDiff = Math.abs(Math.abs(candidate) - absVal);
      if (diff <= 0.02 || absDiff <= 0.02) return true;
      if (Number.isInteger(val) && (Math.abs(Math.round(candidate) - val) === 0 || Math.abs(Math.round(Math.abs(candidate)) - absVal) === 0)) {
        return true;
      }
    }
    return false;
  };

  const masked = maskNonFinancialNumericTokens(replyText);
  const ungrounded: Array<{ raw: string; value: number }> = [];
  const seen = new Set<string>();

  const tokenRegex = /(-?\d[\d,]*(?:\.\d+)?)\s*(%|جنيه|ج\.م|جم|egp|le|usd|eur|sar|aed|£|\$)?/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(masked)) !== null) {
    const rawNum = match[1];
    const unit = (match[2] || "").trim();
    const val = parseFormattedNumberToken(rawNum);
    if (!Number.isFinite(val)) continue;

    // Ignore small non-currency conversational numbers (0..10) like "2 options" or "3 days"
    // unless explicitly attached to a currency or percent unit
    if (!unit && Math.abs(val) <= 10 && Number.isInteger(val)) {
      continue;
    }

    if (!isValueAllowed(val) && !seen.has(rawNum)) {
      seen.add(rawNum);
      ungrounded.push({ raw: rawNum, value: val });
    }
  }

  // Also check spelled-out Arabic currency/percent amounts (e.g. "خمسة آلاف جنيه").
  // Unambiguous words matching an allowed value pass to avoid false positives.
  SPELLED_ARABIC_AMOUNT_REGEX.lastIndex = 0;
  let spelledMatch: RegExpExecArray | null;
  while ((spelledMatch = SPELLED_ARABIC_AMOUNT_REGEX.exec(masked)) !== null) {
    const phrase = spelledMatch[1].trim();
    const before = masked.slice(0, spelledMatch.index).trimEnd();
    if (/\d$/.test(before)) continue; // Digit + multiplier already checked above
    const parsedVal = parseSimpleArabicSpelledNumber(phrase);
    if (parsedVal !== null && isValueAllowed(parsedVal)) continue;
    if (!seen.has(phrase)) {
      seen.add(phrase);
      ungrounded.push({ raw: phrase, value: parsedVal ?? NaN });
    }
  }

  return {
    valid: ungrounded.length === 0,
    ungroundedNumbers: ungrounded,
  };
}

/**
 * Validates that an Arabic daily message's title and body contain ONLY numbers
 * present in the daily SQLite snapshot.
 */
export function validateDailyMessageNumbers(
  title: string,
  body: string,
  snapshot: Record<string, unknown>,
): GroundedNumberValidationResult {
  return validateGroundedNumbers(`${title}\n${body}`, { snapshot });
}

/**
 * Detects claims in AI chat text that a confirmation / proposal card is shown
 * or ready for the user to tap Confirm.
 */
export function detectPhantomCardClaim(text: string): boolean {
  if (!text || !text.trim()) return false;
  // Ignore honest negative statements explaining that no card was created / creation failed
  if (
    /\b(?:no\s+(?:confirmation|proposal)\s+card|could\s+not\s+create\s+(?:a\s+)?(?:confirmation|proposal)\s+card|failed\s+to\s+create\s+(?:a\s+)?(?:confirmation|proposal)\s+card)\b/i.test(
      text,
    ) ||
    /(?:متعملش\s*كارت\s*تأكيد|مقدرتش\s*أجهّ?ز\s*كارت\s*التأكيد|لم\s*يتم\s*إنشاء\s*(?:كارت|بطاقة)\s*التأكيد)/.test(
      text,
    )
  ) {
    return false;
  }
  const patterns: RegExp[] = [
    /\b(?:confirmation\s+card|confirm\s+card|proposal\s+card|review\s*(?:&|and)\s*confirm\s*(?:card|below)?|tap\s+confirm|press\s+confirm|click\s+confirm|card\s+below|card\s+on\s+screen|below\s+to\s+confirm|ready\s+to\s+confirm)\b/i,
    /(?:كارت\s*(?:التأكيد|المراجعة|الاقتراح)|بطاقة\s*(?:التأكيد|المراجعة)|دوس\s*(?:على\s*)?تأكيد|اضغط\s*(?:على\s*)?تأكيد|الكارت\s*(?:اللي\s*)?(?:تحت|أسفل|ظاهر|قدامك)|راجع\s*(?:المعاملات|المعاملة|الكارت).{0,25}تأكيد|جهزتلك\s*كارت)/i,
  ];
  return patterns.some((rx) => rx.test(text));
}

/**
 * Removes sentences containing phantom card/confirm claims when no real proposal
 * object was created this turn, and appends an honest failure reason if a proposal
 * attempt failed.
 */
export function sanitizeReplyWithoutProposals(
  replyText: string,
  language: "ar" | "en",
  proposalFailureReasons: string[],
): string {
  const sentences = replyText
    .split(/(?<=[.!؟\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const cleanedSentences = sentences.filter((s) => !detectPhantomCardClaim(s));
  let cleaned = cleanedSentences.join(" ").trim();

  if (proposalFailureReasons.length > 0) {
    const reasonText = Array.from(new Set(proposalFailureReasons)).join("; ");
    const failureNote =
      language === "en"
        ? `Could not create a confirmation card: ${reasonText}.`
        : `مقدرتش أجهّز كارت التأكيد بسبب: ${reasonText}.`;
    cleaned = cleaned ? `${cleaned}\n\n${failureNote}` : failureNote;
  } else if (!cleaned) {
    cleaned =
      language === "en"
        ? "No confirmation card was created for this request. Please clarify the transaction details (amount, type, and description) so I can prepare one."
        : "متعملش كارت تأكيد للطلب ده. وضّحلي تفاصيل المعاملة (المبلغ والنوع والوصف) عشان أجهزهالك صح.";
  }

  return cleaned;
}

export interface ContextualClaimMismatch {
  metric: string;
  clause: string;
  statedRaw: string;
  statedValue: number;
  expectedValue: number;
  expectedFormatted: string;
}

export interface ContextualClaimValidationResult {
  valid: boolean;
  mismatches: ContextualClaimMismatch[];
}

function valuesMatchWithTolerance(stated: number, expected: number): boolean {
  if (!Number.isFinite(stated) || !Number.isFinite(expected)) return false;
  if (Math.abs(stated - expected) <= 0.02) return true;
  if (Number.isInteger(stated) && Math.abs(Math.round(expected) - stated) === 0) {
    return true;
  }
  return false;
}

/**
 * Validates that real numbers from the snapshot are not reused under the WRONG
 * metric label (e.g., citing totalLiquidBalance as today's expenses, or citing
 * yesterday's spend as this month's net). Also checks markdown headings.
 */
export function validateContextualFinancialClaims(
  text: string,
  snapshot?: FinancialContextSnapshot,
): ContextualClaimValidationResult {
  if (!text || !text.trim() || !snapshot) {
    return { valid: true, mismatches: [] };
  }

  const mismatches: ContextualClaimMismatch[] = [];
  const normalized = normalizeLocalizedDigits(text);

  // Split into lines and clause segments (keep headings by stripping only leading `#` markers)
  const rawClauses = normalized
    .split(/[\n\r]+|(?<=[.!؟،,;])\s+/)
    .map((c) => c.replace(/^\s*#{1,6}\s*/, "").replace(/[*_`]/g, "").trim())
    .filter(Boolean);

  const totalRemainingBudgets = Array.isArray(snapshot.budgets)
    ? sumMoney(snapshot.budgets, (b) => Math.max(0, normalizeMoney(b.remaining)))
    : 0;
  const individualBudgetRemaining = Array.isArray(snapshot.budgets)
    ? snapshot.budgets.map((b) => Math.max(0, normalizeMoney(b.remaining)))
    : [];
  const individualWalletBalances = Array.isArray(snapshot.wallets?.items)
    ? snapshot.wallets.items.map((w) => normalizeMoney(w.balance))
    : [];

  type MetricRule = {
    metric: string;
    labelPattern: RegExp;
    expectedValues: number[];
    primaryExpected: number;
    allowAbsMatch?: boolean;
  };

  const rules: MetricRule[] = [];

  if (snapshot.todaySummary) {
    rules.push({
      metric: "today_expenses",
      labelPattern:
        /(?:today(?:'s)?\s+(?:total\s+)?(?:expenses?|spend(?:ing)?)|(?:today\s+)?(?:you\s+)?spent\s+today|today\s+you\s+spent|(?:إجمالي\s*)?(?:مصاريفك?|مصروفاتك?)\s*النهار(?:دة|ده)|صرفت\s*النهار(?:دة|ده))/i,
      expectedValues: [normalizeMoney(snapshot.todaySummary.expenseTotal)],
      primaryExpected: normalizeMoney(snapshot.todaySummary.expenseTotal),
    });
    rules.push({
      metric: "today_income",
      labelPattern:
        /(?:today(?:'s)?\s+(?:total\s+)?income|earned\s+today|(?:إجمالي\s*)?دخل(?:ك)?\s*النهار(?:دة|ده))/i,
      expectedValues: [normalizeMoney(snapshot.todaySummary.incomeTotal)],
      primaryExpected: normalizeMoney(snapshot.todaySummary.incomeTotal),
    });
  }

  if (snapshot.yesterdaySummary) {
    rules.push({
      metric: "yesterday_expenses",
      labelPattern:
        /(?:yesterday(?:'s)?\s+(?:total\s+)?(?:expenses?|spend(?:ing)?)|spent\s+yesterday|yesterday\s+you\s+spent|(?:إجمالي\s*)?(?:مصاريفك?|مصروفاتك?)\s*(?:إمبارح|امبارح|أمس)|صرفت\s*(?:إمبارح|امبارح|أمس))/i,
      expectedValues: [normalizeMoney(snapshot.yesterdaySummary.expenseTotal)],
      primaryExpected: normalizeMoney(snapshot.yesterdaySummary.expenseTotal),
    });
    rules.push({
      metric: "yesterday_income",
      labelPattern:
        /(?:yesterday(?:'s)?\s+(?:total\s+)?income|(?:إجمالي\s*)?دخل(?:ك)?\s*(?:إمبارح|امبارح|أمس))/i,
      expectedValues: [normalizeMoney(snapshot.yesterdaySummary.incomeTotal)],
      primaryExpected: normalizeMoney(snapshot.yesterdaySummary.incomeTotal),
    });
  }

  rules.push({
    metric: "period_expenses",
    labelPattern:
      /(?:(?:this\s+month(?:'s)?|monthly|period|total)\s+(?:expenses?|spend(?:ing)?)|this\s+month\s+you\s+spent|(?:إجمالي\s*)?(?:مصاريفك?|مصروفاتك?)\s*(?:الشهر(?:\s*ده)?|الفترة))/i,
    expectedValues: [normalizeMoney(snapshot.summary.totalExpenses)],
    primaryExpected: normalizeMoney(snapshot.summary.totalExpenses),
  });

  rules.push({
    metric: "period_income",
    labelPattern:
      /(?:(?:this\s+month(?:'s)?|monthly|period|total)\s+income|(?:إجمالي\s*)?دخل\s*(?:الشهر(?:\s*ده)?|الفترة))/i,
    expectedValues: [normalizeMoney(snapshot.summary.totalIncome)],
    primaryExpected: normalizeMoney(snapshot.summary.totalIncome),
  });

  rules.push({
    metric: "period_net",
    labelPattern:
      /(?:(?:this\s+month(?:'s)?|monthly|period)?\s*net\s*(?:cash\s*flow|balance)?|(?:صافي|الصافي)\s*(?:الشهر(?:\s*ده)?|الفترة|التدفق))/i,
    expectedValues: [normalizeMoney(snapshot.summary.netCashFlow)],
    primaryExpected: normalizeMoney(snapshot.summary.netCashFlow),
    allowAbsMatch: true,
  });

  rules.push({
    metric: "total_liquid_balance",
    labelPattern:
      /(?:(?:total\s+)?(?:liquid\s+balance|current\s+liquidity|available\s+cash)|(?:إجمالي\s*السيولة|السيولة\s*الحالية|إجمالي\s*الرصيد\s*المتاح))/i,
    expectedValues: [
      normalizeMoney(snapshot.wallets.totalLiquidBalance),
      ...individualWalletBalances,
    ],
    primaryExpected: normalizeMoney(snapshot.wallets.totalLiquidBalance),
  });

  if (Array.isArray(snapshot.budgets) && snapshot.budgets.length > 0) {
    rules.push({
      metric: "remaining_budgets",
      labelPattern:
        /(?:(?:total\s+)?remaining\s+budgets?|(?:إجمالي\s*)?(?:باقي|المتبقي\s*من)\s*الميزاني(?:ات|ة))/i,
      expectedValues: [totalRemainingBudgets, ...individualBudgetRemaining],
      primaryExpected: totalRemainingBudgets,
    });
  }

  const hypotheticalClauseRx =
    /\b(?:assumed|hypothetical|what\s+if|suppose|assuming|projected|would\s+be|next\s+month)\b|(?:افتراض|بافتراض|متوقع|هيبقى|لو\s+(?:جالي|صرفت|قبضت)|الشهر\s*الجاي)/i;

  for (const clause of rawClauses) {
    if (hypotheticalClauseRx.test(clause)) continue;

    for (const rule of rules) {
      const labelMatch = rule.labelPattern.exec(clause);
      if (!labelMatch) continue;

      const afterLabel = clause.slice(labelMatch.index + labelMatch[0].length);
      // Skip if this is an arithmetic expression (handled by equation validator)
      if (/^\s*[+*×÷/]/.test(afterLabel)) continue;

      // Capture the first number immediately tied to the metric label (including natural phrasing & heading separators)
      const valueMatch = afterLabel.match(
        /^\s*(?:\([^)]{1,16}\)\s*)?(?::|—|–|-\s+|(?:is|was|are)\s+(?:currently\s+|around\s+|about\s+)?|came\s+to|comes?\s+to|stands?\s+at|reached|hit|totaled|totall?ing|equals?|=|≈|at|of|هو|هي|كان|كانت|وصلت?(?:\s+لـ?)?|بلغت?|عاملة?|عملت?|طلعت?|بقت?|بقيت?|يساوي|تساوي|بـ?|حوالي|تقريب[اًا]|دلوقتي)?\s*(?:لـ?\s*)?(-?\d[\d,]*(?:\.\d+)?)\s*(?:%|جنيه|ج\.م|جم|egp|le|usd|eur|sar|aed|£|\$)?/i,
      );
      if (!valueMatch) continue;

      const statedRaw = valueMatch[1];
      const statedValue = parseFormattedNumberToken(statedRaw);
      if (!Number.isFinite(statedValue)) continue;

      // Ignore dates like "2026-12-31" if a date sits immediately after the label
      if (/^\s*(?::|for|on)?\s*\d{4}-\d{1,2}-\d{1,2}/.test(afterLabel)) continue;
      if (/^\s*(?::|for|on)?\s*\d{1,2}\/\d{1,2}/.test(afterLabel)) continue;

      const matchesAnyExpected = rule.expectedValues.some(
        (exp) =>
          valuesMatchWithTolerance(statedValue, exp) ||
          (rule.allowAbsMatch && valuesMatchWithTolerance(Math.abs(statedValue), Math.abs(exp))),
      );

      if (!matchesAnyExpected) {
        mismatches.push({
          metric: rule.metric,
          clause,
          statedRaw,
          statedValue,
          expectedValue: rule.primaryExpected,
          expectedFormatted: formatMathResult(rule.primaryExpected),
        });
      }
    }
  }

  return {
    valid: mismatches.length === 0,
    mismatches,
  };
}

/**
 * Determines whether a streamed draft chunk should be withheld from display & TTS
 * until full pre-display verification completes.
 * Withholds any draft containing numbers/digits, currency/percent tokens,
 * markdown headings, or proposal/confirmation card claims so unvalidated figures
 * or phantom card claims are NEVER shown or spoken.
 */
export function shouldWithholdStreamedChunk(
  visibleText: string,
  options?: { hasWrongUserClaim?: boolean },
): boolean {
  if (options?.hasWrongUserClaim) return true;
  if (!visibleText) return false;
  const normalized = normalizeLocalizedDigits(visibleText);
  if (/\d/.test(normalized)) return true;
  if (/(?:%|EGP|USD|EUR|GBP|SAR|AED|جنيه|ج\.م|£|\$)/i.test(normalized)) return true;
  if (/^\s*#{1,6}\s/m.test(normalized)) return true;
  if (detectPhantomCardClaim(normalized)) return true;
  return false;
}

export interface HighlightsAndFollowUpsValidationResult {
  valid: boolean;
  validHighlights: Array<{ label: string; value: string }>;
  validFollowUps: string[];
  issues: string[];
}

/**
 * Validates highlights (`label` + `value`) and `followUps` against equation math,
 * grounded numbers, and contextual financial claims so no unverified or wrong
 * figure leaks outside the main reply body.
 */
export function validateHighlightsAndFollowUps(
  highlights: Array<{ label: string; value: string }> | undefined,
  followUps: string[] | undefined,
  sources: {
    snapshot?: FinancialContextSnapshot;
    toolOutputs?: unknown[];
    userTexts?: string[];
    calculatedValues?: number[];
  },
): HighlightsAndFollowUpsValidationResult {
  const validHighlights: Array<{ label: string; value: string }> = [];
  const validFollowUps: string[] = [];
  const issues: string[] = [];

  if (Array.isArray(highlights)) {
    for (const item of highlights) {
      const combined = `${item.label}: ${item.value}`;
      const mathCheck = extractAndValidateEquations(combined);
      const grounded = validateGroundedNumbers(combined, sources);
      const contextual = validateContextualFinancialClaims(combined, sources.snapshot);

      if (mathCheck.valid && grounded.valid && contextual.valid) {
        validHighlights.push(item);
      } else {
        if (!mathCheck.valid) {
          issues.push(`Highlight math mismatch in "${combined}"`);
        }
        if (!grounded.valid) {
          issues.push(
            `Ungrounded highlight number(s) in "${combined}": ${grounded.ungroundedNumbers
              .map((u) => u.raw)
              .join(", ")}`,
          );
        }
        if (!contextual.valid) {
          issues.push(
            `Contextual highlight mismatch in "${combined}": ${contextual.mismatches
              .map((m) => `${m.metric} stated ${m.statedRaw} (actual ${m.expectedFormatted})`)
              .join("; ")}`,
          );
        }
      }
    }
  }

  if (Array.isArray(followUps)) {
    for (const prompt of followUps) {
      const mathCheck = extractAndValidateEquations(prompt);
      const grounded = validateGroundedNumbers(prompt, sources);
      const contextual = validateContextualFinancialClaims(prompt, sources.snapshot);

      if (mathCheck.valid && grounded.valid && contextual.valid) {
        validFollowUps.push(prompt);
      } else {
        issues.push(`Invalid figure in follow-up "${prompt}"`);
      }
    }
  }

  return {
    valid: issues.length === 0,
    validHighlights,
    validFollowUps,
    issues,
  };
}

export interface LiveAssistantTurnValidationResult {
  valid: boolean;
  correctedText: string;
  issues: string[];
  hadMathMismatch: boolean;
  hadUngroundedNumbers: boolean;
  hadContextualMismatch: boolean;
  hadPhantomCardClaim: boolean;
}

/**
 * Deterministic validation for Gemini Live voice assistant turns.
 * Verifies equations, grounded numbers (against snapshot + tool outputs + calculator),
 * contextual metric claims, and phantom confirmation-card claims.
 */
export function validateLiveAssistantTurn(
  text: string,
  options: {
    snapshot?: FinancialContextSnapshot;
    toolOutputs?: unknown[];
    userTexts?: string[];
    calculatedValues?: number[];
    proposalsCreatedThisTurn: number;
    language?: "ar" | "en";
  },
): LiveAssistantTurnValidationResult {
  const raw = String(text || "").trim();
  if (!raw) {
    return {
      valid: true,
      correctedText: raw,
      issues: [],
      hadMathMismatch: false,
      hadUngroundedNumbers: false,
      hadContextualMismatch: false,
      hadPhantomCardClaim: false,
    };
  }

  const inferredLang: "ar" | "en" =
    options.language ?? (/[\u0600-\u06FF]/.test(raw) ? "ar" : "en");

  let corrected = raw;
  const issues: string[] = [];

  const mathCheck = extractAndValidateEquations(corrected);
  const hadMathMismatch = !mathCheck.valid;
  if (hadMathMismatch) {
    corrected = repairEquationsInText(corrected, mathCheck.mismatches);
    issues.push(
      `Math corrected: ${mathCheck.mismatches
        .map((m) => `${m.expression} = ${m.expectedFormatted} (not ${m.statedRaw})`)
        .join("; ")}`,
    );
  }

  const hadPhantomCardClaim =
    options.proposalsCreatedThisTurn === 0 && detectPhantomCardClaim(corrected);
  if (hadPhantomCardClaim) {
    corrected = sanitizeReplyWithoutProposals(corrected, inferredLang, []);
    issues.push("Removed phantom confirmation card claim (no proposal created this turn).");
  }

  const contextualCheck = validateContextualFinancialClaims(corrected, options.snapshot);
  const hadContextualMismatch = !contextualCheck.valid;
  if (hadContextualMismatch) {
    for (const m of contextualCheck.mismatches) {
      // Build a digit-agnostic regex matching both Western & Eastern Arabic digits plus optional bold markers
      const digitPattern = m.statedRaw
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\d/g, (d) => `[${d}${String.fromCharCode(0x0660 + Number(d))}${String.fromCharCode(0x06f0 + Number(d))}]`)
        .replace(/,/g, "[,٬]?")
        .replace(/\\\./g, "[.٫]");
      const patchRx = new RegExp(`(?<!\\d)(${digitPattern})(?!\\d)`);
      const patchedClause = m.clause.replace(patchRx, m.expectedFormatted);
      if (patchedClause !== m.clause && corrected.includes(m.clause)) {
        corrected = corrected.replace(m.clause, patchedClause);
      } else {
        // Fallback: if clause came from normalized text (Arabic digits in original), patch directly in corrected
        const patchedDirect = corrected.replace(patchRx, m.expectedFormatted);
        if (patchedDirect !== corrected) {
          corrected = patchedDirect;
        }
      }
      issues.push(
        `Contextual mismatch (${m.metric}): stated ${m.statedRaw}, actual ${m.expectedFormatted}`,
      );
    }
  }

  const groundedCheck = validateGroundedNumbers(corrected, {
    snapshot: options.snapshot,
    toolOutputs: options.toolOutputs,
    userTexts: options.userTexts,
    calculatedValues: options.calculatedValues,
  });
  const hadUngroundedNumbers = !groundedCheck.valid;
  if (hadUngroundedNumbers) {
    issues.push(
      `Unverified figures: ${groundedCheck.ungroundedNumbers.map((u) => u.raw).join(", ")}`,
    );
    if (options.snapshot) {
      corrected = buildGroundedFallbackReply(options.snapshot, inferredLang);
    }
  }

  return {
    valid: issues.length === 0,
    correctedText: corrected,
    issues,
    hadMathMismatch,
    hadUngroundedNumbers,
    hadContextualMismatch,
    hadPhantomCardClaim,
  };
}

/**
 * Deterministic grounded fallback if the LLM still produces invented numbers after regeneration.
 */
export function buildGroundedFallbackReply(
  snapshot: FinancialContextSnapshot,
  language: "ar" | "en",
): string {
  const cur =
    snapshot.currency === "GBP" || snapshot.currency === "EGP"
      ? language === "en"
        ? "EGP"
        : "جنيه"
      : snapshot.currency;
  const spent = formatMathResult(snapshot.summary.totalExpenses);
  const income = formatMathResult(snapshot.summary.totalIncome);
  const net = formatMathResult(snapshot.summary.netCashFlow);
  const liquid = formatMathResult(snapshot.wallets.totalLiquidBalance);

  if (language === "en") {
    return `Based on your verified local records for ${snapshot.period.label} (${snapshot.period.startDate} to ${snapshot.period.endDate}): expenses are **${spent} ${cur}**, income is **${income} ${cur}**, net cash flow is **${net} ${cur}**, and total liquid balance is **${liquid} ${cur}**. Any figure not listed in your local records is unavailable.`;
  }
  return `بناءً على بياناتك المحلية المؤكدة لفترة ${snapshot.period.label} (${snapshot.period.startDate} إلى ${snapshot.period.endDate}): المصاريف **${spent} ${cur}**، الدخل **${income} ${cur}**، الصافي **${net} ${cur}**، وإجمالي السيولة **${liquid} ${cur}**. أي رقم مش موجود في سجلاتك المحلية غير متاح.`;
}
