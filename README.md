# Financy — Offline-First Personal Finance & Zero-Friction Cash OS

<div align="center">
  <img src="./assets/icon.png" alt="Financy Logo" width="96" height="96" />
  <h3>An Offline-First Android-First Expense Tracker Built for Cash-Heavy Spending</h3>
  <p>2-Tap Home-Screen Cash Widget • Local-First Learning Rules • Bank & InstaPay SMS/Notification Parsing • Egyptian Arabic Voice Logging • Smart Randomized English Nudges</p>
</div>

---

## 💡 Why Financy?

Most expense trackers fail because every small cash purchase costs a decision—opening the app, picking a wallet, picking a category, typing an amount. **Financy** removes that friction while staying **100% offline-first** on local **SQLite** (`PRAGMA user_version` migrations, integer minor-unit money math, guest mode with zero login required) and optional conflict-resilient **Firebase Cloud Sync**.

---

## ✨ Key Product & Engineering Features

### 1. ⚡ 2-Tap Android Home-Screen Cash Widget, Shortcuts & Share Target
- **Native Kotlin `AppWidgetProvider` (`4×2` & `4×1`, RTL, Dark/Light)**: Shows today's spend, daily safe-to-spend until payday, cash wallet balance, amount chips (`20 / 50 / 100 / Other`), and your top 4 frequent cash categories.
- **Zero-Launch 2-Tap Capture + 10s Undo**: Tap amount → tap category (or reverse) to write directly to SQLite + sync outbox via `WidgetHeadlessTask` without opening the app, with a 10-second "Undo" banner and double-tap debounce.
- **App Shortcuts & Share Target**: Long-press shortcuts (Log Cash, Voice, Scan Receipt) plus Android `ACTION_SEND` sharing for bank text or receipt/InstaPay screenshots.
- **Unified Expo Config Plugin (`plugins/withFinancyNative.js`)**: Clean `npx expo prebuild --platform android` reproduces the widget, shortcuts, share target, SMS receiver, bank notification listener, and native modules from source.

### 2. 🧠 Local-First Learning, Egyptian Arabic Capture & Strict Privacy
- **Local Learned Rules (`merchant_rules`, `sender_rules`, `capture_patterns`)**: Correct a merchant once and future captures pre-fill automatically with calibrated confidence (`exact rule` → high confidence, `fuzzy` → confirm, `uncertain/foreign currency` → review inbox). Inspect, add, or delete rules anytime in Settings.
- **Egyptian Arabic Voice & Multi-Item Cash Capture**: Parses phrases like `"قهوة ٥٠ ومواصلات ٢٠"`, Arabic-Indic digits (`٠-٩`), Egyptian spoken numbers (`ألف`, `ألفين`, `نص`, `ربع`, `خمسيناية`, `مية وخمسين`), and decimal commas (`12,50` → `12.50`). Measured parser-only (no test-side synonym oracle) in CI on a **100-sample synthetic eval set** (60 cash phrases + 40 bank SMS), plus negative OTP/promo/declined/balance-only/pending-request samples that must not parse: **100.0% amount accuracy (100/100)**, **59.8% category accuracy (58/97)** on that synthetic suite. Synthetic-suite numbers are not a real-world accuracy claim; category guessing is the known weak spot.
- **Privacy Guardrails**: Raw SMS/notification text never leaves the device by default and is never stored in plaintext. Cloud SMS AI is opt-in only with an Arabic disclosure and automatic redaction of balances, card fragments, references, and digit sequences ≥ 4. Secret wallets (`is_secret`) are excluded from the widget, notifications, default exports, and every AI surface (chat, insights, live voice, SMS, OCR).

### 3. 🔔 Smart Randomized English Nudges
- **Replaces Fixed Reminders**: Learns your active windows from transaction/app activity over 28 days (defaults `10:00–13:00` and `18:00–22:00`), randomizes minutes, respects editable quiet hours (`23:00–08:00`), caps daily nudges at **5/day by default** (configurable `0–5`, counting ones already shown), pauses 3 days after 3 consecutive dismissals, and suppresses automatically once you log 2+ transactions or tap "No Spend Today".
- **Data-Backed English Templates × 3 Tones**: calm, playful, and direct, with no-repeat rotation and minimal lock-screen content by default (no amounts on the lock screen unless you opt in).
- **Actionable Notification Buttons**: "Log Cash" (or "Voice" if set as the primary action), "No Spend Today" (background), and "Snooze 2h" (background, once/day). Android shows at most 3 action buttons.

