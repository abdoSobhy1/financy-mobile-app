export type NudgeTone = "calm" | "playful" | "direct";

export type NudgeIntent =
  | "cash_capture"
  | "safe_to_spend"
  | "midday_pulse"
  | "positive_reinforcement"
  | "evening_recap"
  | "cash_gap_or_silence"
  | "weekly_review"
  | "payday_or_upcoming";

export type NudgeTriggerTag =
  | "cash_gap"
  | "silence"
  | "payday"
  | "upcoming"
  | "high_spend_day"
  | "weekly_review";

export type LockScreenDetailLevel = "full" | "minimal";

export interface NudgeTemplate {
  id: string;
  intent: NudgeIntent;
  tone: NudgeTone;
  /** Optional trigger tag so trigger-specific copy never mismatches (e.g., high_spend_day won't show debt text). */
  triggerTag?: NudgeTriggerTag;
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
  /** Days until next payday (falls back to `days` if omitted) */
  daysLeft?: string;
  /** Days since last logged transaction (falls back to `days` if omitted) */
  silentDays?: string;
  diff: string;
  cycle: string;
  top: string;
  currency?: string;
}

/**
 * 54 distinct English nudge templates across 6 intents and 3 genuinely distinct tones:
 * - playful (default): warm, light, encouraging, zero guilt
 * - calm: gentle, grounded, steady
 * - direct: crisp numbers, minimal words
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
    title: "2-second cash log",
    body: "Spent any cash today? Log it in two taps and I'll handle the rest. (Today: {today} {cur})",
    minimalBody: "Spent any cash today? Log it in two taps and I'll handle the rest.",
  },
  {
    id: "cc_playful_2",
    intent: "cash_capture",
    tone: "playful",
    title: "Coffee run check",
    body: "Did today's coffee make it into Financy? One tap and done—you have {cash} {cur} in Cash.",
    minimalBody: "Did today's coffee make it into Financy? One tap and done.",
  },
  {
    id: "cc_playful_3",
    intent: "cash_capture",
    tone: "playful",
    title: "Pocket cash check-in",
    body: "You've got {cash} {cur} in your Cash wallet. Any small cash spend worth jotting down?",
    minimalBody: "Any small cash spend right now before it slips away?",
  },
  {
    id: "cc_calm_1",
    intent: "cash_capture",
    tone: "calm",
    title: "Quick cash check",
    body: "Any small cash expense to log before it slips your mind? Today's total is {today} {cur}.",
    minimalBody: "Any small cash expense to log before it slips your mind?",
  },
  {
    id: "cc_calm_2",
    intent: "cash_capture",
    tone: "calm",
    title: "Cash wallet check-in",
    body: "Your Cash wallet is at {cash} {cur}. If you paid cash today, you can log it right here.",
    minimalBody: "If you paid cash today, you can log it in a moment from here.",
  },
  {
    id: "cc_calm_3",
    intent: "cash_capture",
    tone: "calm",
    title: "Gentle day update",
    body: "You've logged {today} {cur} so far today. Want to add a ride or cash purchase?",
    minimalBody: "Want to add a quick cash purchase or ride right now?",
  },
  {
    id: "cc_direct_1",
    intent: "cash_capture",
    tone: "direct",
    title: "Today's cash",
    body: "Today: {today} {cur} · Cash: {cash} {cur}. Tap to log a cash expense.",
    minimalBody: "Log a cash expense in one tap.",
  },
  {
    id: "cc_direct_2",
    intent: "cash_capture",
    tone: "direct",
    title: "Log cash",
    body: "Cash balance: {cash} {cur}. Any new cash expense to record?",
    minimalBody: "Any new cash expense to record?",
  },
  {
    id: "cc_direct_3",
    intent: "cash_capture",
    tone: "direct",
    title: "Cash update",
    body: "Spent today: {today} {cur}. Add a cash spend or tap No Spend Today.",
    minimalBody: "Add a cash spend or tap No Spend Today.",
  },

  // ── 2. SAFE TO SPEND (9 variants: 3 per tone) ────────────────────────
  {
    id: "sts_playful_1",
    intent: "safe_to_spend",
    tone: "playful",
    title: "Today's safe number",
    body: "You can safely spend {safe} {cur} today and stay right on track until payday. Any spend yet?",
    minimalBody: "Your budget is cruising comfortably toward payday. Any spend today?",
  },
  {
    id: "sts_playful_2",
    intent: "safe_to_spend",
    tone: "playful",
    title: "Pacing check",
    body: "You've spent {today} {cur} today, with {safe} {cur}/day safe for the next {daysLeft} days.",
    minimalBody: "Your daily pace is looking steady for the rest of this cycle.",
  },
  {
    id: "sts_playful_3",
    intent: "safe_to_spend",
    tone: "playful",
    title: "Plenty of breathing room",
    body: "Safe daily room is {safe} {cur} with {daysLeft} days left in the cycle. Log anything cash in a tap.",
    minimalBody: "You've got comfortable daily room left in this cycle.",
  },
  {
    id: "sts_calm_1",
    intent: "safe_to_spend",
    tone: "calm",
    title: "Safe daily allowance",
    body: "You have {safe} {cur} safe to spend today across the remaining {daysLeft} days of your cycle.",
    minimalBody: "Your safe daily allowance is ready whenever you want to check in.",
  },
  {
    id: "sts_calm_2",
    intent: "safe_to_spend",
    tone: "calm",
    title: "Cycle pacing",
    body: "Today's spend is {today} {cur} against a calm daily pace of {safe} {cur}.",
    minimalBody: "Your spending pace today is updated in Financy.",
  },
  {
    id: "sts_calm_3",
    intent: "safe_to_spend",
    tone: "calm",
    title: "Daily balance snapshot",
    body: "With {daysLeft} days until reset, staying around {safe} {cur}/day keeps everything comfortable.",
    minimalBody: "Everything is on a comfortable pace until your next cycle reset.",
  },
  {
    id: "sts_direct_1",
    intent: "safe_to_spend",
    tone: "direct",
    title: "Safe to spend",
    body: "Safe today: {safe} {cur}/day · Days left: {daysLeft} · Spent today: {today} {cur}.",
    minimalBody: "Daily safe-to-spend target is updated.",
  },
  {
    id: "sts_direct_2",
    intent: "safe_to_spend",
    tone: "direct",
    title: "Daily limit",
    body: "{safe} {cur}/day available for the next {daysLeft} days. Log cash if needed.",
    minimalBody: "Daily budget room updated. Log cash if needed.",
  },
  {
    id: "sts_direct_3",
    intent: "safe_to_spend",
    tone: "direct",
    title: "Budget pace",
    body: "Today: {today} {cur} · Safe pace: {safe} {cur}/day.",
    minimalBody: "Check today's budget pace or log a cash spend.",
  },

  // ── 3. CASH GAP OR SILENCE (9 variants: 3 per tone) ──────────────────
  {
    id: "cgs_playful_1",
    intent: "cash_gap_or_silence",
    tone: "playful",
    triggerTag: "cash_gap",
    title: "Where did the ATM cash go?",
    body: "Your Cash wallet still shows {cash} {cur} since your last ATM withdrawal. Want to log what went out?",
    minimalBody: "Quick check-in on your Cash wallet after your recent ATM withdrawal.",
  },
  {
    id: "cgs_playful_2",
    intent: "cash_gap_or_silence",
    tone: "playful",
    triggerTag: "silence",
    title: "Quiet couple of days!",
    body: "Zero-spend streak for {silentDays} days, or just some cash spends hiding in your pocket?",
    minimalBody: "Quiet couple of days—enjoying a no-spend stretch or got a quick cash note?",
  },
  {
    id: "cgs_playful_3",
    intent: "cash_gap_or_silence",
    tone: "playful",
    triggerTag: "cash_gap",
    title: "Cash envelope check",
    body: "Looks like {cash} {cur} is sitting in Cash waiting to be matched up. Tap to log or reconcile.",
    minimalBody: "Your Cash wallet is ready for a quick 2-tap check-in.",
  },
  {
    id: "cgs_calm_1",
    intent: "cash_gap_or_silence",
    tone: "calm",
    triggerTag: "cash_gap",
    title: "Cash wallet balance check",
    body: "After your recent ATM withdrawal, Cash shows {cash} {cur}. Log any cash spends whenever you're ready.",
    minimalBody: "Whenever you're ready, you can update your recent cash expenses.",
  },
  {
    id: "cgs_calm_2",
    intent: "cash_gap_or_silence",
    tone: "calm",
    triggerTag: "silence",
    title: "Gentle check-in",
    body: "It's been {silentDays} days since your last entry. Tap No Spend Today if it's been a quiet stretch.",
    minimalBody: "It's been a quiet stretch—tap No Spend Today or add a quick note.",
  },
  {
    id: "cgs_calm_3",
    intent: "cash_gap_or_silence",
    tone: "calm",
    triggerTag: "silence",
    title: "Catch up in seconds",
    body: "Your Cash wallet sits at {cash} {cur} after {silentDays} quiet days. Everything stays clear with one tap.",
    minimalBody: "Catch up on any recent cash spending in a single tap.",
  },
  {
    id: "cgs_direct_1",
    intent: "cash_gap_or_silence",
    tone: "direct",
    triggerTag: "cash_gap",
    title: "Unlogged ATM cash",
    body: "Cash balance: {cash} {cur} since last ATM withdrawal. Log cash expenses to keep balances accurate.",
    minimalBody: "Recent ATM withdrawal detected. Update cash expenses when ready.",
  },
  {
    id: "cgs_direct_2",
    intent: "cash_gap_or_silence",
    tone: "direct",
    triggerTag: "silence",
    title: "No logs for {silentDays} days",
    body: "No transactions logged in {silentDays} days. Log cash or tap No Spend Today.",
    minimalBody: "No recent logs. Add an expense or tap No Spend Today.",
  },
  {
    id: "cgs_direct_3",
    intent: "cash_gap_or_silence",
    tone: "direct",
    triggerTag: "cash_gap",
    title: "Cash check",
    body: "Cash: {cash} {cur} · Safe/day: {safe} {cur}. Add missing cash spends or dismiss.",
    minimalBody: "Quick cash check—add any missing spends.",
  },

  // ── 4. POSITIVE REINFORCEMENT (9 variants: 3 per tone) ───────────────
  {
    id: "pr_playful_1",
    intent: "positive_reinforcement",
    tone: "playful",
    title: "Smooth sailing",
    body: "You're keeping things super steady—{safe} {cur}/day safe until payday. Nice work!",
    minimalBody: "Your spending pace is looking super steady this cycle. Nice work!",
  },
  {
    id: "pr_playful_2",
    intent: "positive_reinforcement",
    tone: "playful",
    title: "Great rhythm",
    body: "Spending is {diff}% less than last cycle's pace and your top spot is {top}. You've got this!",
    minimalBody: "You're keeping a great financial rhythm this cycle!",
  },
  {
    id: "pr_playful_3",
    intent: "positive_reinforcement",
    tone: "playful",
    title: "Budget in good shape",
    body: "Only {today} {cur} logged today with {safe} {cur} safe daily room ahead. Keep rolling!",
    minimalBody: "Your budget is in great shape today. Keep rolling!",
  },
  {
    id: "pr_calm_1",
    intent: "positive_reinforcement",
    tone: "calm",
    title: "Steady progress",
    body: "Your cycle spending is {cycle} {cur} with {safe} {cur}/day remaining comfortably available.",
    minimalBody: "Your cycle pacing remains steady and well balanced.",
  },
  {
    id: "pr_calm_2",
    intent: "positive_reinforcement",
    tone: "calm",
    title: "Clear picture",
    body: "Keeping your cash and card expenses up to date leaves you {safe} {cur}/day of clear room.",
    minimalBody: "Your spending picture is clear and up to date.",
  },
  {
    id: "pr_calm_3",
    intent: "positive_reinforcement",
    tone: "calm",
    title: "On track this cycle",
    body: "Top category so far is {top}, and you still have {daysLeft} days comfortably paced.",
    minimalBody: "You're comfortably on track for the rest of this cycle.",
  },
  {
    id: "pr_direct_1",
    intent: "positive_reinforcement",
    tone: "direct",
    title: "On track",
    body: "Cycle: {cycle} {cur} · Safe/day: {safe} {cur} · Top: {top}.",
    minimalBody: "Spending is on track for this cycle.",
  },
  {
    id: "pr_direct_2",
    intent: "positive_reinforcement",
    tone: "direct",
    title: "Pace update",
    body: "{diff}% less spending vs last cycle · {safe} {cur}/day safe for {daysLeft} days.",
    minimalBody: "Spending pace updated—right on target.",
  },
  {
    id: "pr_direct_3",
    intent: "positive_reinforcement",
    tone: "direct",
    title: "Budget status: healthy",
    body: "Today: {today} {cur} · Safe: {safe} {cur}/day. Looking solid.",
    minimalBody: "Budget status is healthy today.",
  },

  // ── 5. CYCLE REVIEW (triggered on the weekly review weekday; numbers are cycle totals) (9 variants: 3 per tone) ────────────────────────
  {
    id: "wr_playful_1",
    intent: "weekly_review",
    tone: "playful",
    title: "Cycle money pulse",
    body: "{top} took the #1 spot so far ({cycle} {cur} this cycle). Worth a 10-second peek!",
    minimalBody: "Your cycle spending pulse is ready—worth a 10-second peek!",
  },
  {
    id: "wr_playful_2",
    intent: "weekly_review",
    tone: "playful",
    title: "Cycle check-in",
    body: "Quick cycle snapshot: {cycle} {cur} spent this cycle and {safe} {cur}/day safe ahead.",
    minimalBody: "Your cycle money snapshot is ready in Financy.",
  },
  {
    id: "wr_playful_3",
    intent: "weekly_review",
    tone: "playful",
    title: "How is the cycle looking?",
    body: "Top category: {top}. {daysLeft} days left in the cycle with {safe} {cur}/day to play with.",
    minimalBody: "Take a quick glance at how your cycle shaped up.",
  },
  {
    id: "wr_calm_1",
    intent: "weekly_review",
    tone: "calm",
    title: "Cycle summary",
    body: "This cycle stands at {cycle} {cur}, led by {top}, with {safe} {cur}/day safe remaining.",
    minimalBody: "Your cycle spending summary is ready to review.",
  },
  {
    id: "wr_calm_2",
    intent: "weekly_review",
    tone: "calm",
    title: "Cycle check-in",
    body: "A calm look at your cycle: {cycle} {cur} total and {cash} {cur} in Cash.",
    minimalBody: "Take a calm moment to glance at this cycle's overview.",
  },
  {
    id: "wr_calm_3",
    intent: "weekly_review",
    tone: "calm",
    title: "Cycle category highlight",
    body: "{top} leads your spending this cycle, with {daysLeft} days left until reset.",
    minimalBody: "Your cycle category highlights are ready.",
  },
  {
    id: "wr_direct_1",
    intent: "weekly_review",
    tone: "direct",
    title: "Cycle recap",
    body: "Cycle: {cycle} {cur} · Top: {top} · Safe/day: {safe} {cur}.",
    minimalBody: "Cycle recap ready in Analytics.",
  },
  {
    id: "wr_direct_2",
    intent: "weekly_review",
    tone: "direct",
    title: "Cycle snapshot",
    body: "Spent: {cycle} {cur} · Cash: {cash} {cur} · {daysLeft}d to reset.",
    minimalBody: "Your cycle financial snapshot is ready.",
  },
  {
    id: "wr_direct_3",
    intent: "weekly_review",
    tone: "direct",
    title: "Cycle numbers",
    body: "Top category: {top} · {diff}% less than prior cycle · Safe: {safe} {cur}/day.",
    minimalBody: "Review your cycle numbers in Financy.",
  },

  // ── 6. PAYDAY / UPCOMING / HIGH SPEND DAY (9 variants: 3 per tone) ───
  {
    id: "pu_playful_1",
    intent: "payday_or_upcoming",
    tone: "playful",
    triggerTag: "payday",
    title: "Payday is right around the corner",
    body: "Only {daysLeft} days until reset! You still have {safe} {cur}/day safe to coast into the finish.",
    minimalBody: "Payday is right around the corner—your cycle is almost wrapped!",
  },
  {
    id: "pu_playful_2",
    intent: "payday_or_upcoming",
    tone: "playful",
    triggerTag: "upcoming",
    title: "Heads-up on an upcoming payment",
    body: "You have a payment due within 48 hours. Safe daily room is {safe} {cur}—all set?",
    minimalBody: "Quick heads-up: you have a payment due within the next 48 hours.",
  },
  {
    id: "pu_playful_3",
    intent: "payday_or_upcoming",
    tone: "playful",
    triggerTag: "high_spend_day",
    title: "Busy spending day!",
    body: "Today's logged spend hit {today} {cur} (above your {safe} {cur}/day pace). Worth a quick glance!",
    minimalBody: "Today was a busier spending day than usual—take a quick peek.",
  },
  {
    id: "pu_calm_1",
    intent: "payday_or_upcoming",
    tone: "calm",
    triggerTag: "payday",
    title: "Approaching cycle reset",
    body: "With {daysLeft} days left before payday, your safe daily pace is {safe} {cur}.",
    minimalBody: "Your billing cycle resets soon—everything is summarized in Financy.",
  },
  {
    id: "pu_calm_2",
    intent: "payday_or_upcoming",
    tone: "calm",
    triggerTag: "upcoming",
    title: "Payment due in 48 hours",
    body: "A scheduled payment is coming up within 48 hours. Your current safe daily pace is {safe} {cur}.",
    minimalBody: "Reminder: a scheduled payment is due within the next 48 hours.",
  },
  {
    id: "pu_calm_3",
    intent: "payday_or_upcoming",
    tone: "calm",
    triggerTag: "high_spend_day",
    title: "Higher spend today",
    body: "Today's expenses ({today} {cur}) are above your {safe} {cur}/day pace—no stress, just keeping you informed.",
    minimalBody: "Today's spending is higher than your usual daily pace.",
  },
  {
    id: "pu_direct_1",
    intent: "payday_or_upcoming",
    tone: "direct",
    triggerTag: "payday",
    title: "Cycle reset in {daysLeft}d",
    body: "{daysLeft} days to payday · Safe/day: {safe} {cur} · Cycle total: {cycle} {cur}.",
    minimalBody: "Cycle reset approaching. Review your budget summary.",
  },
  {
    id: "pu_direct_2",
    intent: "payday_or_upcoming",
    tone: "direct",
    triggerTag: "upcoming",
    title: "Payment due < 48h",
    body: "Upcoming payment within 48h · Cash: {cash} {cur} · Safe/day: {safe} {cur}.",
    minimalBody: "You have a payment due within 48 hours.",
  },
  {
    id: "pu_direct_3",
    intent: "payday_or_upcoming",
    tone: "direct",
    triggerTag: "high_spend_day",
    title: "High spend day",
    body: "Today: {today} {cur} vs {safe} {cur}/day safe pace.",
    minimalBody: "Today's spending exceeded your daily pace.",
  },

  // ── 7. MIDDAY PULSE (9 variants: 3 per tone) ─────────────────────────
  {
    id: "mp_playful_1",
    intent: "midday_pulse",
    tone: "playful",
    title: "Midday wallet check",
    body: "Halfway through the day with {today} {cur} logged so far. Anything from lunch or errands to add?",
    minimalBody: "Halfway through the day—anything from lunch or errands to add?",
  },
  {
    id: "mp_playful_2",
    intent: "midday_pulse",
    tone: "playful",
    title: "Quick afternoon ping",
    body: "Cash wallet sits at {cash} {cur}. Drop in any midday spend before the afternoon gets busy.",
    minimalBody: "Drop in any midday spend before the afternoon gets busy.",
  },
  {
    id: "mp_playful_3",
    intent: "midday_pulse",
    tone: "playful",
    title: "Midday pace check",
    body: "You still have {safe} {cur}/day safe room for the next {daysLeft} days. Tap if you picked up anything.",
    minimalBody: "Midday check-in: tap if you picked up anything in cash.",
  },
  {
    id: "mp_calm_1",
    intent: "midday_pulse",
    tone: "calm",
    title: "Midday check-in",
    body: "So far today you have logged {today} {cur}. Add any lunch or transit expense when you have a moment.",
    minimalBody: "Add any lunch or transit expense when you have a moment.",
  },
  {
    id: "mp_calm_2",
    intent: "midday_pulse",
    tone: "calm",
    title: "Afternoon balance note",
    body: "Your Cash wallet is {cash} {cur} with {daysLeft} days left in the cycle.",
    minimalBody: "Your afternoon balance summary is ready whenever you need it.",
  },
  {
    id: "mp_calm_3",
    intent: "midday_pulse",
    tone: "calm",
    title: "Quiet midday reminder",
    body: "Safe daily room is {safe} {cur}. Everything stays easy to track when small spends are logged early.",
    minimalBody: "Small spends are easiest to track when logged early.",
  },
  {
    id: "mp_direct_1",
    intent: "midday_pulse",
    tone: "direct",
    title: "Midday summary",
    body: "Spent today: {today} {cur} · Safe/day: {safe} {cur}. Tap to add an expense.",
    minimalBody: "Midday check: tap to add an expense.",
  },
  {
    id: "mp_direct_2",
    intent: "midday_pulse",
    tone: "direct",
    title: "Midday cash check",
    body: "Cash: {cash} {cur} · Cycle: {cycle} {cur}. Log any midday spend.",
    minimalBody: "Log any midday spend in two taps.",
  },
  {
    id: "mp_direct_3",
    intent: "midday_pulse",
    tone: "direct",
    title: "Afternoon check",
    body: "{daysLeft} days left in cycle · Today: {today} {cur}.",
    minimalBody: "Quick afternoon check: log any unrecorded spend.",
  },

  // ── 8. EVENING RECAP (9 variants: 3 per tone) ────────────────────────
  {
    id: "er_playful_1",
    intent: "evening_recap",
    tone: "playful",
    title: "Evening wrap-up",
    body: "Wrapping up the day at {today} {cur}. Any last cash spend to catch, or tap No Spend Today.",
    minimalBody: "Wrapping up the day—any last cash spend to catch?",
  },
  {
    id: "er_playful_2",
    intent: "evening_recap",
    tone: "playful",
    title: "End-of-day pocket check",
    body: "Cash stands at {cash} {cur} tonight. Two taps now means zero guessing tomorrow.",
    minimalBody: "Two taps tonight means zero guessing tomorrow.",
  },
  {
    id: "er_playful_3",
    intent: "evening_recap",
    tone: "playful",
    title: "Before you wind down",
    body: "Cycle spend is at {cycle} {cur} with {daysLeft} days to go. Anything left from today?",
    minimalBody: "Anything left from today before you wind down?",
  },
  {
    id: "er_calm_1",
    intent: "evening_recap",
    tone: "calm",
    title: "Evening check-in",
    body: "Today's logged total is {today} {cur}. Add any remaining receipts or mark a no-spend day.",
    minimalBody: "Add any remaining expenses from today or mark a no-spend day.",
  },
  {
    id: "er_calm_2",
    intent: "evening_recap",
    tone: "calm",
    title: "Closing the day",
    body: "Your safe daily pace remains {safe} {cur} with {daysLeft} days left. Everything is up to date.",
    minimalBody: "Take a quick moment to close out today's spending.",
  },
  {
    id: "er_calm_3",
    intent: "evening_recap",
    tone: "calm",
    title: "Nightly cash check",
    body: "Cash wallet shows {cash} {cur}. Log any evening purchase before calling it a night.",
    minimalBody: "Log any evening purchase before calling it a night.",
  },
  {
    id: "er_direct_1",
    intent: "evening_recap",
    tone: "direct",
    title: "End-of-day log",
    body: "Today: {today} {cur} · Cash: {cash} {cur}. Log remaining spend or tap No Spend Today.",
    minimalBody: "Log remaining spend or tap No Spend Today.",
  },
  {
    id: "er_direct_2",
    intent: "evening_recap",
    tone: "direct",
    title: "Daily close",
    body: "Cycle total: {cycle} {cur} · Safe/day: {safe} {cur}. Any evening expenses?",
    minimalBody: "Any evening expenses to record before bed?",
  },
  {
    id: "er_direct_3",
    intent: "evening_recap",
    tone: "direct",
    title: "Tonight's check",
    body: "Today: {today} {cur} · {daysLeft} days remaining in cycle.",
    minimalBody: "Final check for today's cash expenses.",
  },
];

export function templateUsesMissingToken(
  template: NudgeTemplate,
  params: NudgeTemplateParams,
): boolean {
  const combined = `${template.title} ${template.body}`;
  const values: Record<string, string | undefined> = {
    today: params.today,
    safe: params.safe,
    cash: params.cash,
    cycle: params.cycle,
    diff: params.diff,
    top: params.top,
    days: params.days,
    daysLeft: params.daysLeft ?? params.days,
    silentDays: params.silentDays ?? params.days,
  };
  for (const [token, value] of Object.entries(values)) {
    if (combined.includes(`{${token}}`) && (!value || !value.trim())) {
      return true;
    }
  }
  return false;
}

/**
 * Parses a formatted/compact rendered number (e.g. "58", "191.13", "1,250",
 * "1.5K", "2.1M", or Arabic-Indic "٥٨") back into a finite number so claim
 * validation checks the EXACT values rendered in the notification copy.
 */
