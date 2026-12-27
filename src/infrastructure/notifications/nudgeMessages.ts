export type NudgeTone = "calm" | "playful" | "direct";

export type NudgeIntent =
  | "cash_capture"
  | "safe_to_spend"
  | "cash_gap_or_silence"
  | "positive_reinforcement"
  | "weekly_review"
  | "payday_or_upcoming";

export type LockScreenDetailLevel = "full" | "minimal";

export interface NudgeTemplate {
  id: string;
  intent: NudgeIntent;
  tone: NudgeTone;
  title: string;
  body: string;
  /** Privacy-safe lock-screen body when lockScreenDetail === "minimal" (hides balances/amounts) */
  minimalBody: string;
}

export interface NudgeTemplateParams {
  today: string;
  safe: string;
  cash: string;
  days: string;
  diff: string;
  cycle: string;
  top: string;
}

/**
 * 54 distinct Egyptian Arabic nudge templates across 6 intents and 3 genuinely distinct tones:
 * - playful (مرح — default): warm, light Egyptian humor, zero guilt
 * - calm (هادي): gentle, grounded, minimal jokes
 * - direct (صريح): crisp numbers, minimal words
 *
 * Every template is backed by real user data (secret wallets strictly excluded).
 * Zero shaming, zero "you forgot again", zero streak guilt.
 */