### 4. 📊 SQLite Performance & Measured Benchmarks
Re-measured 2026-12-29 on a deterministic **10,000-transaction** SQLite fixture (`scripts/perf/seed10k.cjs`, median of 5 runs, Node v24.22.1 on x86_64, development host — not a phone). "JS baseline" simulates the old load-everything-into-JS path; "SQL" is a hand-written approximation of the repository queries in `scripts/perf/benchQueries.cjs`, not the exact repository SQL, so treat these as order-of-magnitude, host-specific numbers. No speedup ratios are claimed.
- **Dashboard aggregates**: `65.35 ms` (JS baseline) → **`10.35 ms`** (SQL approximation)
- **Transaction list first page (`LIMIT 50`)**: `75.54 ms` → **`0.35 ms`**
- **Analysis aggregates**: `78.23 ms` → **`16.36 ms`**
- **Search keystroke**: `72.67 ms` → **`0.89 ms`**
- Query budgets from `scripts/perf/budgets.json` are enforced in CI by `scripts/perf/checkQueryBudgets.cjs`; the APK/AAB size budget (`<= +5%`) by `scripts/perf/checkBuildSize.cjs`. Bundle and cold-start numbers were not re-measured in this pass and are not claimed here.
- Full breakdown and re-run instructions: [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

### 5. 👛 Multi-Wallet Cockpit, Secret Vaults, Payday Budgets & Data Portability
- **Integer Minor-Unit Money Math**: Exact qirsh/cents calculations across SQLite and JS; foreign currencies are flagged for review rather than booked 1:1 into base currency.
- **Complete Import/Export**: Lazy-loaded SheetJS `xlsx 0.20.3` Excel export/import, CSV, JSON backup, and raw SQLite `.db` backup (excluding secret wallets by default).

---

## 🏗️ Technical Stack

| Layer | Technology |
| :--- | :--- |
| **Framework** | React Native `0.86` + Expo SDK `57` (New Architecture & Hermes Bytecode) |
| **Language** | TypeScript `6.0` (Strict mode) |
| **Local Database** | `expo-sqlite` with `PRAGMA user_version` migrations & composite indexes |
| **State Management** | Redux Toolkit (`@reduxjs/toolkit`) with staleness guards + SQLite repositories |
| **Cloud & Auth** | Optional Firebase Authentication + Cloud Firestore (Transactional Outbox + `onSnapshot`) |
| **OCR & Speech** | `@dariyd/react-native-text-recognition`, `react-native-document-scanner-plugin`, `@jamsch/expo-speech-recognition` |
| **Security** | `expo-secure-store` for API keys; Gemini key sent in the `x-goog-api-key` header (including the Live Voice WebSocket), never in a URL |
| **UI & Charts** | Dark/Light Theme Engine, `react-native-reanimated`, `react-native-svg` |
| **Build Optimization** | R8 Code Shrinking, Resource Shrinking, `arm64-v8a` ABI Filtering (APK/AAB size budget enforced in CI) |

---

## 📂 Project Architecture

Financy follows a strict **Feature-Based Clean Architecture** verified automatically in CI (`npm run check:architecture`):

```text
src/
├── app/                 # Bootstrap lifecycle, deep-link/share routing, navigation, Redux store
├── features/            # Domain-isolated product features
│   ├── analysis/        # SQL aggregates, SVG charts, AI chat, Live Voice, proactive insights
│   ├── auth/            # Authentication, guest mode, session & key cleanup
│   ├── budgets/         # Payday-aligned monthly budgets & once-per-day alerts
│   ├── categories/      # Bilingual category dictionary & custom icon/color management
│   ├── dashboard/       # Net balance cockpit, safe-to-spend, quick-add slots
│   ├── debts/           # Loans, credit card installments & repayment schedules
│   ├── import/          # Lazy xlsx 0.20.3 / CSV / JSON / SQLite backup & import wizard
│   ├── receipts/        # On-device ML Kit OCR & optional Vision AI
│   ├── settings/        # Currency, cycle, theme, Learned Rules, Smart Nudges, AI & data
│   ├── sms/             # Native Android bank SMS & notification listener, local parser
│   ├── transactions/    # Paginated ledger, learning rules, dedupe, share intake, quick add
│   ├── voice/           # Egyptian Arabic voice recognition & instant high-confidence logging
│   └── wallets/         # Multi-account management, Secret Vaults, Android Widget data/headless task
├── infrastructure/      # SQLite migrations, Firebase, Outbox Sync, AI clients, Smart Nudges
└── shared/              # Pure UI primitives, theme tokens, minor-unit money, privacy redactor
plugins/                 # Unified Expo config plugin (withFinancyNative) + authoritative Kotlin/XML sources
scripts/perf/            # 10k seed, SQL/bundle/Android benchmark scripts & CI size budgets
tests/unit/              # Automated unit, parity, privacy, eval-set, and migration tests
```

---

## 🚀 Getting Started

### Prerequisites
- **Node.js** `>= 22`
- **Android Studio** (Android SDK 36 & NDK 27)
  > Build with an **Expo Development Build** (`npx expo run:android`) rather than Expo Go because Financy includes custom native Android modules (widget, shortcuts, share target, SMS receiver, bank notification listener, ML Kit OCR).

```bash
git clone https://github.com/abdoSobhy1/financy-mobile-app.git
cd financy-mobile-app
npm install
npx expo prebuild --platform android --no-install
```

### Build Release APK (`arm64-v8a`)

```bash
cd android && ./gradlew assembleRelease
```

### Quality Checks & Tests

```bash
npm run check                # check:architecture + typecheck + full unit/eval/privacy/parity suite
```

---

## 📄 License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.

## 👨‍💻 Author

**Abdelrahman Sobhy**
- GitHub: [@abdoSobhy1](https://github.com/abdoSobhy1)