export function parseRenderedNudgeNumber(raw: string | undefined): number | null {
  if (!raw || typeof raw !== "string") return null;
  const normalized = raw
    .trim()
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/\u066B/g, ".")
    .replace(/[\u066C,]/g, "")
    .replace(/[^\d.\-+kKmMbB]/g, "");
  if (!normalized) return null;
  const match = normalized.match(/^([+-]?\d+(?:\.\d+)?)([kKmMbB])?$/);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = (match[2] || "").toUpperCase();
  if (suffix === "K") return base * 1_000;
  if (suffix === "M") return base * 1_000_000;
  if (suffix === "B") return base * 1_000_000_000;
  return base;
}

export interface NudgeClaimValidationContext {
  logsToday?: number;
  daysSinceLastLog?: number;
  hasRecentAtmCashGap?: boolean;
  isPaydayWindow?: boolean;
  hasUpcomingObligation48h?: boolean;
  isHighSpendDay?: boolean;
  isWeeklyReviewDay?: boolean;
}

const POSITIVE_SAFE_ROOM_TEMPLATE_IDS = new Set([
  "sts_playful_1",
  "sts_playful_3",
  "sts_calm_1",
  "sts_calm_3",
  "sts_direct_1",
  "sts_direct_2",
  "pr_playful_1",
  "pr_playful_3",
  "pr_calm_1",
  "pr_calm_2",
  "pr_direct_3",
  "mp_playful_3",
  "mp_calm_3",
  "er_calm_2",
]);