export const NUDGE_TEMPLATES: ReadonlyArray<NudgeTemplate> = [
  // ── 1. CASH CAPTURE (9 variants: 3 per tone) ─────────────────────────
  {
    id: "cc_playful_1",
    intent: "cash_capture",
    tone: "playful",
    title: "كاش في ثانيتين",
    body: "صرفت كاش النهاردة؟ سجّلها في ثانيتين وخلاص، أنا هظبط الباقي. (مصاريف يومك {today} ج)",
    minimalBody: "صرفت كاش النهاردة؟ سجّلها في ثانيتين وخلاص، أنا هظبط الباقي.",
  },
  {
    id: "cc_playful_2",
    intent: "cash_capture",
    tone: "playful",
    title: "قهوة النهاردة ☕",
    body: "قهوة النهاردة اتسجلت؟ دوسة واحدة وتخلص. معاك {cash} ج كاش في المحفظة.",
    minimalBody: "قهوة النهاردة اتسجلت؟ دوسة واحدة وتخلص.",
  },
  {
    id: "cc_playful_3",
    intent: "cash_capture",
    tone: "playful",
    title: "كاش على الماشي",
    body: "في {cash} ج كاش معاك من آخر سحب. راح منهم حاجة صغيرة قبل ما تتنسي؟",
    minimalBody: "أي مصروف كاش صغير دلوقتي، قبل ما يتنسي؟",
  },
  {
    id: "cc_calm_1",
    intent: "cash_capture",
    tone: "calm",
    title: "متابعة الكاش",
    body: "أي مصروف كاش صغير دلوقتي قبل ما يتنسي؟ إجمالي يومك حالياً {today} ج.",
    minimalBody: "أي مصروف كاش صغير دلوقتي قبل ما يتنسي؟",
  },
  {
    id: "cc_calm_2",
    intent: "cash_capture",
    tone: "calm",
    title: "رصيد محفظة الكاش",
    body: "رصيد الكاش المسجل عندك {cash} ج. لو صرفت حاجة النهاردة تقدر تسجلها بهدوء من هنا.",
    minimalBody: "لو صرفت حاجة كاش النهاردة تقدر تسجلها في لحظة من هنا.",
  },
  {
    id: "cc_calm_3",
    intent: "cash_capture",
    tone: "calm",
    title: "تحديث سريع ليومك",
    body: "سجلنا {today} ج لحد دلوقتي النهاردة. تحب تضيف أي مشوار أو طلب كاش؟",
    minimalBody: "تحب تضيف أي مشوار أو طلب كاش دلوقتي؟",
  },
  {
    id: "cc_direct_1",
    intent: "cash_capture",
    tone: "direct",
    title: "كاش اليوم",
    body: "اليوم: {today} ج • الكاش: {cash} ج. سجّل مصروف كاش بضغطة.",
    minimalBody: "تسجيل كاش سريع بضغطة واحدة.",
  },
  {
    id: "cc_direct_2",
    intent: "cash_capture",
    tone: "direct",
    title: "تسجيل كاش",
    body: "الكاش المتبقي {cash} ج. في مصروف جديد يتسجل؟",
    minimalBody: "في مصروف كاش جديد يتسجل؟",
  },
  {
    id: "cc_direct_3",
    intent: "cash_capture",
    tone: "direct",
    title: "تحديث الكاش",
    body: "مصروفك اليوم {today} ج. أضف أي عملية كاش أو اضغط ما صرفتش.",
    minimalBody: "أضف عملية كاش أو اضغط ما صرفتش النهاردة.",
  },

  // ── 2. SAFE TO SPEND (9 variants: 3 per tone) ────────────────────────
  {
    id: "sts_playful_1",
    intent: "safe_to_spend",
    tone: "playful",
    title: "الرقم الآمن النهاردة",
    body: "تقدر تصرف {safe} ج النهاردة بأمان لحد القبض. صرفت حاجة؟",
    minimalBody: "ميزانيتك ماشية بأمان لحد القبض. صرفت حاجة النهاردة؟",
  },
  {
    id: "sts_playful_2",
    intent: "safe_to_spend",
    tone: "playful",
    title: "أخبار يومك إيه؟",
    body: "يومك لحد دلوقتي {today} ج، والآمن ليك {safe} ج. في حاجة ناقصة تتسجل؟",
    minimalBody: "في حاجة ناقصة تتسجل من مصاريف النهاردة؟",
  },
  {
    id: "sts_playful_3",
    intent: "safe_to_spend",
    tone: "playful",
    title: "ماشي تمام 👌",
    body: "فاضل {days} يوم على القبض وتقدر تصرف {safe} ج يومياً بأمان. كمّل.",
    minimalBody: "فاضل {days} يوم على القبض وميزانيتك ماشية تمام. كمّل.",
  },
  {
    id: "sts_calm_1",
    intent: "safe_to_spend",
    tone: "calm",
    title: "ميزانيتك اليوم",
    body: "الحد الآمن لصرف اليوم هو {safe} ج، ومتبقي {days} يوم في الدورة الحالية.",
    minimalBody: "متبقي {days} يوم في الدورة الحالية. تقدر تراجع مصاريف اليوم بهدوء.",
  },
  {
    id: "sts_calm_2",
    intent: "safe_to_spend",
    tone: "calm",
    title: "ملخص الصرف اليومي",
    body: "صرفت النهاردة {today} ج من إجمالي {cycle} ج في الدورة. لو في مصروف جديد سجّله.",
    minimalBody: "ملخص يومك جاهز. لو في مصروف جديد تقدر تسجله من هنا.",
  },
  {
    id: "sts_calm_3",
    intent: "safe_to_spend",
    tone: "calm",
    title: "توازن دورتك",
    body: "دورتك الحالية عند {cycle} ج، والآمن يومياً {safe} ج لحد يوم القبض.",
    minimalBody: "دورتك الحالية متوازنة لحد يوم القبض.",
  },
  {
    id: "sts_direct_1",
    intent: "safe_to_spend",
    tone: "direct",
    title: "الآمن اليوم",
    body: "آمن اليوم: {safe} ج • صرفت: {today} ج • باقي {days} يوم.",
    minimalBody: "باقي {days} يوم على القبض. اضغط لتسجيل مصروف.",
  },
  {
    id: "sts_direct_2",
    intent: "safe_to_spend",
    tone: "direct",
    title: "حالة الدورة",
    body: "إجمالي الدورة: {cycle} ج • المتاح يومياً: {safe} ج.",
    minimalBody: "راجع حالة الدورة أو سجّل عملية سريعة.",
  },
  {
    id: "sts_direct_3",
    intent: "safe_to_spend",
    tone: "direct",
    title: "المتبقي للقبض",
    body: "متبقي {days} يوم للقبض • الحد اليومي {safe} ج.",
    minimalBody: "متبقي {days} يوم للقبض. سجّل مصاريفك اليومية.",
  },

  // ── 3. CASH GAP / SILENCE (9 variants: 3 per tone) ───────────────────
  {
    id: "cgs_playful_1",
    intent: "cash_gap_or_silence",
    tone: "playful",
    title: "سحب الكاش الأخير",
    body: "سحبت كاش قريب ومعاك {cash} ج كاش متسجلين لسه ما اتسجلش منهم مصاريف. فاكر راح فين؟",
    minimalBody: "سحبت كاش قريب ولسه ما سجلتش مصاريفه. فاكر راح فين؟",
  },
  {
    id: "cgs_playful_2",
    intent: "cash_gap_or_silence",
    tone: "playful",
    title: "هدوء تام 😄",
    body: "بقالك {days} أيام هادي. يا إما موفّر، يا إما في مصاريف مستخبية.",
    minimalBody: "بقالك {days} أيام هادي. يا إما موفّر، يا إما في مصاريف مستخبية.",
  },
  {
    id: "cgs_playful_3",
    intent: "cash_gap_or_silence",
    tone: "playful",
    title: "بداية نضيفة",
    body: "نرجع نسجل من النهاردة بس، اللي فات مش مهم. الآمن ليك النهاردة {safe} ج.",
    minimalBody: "نرجع نسجل من النهاردة بس، اللي فات مش مهم.",
  },
  {
    id: "cgs_calm_1",
    intent: "cash_gap_or_silence",
    tone: "calm",
    title: "مراجعة سحب ATM",
    body: "في سحب كاش حديث برصيد {cash} ج. تحب تسجل المصاريف اللي اتصرفت منه؟",
    minimalBody: "في سحب كاش حديث. تحب تسجل المصاريف اللي اتصرفت منه؟",
  },
  {
    id: "cgs_calm_2",
    intent: "cash_gap_or_silence",
    tone: "calm",
    title: "نكمل من النهاردة",
    body: "معداش تسجيلات بقالها {days} أيام. مش لازم نرجع للقديم — نبدأ بالنهاردة وبس.",
    minimalBody: "نقدر نبدأ بتسجيل النهاردة بس، بدون أي تراكمات.",
  },
  {
    id: "cgs_calm_3",
    intent: "cash_gap_or_silence",
    tone: "calm",
    title: "تحديث الكاش بهدوء",
    body: "محفظة الكاش فيها {cash} ج مسجلين. لو اتصرف جزء منهم تقدر تسجله في ثواني.",
    minimalBody: "لو اتصرف جزء من الكاش تقدر تسجله في ثواني.",
  },
  {
    id: "cgs_direct_1",
    intent: "cash_gap_or_silence",
    tone: "direct",
    title: "فرق كاش ATM",
    body: "كاش متاح بعد السحب: {cash} ج بدون مصاريف مسجلة. سجّل الآن.",
    minimalBody: "سحب كاش بدون مصاريف مسجلة. سجّل الآن.",
  },
  {
    id: "cgs_direct_2",
    intent: "cash_gap_or_silence",
    tone: "direct",
    title: "توقف {days} أيام",
    body: "لا توجد عمليات منذ {days} أيام. ابدأ بتسجيل اليوم فقط.",
    minimalBody: "ابدأ بتسجيل اليوم فقط بضغطة واحدة.",
  },
  {
    id: "cgs_direct_3",
    intent: "cash_gap_or_silence",
    tone: "direct",
    title: "مراجعة الكاش",
    body: "الكاش المسجل {cash} ج • الآمن اليوم {safe} ج. حدّث عملياتك.",
    minimalBody: "حدّث عمليات الكاش اليوم.",
  },

  // ── 4. POSITIVE REINFORCEMENT (9 variants: 3 per tone) ───────────────
  {
    id: "pos_playful_1",
    intent: "positive_reinforcement",
    tone: "playful",
    title: "عاش يا بطل 💪",
    body: "أسبوعك ماشي أحسن من اللي فات بـ {diff}%. عاش.",
    minimalBody: "أسبوعك ماشي أحسن من اللي فات. عاش.",
  },
  {
    id: "pos_playful_2",
    intent: "positive_reinforcement",
    tone: "playful",
    title: "التزام رايق",
    body: "متابع مصاريفك بانتظام وإجمالي الدورة {cycle} ج بس. دي مش حاجة بسيطة.",
    minimalBody: "متابع مصاريفك بانتظام الأسبوع ده. دي مش حاجة بسيطة.",
  },
  {
    id: "pos_playful_3",
    intent: "positive_reinforcement",
    tone: "playful",
    title: "إنت مسيطر ✨",
    body: "ميزانيتك لسه فيها {safe} ج يومياً لحد القبض. إنت مسيطر.",
    minimalBody: "ميزانيتك في الأمان لحد القبض. إنت مسيطر.",
  },
  {
    id: "pos_calm_1",
    intent: "positive_reinforcement",
    tone: "calm",
    title: "تقدم واضح",
    body: "صرفك الأسبوع ده أقل من اللي قبله بـ {diff}%. استمر على نفس الهدوء.",
    minimalBody: "صرفك الأسبوع ده متوازن وأفضل من اللي قبله.",
  },
  {
    id: "pos_calm_2",
    intent: "positive_reinforcement",
    tone: "calm",
    title: "متابعة ممتازة",
    body: "تسجيلك المنتظم خلى صورة الدورة واضحة ({cycle} ج). خطوة حلوة.",
    minimalBody: "تسجيلك المنتظم خلى متابعة ميزانيتك أسهل بكتير.",
  },
  {
    id: "pos_calm_3",
    intent: "positive_reinforcement",
    tone: "calm",
    title: "في المنطقة الآمنة",
    body: "لسه معاك {safe} ج يومياً لحد نهاية الدورة بعد {days} يوم.",
    minimalBody: "لسه في المنطقة الآمنة لحد نهاية الدورة.",
  },
  {
    id: "pos_direct_1",
    intent: "positive_reinforcement",
    tone: "direct",
    title: "تحسّن {diff}%",
    body: "صرف الأسبوع أقل بـ {diff}% • المتاح يومياً {safe} ج.",
    minimalBody: "أداء الأسبوع أفضل من السابق.",
  },
  {
    id: "pos_direct_2",
    intent: "positive_reinforcement",
    tone: "direct",
    title: "التزام جيد",
    body: "الدورة الحالية: {cycle} ج • الآمن يومياً: {safe} ج.",
    minimalBody: "متابعة ممتازة للدورة الحالية.",
  },
  {
    id: "pos_direct_3",
    intent: "positive_reinforcement",
    tone: "direct",
    title: "ميزانية متوازنة",
    body: "باقي {days} يوم • يومي آمن {safe} ج. استمر.",
    minimalBody: "باقي {days} يوم على القبض والميزانية متوازنة.",
  },

  // ── 5. WEEKLY REVIEW (9 variants: 3 per tone) ────────────────────────
  {
    id: "wk_playful_1",
    intent: "weekly_review",
    tone: "playful",
    title: "مراجعة الأسبوع في ٢٠ ثانية",
    body: "مراجعة الأسبوع في ٢٠ ثانية: صرفت {cycle} ج في الدورة، وأكبر بند كان {top}.",
    minimalBody: "مراجعة الأسبوع في ٢٠ ثانية جاهزة — اضغط تشوف أكبر بند.",
  },
  {
    id: "wk_playful_2",
    intent: "weekly_review",
    tone: "playful",
    title: "بصة سريعة على الأسبوع",
    body: "أكبر بند عندك هو {top}، والآمن ليك يومياً {safe} ج. نكمّل على كده؟",
    minimalBody: "بصة سريعة على مصاريف الأسبوع جاهزة في ٢٠ ثانية.",
  },
  {
    id: "wk_playful_3",
    intent: "weekly_review",
    tone: "playful",
    title: "ختام الأسبوع",
    body: "الأسبوع خلص بإجمالي {cycle} ج للدورة وأكتر صرف راح في {top}. في حاجة نضيفها؟",
    minimalBody: "ختام الأسبوع: في أي مصروف كاش تحب تضيفه؟",
  },
  {
    id: "wk_calm_1",
    intent: "weekly_review",
    tone: "calm",
    title: "ملخص أسبوعك",
    body: "ملخص سريع: إجمالي الدورة {cycle} ج، وأكبر تصنيف هو {top}.",
    minimalBody: "ملخص أسبوعك المالي جاهز للمراجعة السريعة.",
  },
  {
    id: "wk_calm_2",
    intent: "weekly_review",
    tone: "calm",
    title: "نظرة على الأسبوع",
    body: "أكبر بند صرف عندك {top}، ومتبقي {days} يوم على القبض بحد يومي {safe} ج.",
    minimalBody: "متبقي {days} يوم على القبض — ملخص الأسبوع جاهز.",
  },
  {
    id: "wk_calm_3",
    intent: "weekly_review",
    tone: "calm",
    title: "وقفة ٢٠ ثانية",
    body: "صرفت اليوم {today} ج وإجمالي الدورة {cycle} ج. أكبر بند: {top}.",
    minimalBody: "وقفة ٢٠ ثانية لمراجعة مصاريف الأسبوع.",
  },
  {
    id: "wk_direct_1",
    intent: "weekly_review",
    tone: "direct",
    title: "تقرير الأسبوع",
    body: "الدورة: {cycle} ج • أعلى بند: {top} • يومي آمن: {safe} ج.",
    minimalBody: "تقرير الأسبوع جاهز للمراجعة.",
  },
  {
    id: "wk_direct_2",
    intent: "weekly_review",
    tone: "direct",
    title: "ملخص أسبوعي",
    body: "أعلى صرف: {top} • باقي للقبض: {days} يوم.",
    minimalBody: "باقي {days} يوم للقبض. راجع ملخص الأسبوع.",
  },
  {
    id: "wk_direct_3",
    intent: "weekly_review",
    tone: "direct",
    title: "أرقام الأسبوع",
    body: "اليوم {today} ج • الدورة {cycle} ج • الأعلى: {top}.",
    minimalBody: "أرقام الأسبوع جاهزة الآن.",
  },

  // ── 6. PAYDAY / UPCOMING / HIGH-SPEND (9 variants: 3 per tone) ───────
  {
    id: "pay_playful_1",
    intent: "payday_or_upcoming",
    tone: "playful",
    title: "القبض قرب 🎉",
    body: "القبض قرب (فاضل {days} يوم). نبدأ دورة جديدة نضيفة؟",
    minimalBody: "القبض قرب. نبدأ دورة جديدة نضيفة؟",
  },
  {
    id: "pay_playful_2",
    intent: "payday_or_upcoming",
    tone: "playful",
    title: "تذكير قسط قريب",
    body: "عندك قسط أو التزام قريب خلال ٤٨ ساعة. جاهز له ولا نراجع الميزانية؟ (الآمن {safe} ج/يوم)",
    minimalBody: "عندك قسط بعد بكرة. جاهز له ولا نراجع الميزانية؟",
  },
  {
    id: "pay_playful_3",
    intent: "payday_or_upcoming",
    tone: "playful",
    title: "يوم تقيل شوية",
    body: "صرف النهاردة وصل {today} ج (فوق اليومي الآمن {safe} ج). تمام — بكرة نعوّضها بهدوء.",
    minimalBody: "صرف النهاردة أعلى من المعدل اليومي. نراجع يومنا في ثانية؟",
  },
  {
    id: "pay_calm_1",
    intent: "payday_or_upcoming",
    tone: "calm",
    title: "بداية دورة جديدة",
    body: "متبقي {days} يوم على يوم القبض. فرصة حلوة نراجع ميزانية الشهر الجديد.",
    minimalBody: "متبقي {days} يوم على يوم القبض. جاهز للدورة الجديدة؟",
  },
  {
    id: "pay_calm_2",
    intent: "payday_or_upcoming",
    tone: "calm",
    title: "التزام خلال ٤٨ ساعة",
    body: "في قسط مستحق خلال ٤٨ ساعة. الحد اليومي الآمن حالياً {safe} ج.",
    minimalBody: "في قسط مستحق خلال ٤٨ ساعة — راجع استعداد ميزانيتك.",
  },
  {
    id: "pay_calm_3",
    intent: "payday_or_upcoming",
    tone: "calm",
    title: "توازن الصرف اليوم",
    body: "مصاريف النهاردة {today} ج مقارنة بالآمن {safe} ج. تقدر تسجل الباقي وتقفل اليوم.",
    minimalBody: "يوم صرف مرتفع شوية — تقدر تسجل باقي عملياتك وتقفل اليوم.",
  },
  {
    id: "pay_direct_1",
    intent: "payday_or_upcoming",
    tone: "direct",
    title: "دورة جديدة",
    body: "باقي {days} يوم على القبض • الدورة الحالية {cycle} ج.",
    minimalBody: "باقي {days} يوم على القبض.",
  },
  {
    id: "pay_direct_2",
    intent: "payday_or_upcoming",
    tone: "direct",
    title: "قسط مستحق قريباً",
    body: "قسط خلال 48 ساعة • المتاح يومياً {safe} ج.",
    minimalBody: "قسط مستحق خلال 48 ساعة.",
  },
  {
    id: "pay_direct_3",
    intent: "payday_or_upcoming",
    tone: "direct",
    title: "تجاوز اليومي الآمن",
    body: "اليوم: {today} ج > الآمن: {safe} ج. راجع المصاريف.",
    minimalBody: "تجاوزت الحد اليومي الآمن اليوم.",
  },
];

export function renderNudgeTemplate(
  template: NudgeTemplate,
  params: NudgeTemplateParams,
  detailLevel: LockScreenDetailLevel = "full",
): { title: string; body: string } {
  const interpolate = (str: string) =>
    str
      .replace(/\{today\}/g, params.today)
      .replace(/\{safe\}/g, params.safe)
      .replace(/\{cash\}/g, params.cash)
      .replace(/\{days\}/g, params.days)
      .replace(/\{diff\}/g, params.diff)
      .replace(/\{cycle\}/g, params.cycle)
      .replace(/\{top\}/g, params.top);

  const bodyRaw = detailLevel === "minimal" ? template.minimalBody : template.body;
  return {
    title: interpolate(template.title),
    body: interpolate(bodyRaw),
  };
}