/**
 * True when a template makes a trigger-specific or review-day factual claim
 * and must NEVER be pulled into an ordinary generic slot via fallback.
 */
export function isTriggerOrSpecialTemplate(template: NudgeTemplate): boolean {
  return Boolean(
    template.triggerTag ||
      template.intent === "payday_or_upcoming" ||
      template.intent === "cash_gap_or_silence" ||
      template.intent === "weekly_review",
  );
}

/**
 * Revalidates every factual/quantitative claim made by `template` against the
 * EXACT rendered parameter values (and live signals when supplied).
 *
 * Guarantees a notification can never contradict its own rendered numbers —
 * e.g. "today hit 58 EGP (above your 191.13 EGP/day pace)" is always rejected
 * because parsed today (58) <= parsed safe (191.13).
 */
export function validateNudgeTemplateClaim(
  template: NudgeTemplate,
  params: NudgeTemplateParams | undefined,
  signals?: NudgeClaimValidationContext,
  detailLevel: LockScreenDetailLevel = "full",
): { valid: boolean; reason?: string } {
  const fullText = `${template.title} ${template.body}`;

  if (params && detailLevel !== "minimal" && templateUsesMissingToken(template, params)) {
    return { valid: false, reason: "missing_token" };
  }

  const todayNum = parseRenderedNudgeNumber(params?.today);
  const safeNum = parseRenderedNudgeNumber(params?.safe);
  const cashNum = parseRenderedNudgeNumber(params?.cash);
  const cycleNum = parseRenderedNudgeNumber(params?.cycle);
  const diffNum = parseRenderedNudgeNumber(params?.diff);
  const daysLeftNum = parseRenderedNudgeNumber(params?.daysLeft ?? params?.days);
  const silentDaysNum = parseRenderedNudgeNumber(params?.silentDays ?? params?.days);

  // 1. Trigger-specific claims (enforced in BOTH full and minimal detail)
  switch (template.triggerTag) {
    case "high_spend_day": {
      if (signals && !signals.isHighSpendDay) {
        return { valid: false, reason: "high_spend_signal_false" };
      }
      // Validate against the exact rendered values whenever available (and always in full detail)
      const hasBothNumbers = todayNum !== null && safeNum !== null;
      if (detailLevel !== "minimal" || hasBothNumbers) {
        if (todayNum === null || safeNum === null || safeNum <= 0 || todayNum <= safeNum) {
          return { valid: false, reason: "high_spend_claim_contradicts_numbers" };
        }
      }
      break;
    }

    case "payday": {
      if (signals && !signals.isPaydayWindow) {
        return { valid: false, reason: "payday_signal_false" };
      }
      if (daysLeftNum !== null && (daysLeftNum < 0 || daysLeftNum > 3)) {
        return { valid: false, reason: "payday_days_out_of_window" };
      }
      break;
    }

    case "upcoming": {
      if (signals && !signals.hasUpcomingObligation48h) {
        return { valid: false, reason: "upcoming_signal_false" };
      }
      break;
    }

    case "cash_gap": {
      if (signals && !signals.hasRecentAtmCashGap) {
        return { valid: false, reason: "cash_gap_signal_false" };
      }
      if (detailLevel !== "minimal" && (cashNum === null || cashNum <= 0)) {
        return { valid: false, reason: "cash_gap_balance_not_positive" };
      }
      break;
    }

    case "silence": {
      if (
        signals &&
        ((typeof signals.daysSinceLastLog === "number" && signals.daysSinceLastLog < 2) ||
          (typeof signals.logsToday === "number" && signals.logsToday > 0))
      ) {
        return { valid: false, reason: "silence_signal_false" };
      }
      if (detailLevel !== "minimal" && (silentDaysNum === null || silentDaysNum < 2)) {
        return { valid: false, reason: "silence_days_below_threshold" };
      }
      break;
    }
  }

  // 2. Weekly/cycle review claims
  if (template.intent === "weekly_review") {
    if (signals && signals.isWeeklyReviewDay === false) {
      return { valid: false, reason: "weekly_review_signal_false" };
    }
    if (detailLevel !== "minimal" && fullText.includes("{cycle}") && (cycleNum === null || cycleNum <= 0)) {
      return { valid: false, reason: "cycle_total_not_positive" };
    }
  }

  // 3. Quantitative claims inside full-detail body/title
  if (detailLevel !== "minimal" && params) {
    if (fullText.includes("{diff}") && (diffNum === null || diffNum <= 0)) {
      return { valid: false, reason: "diff_improvement_not_positive" };
    }
    if (template.id === "pr_playful_3") {
      if (todayNum === null || safeNum === null || safeNum <= 0 || todayNum > safeNum) {
        return { valid: false, reason: "low_today_claim_false" };
      }
    }
    if (POSITIVE_SAFE_ROOM_TEMPLATE_IDS.has(template.id)) {
      if (safeNum === null || safeNum <= 0) {
        return { valid: false, reason: "safe_room_not_positive" };
      }
    }
  }

  return { valid: true };
}

/**
 * Revalidates a budget alert claim ("Budget Exceeded" vs "Approaching Limit")
 * against the exact formatted values & percentage before sending.
 */
export function validateBudgetAlertClaim(input: {
  spentFormatted: string;
  limitFormatted: string;
  percentageUsed: number;
}): { valid: boolean; isOver: boolean; reason?: string } {
  if (!Number.isFinite(input.percentageUsed) || input.percentageUsed < 80) {
    return { valid: false, isOver: false, reason: "below_alert_threshold" };
  }
  const spent = parseRenderedNudgeNumber(input.spentFormatted);
  const limit = parseRenderedNudgeNumber(input.limitFormatted);
  if (limit !== null && limit <= 0) {
    return { valid: false, isOver: false, reason: "non_positive_limit" };
  }
  const isOver = input.percentageUsed >= 100;
  if (spent !== null && limit !== null) {
    if (isOver && spent < limit) {
      return { valid: false, isOver: true, reason: "exceeded_claim_contradicts_spent_lt_limit" };
    }
    if (!isOver && spent < limit * 0.795) {
      return { valid: false, isOver: false, reason: "approaching_claim_contradicts_spent" };
    }
  }
  return { valid: true, isOver };
}

export function renderNudgeTemplate(
  template: NudgeTemplate,
  params: NudgeTemplateParams,
  detailLevel: LockScreenDetailLevel = "full",
): { title: string; body: string } {
  const daysLeftVal = params.daysLeft ?? params.days;
  const silentDaysVal = params.silentDays ?? params.days;
  const curVal = params.currency ?? "EGP";

  const replaceTokens = (str: string): string =>
    str
      .replace(/\{today\}/g, params.today)
      .replace(/\{safe\}/g, params.safe)
      .replace(/\{cash\}/g, params.cash)
      .replace(/\{daysLeft\}/g, daysLeftVal)
      .replace(/\{silentDays\}/g, silentDaysVal)
      .replace(/\{days\}/g, params.days)
      .replace(/\{diff\}/g, params.diff)
      .replace(/\{cycle\}/g, params.cycle)
      .replace(/\{top\}/g, params.top)
      .replace(/\{cur\}/g, curVal);

  const rawBody = detailLevel === "minimal" ? template.minimalBody : template.body;
  return {
    title: replaceTokens(template.title).replace(/\{[^}]+\}/g, "").replace(/\s+/g, " ").trim(),
    body: detailLevel === "minimal" ? rawBody : replaceTokens(rawBody),
  };
}
