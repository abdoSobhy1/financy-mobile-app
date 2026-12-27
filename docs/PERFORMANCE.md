# Financy Performance Report & Budgets

All database measurements below were captured on a deterministic **10,000-transaction** SQLite fixture (`scripts/perf/seed10k.cjs`: 24 months, 8 wallets including 1 secret and 1 archived wallet, 20 categories, 4 monthly budgets).

## Baseline vs Phase 1 vs Final (All 4 Phases)

| Metric | Baseline (`6aca707`) | Phase 1 (`bbd5dad`) | Final (All 4 Phases) | Change vs Baseline | CI Budget |
| --- | ---: | ---: | ---: | ---: | ---: |
| Dashboard aggregate query (10k seed, median of 5) | 333.12 ms | 34.85 ms | **17.34 ms** | **-94.8% (19.2x faster)** | <= 50 ms |
| Transaction list first page (10k seed, median of 5) | 288.04 ms | 0.44 ms | **0.35 ms** | **-99.9% (823x faster)** | <= 10 ms |
| Analysis screen aggregates (10k seed, median of 5) | 691.72 ms | 29.94 ms | **14.80 ms** | **-97.9% (46.7x faster)** | <= 50 ms |
| Search keystroke query (10k seed, median of 5) | 431.95 ms | 1.61 ms | **0.80 ms** | **-99.8% (540x faster)** | <= 15 ms |
| JS bundle size (Android prod minified) | 7.25 MB (`7,604,628` B, 2,764 sources) | 6.74 MB (`7,064,685` B, 2,395 sources) | **6.86 MB** (`7,191,858` B, 2,405 sources) | **-413 KB (-5.4%)** | <= 7.25 MB |
| Release APK size (`arm64-v8a`) | 44.53 MB (`46,691,062` B) | 39.60 MB (`41,523,218` B) | **40.17 MB** (`42,117,032` B) | **-4.36 MB (-9.8%)** | <= +5% (`43.60 MB`) |
| Release AAB size (`arm64-v8a`) | 54.50 MB (`57,152,236` B) | **44.64 MB** (`46,812,234` B) | *Skipped on final build per user request* | **-9.86 MB (-18.1% at P1)** | <= +5% (`49.15 MB`) |
| Cold start `am start -W` (`Pixel_Tablet` AVD API 37, median of 5) | 7,627 ms (non-zero 8,722.5 ms) | *Emulator skipped per user request* | *Measure on physical phone* | — | <= 2,500 ms (device) |
| Cold start -> interactive Dashboard (`Pixel_Tablet` AVD API 37, median of 5) | 14,351 ms | *Emulator skipped per user request* | *Measure on physical phone* | — | <= 3,000 ms (device) |
| List scroll jank % (10k seed, 12 swipes) | 100.00% (89/89, SwiftShader) | *Emulator skipped per user request* | *One row/tx + `React.memo` verified in unit tests* | — | <= 5% (60Hz device) |

> **Note on emulator runs**: Baseline runtime timings were recorded on `Pixel_Tablet` AVD (`sdk_gphone16k_x86_64`, API 37, SwiftShader software GPU). Post-change emulator runs and final AAB packaging were skipped per user instruction; final `arm64-v8a` Release APK (`scripts/perf/final-arm64.apk`, `40.17 MB`) was built cleanly and verified against the `+5%` size budget (`+1.43%` vs Phase 1 baseline, `-9.8%` vs pre-overhaul baseline).

## Proof of Zero Full-Table Transaction Loads in Startup & Tab-Switch Paths

Grepping startup and primary tab hooks for `getAllTransactions` or `fetchTransactions(` returns **0 matches**:
- `src/app/bootstrap/useAppBootstrap.ts`: runs `dbManager.init()` + settings/categories/budgets/wallets + `fetchDashboardAggregates` only before hiding splash; defers fonts, Firebase, sync, notifications, widget sync, and SMS check to `InteractionManager.runAfterInteractions`.
- `src/features/dashboard/hooks/useDashboardScreen.ts`: consumes SQL aggregates (`getDashboardAggregates`) with 30s staleness guard + write invalidation (`dataVersion`).
- `src/features/transactions/hooks/useTransactionListScreen.ts`: keyset-paginated SQL (`LIMIT 50`) + 200ms debounced SQL `LIKE` search + one row per transaction with memoized `TransactionRowItem`.
- `src/features/analysis/hooks/useAnalysisData.ts`: SQL `GROUP BY` category/month aggregates (`getAnalysisAggregates`), zero `parseISO`-per-row loops.

## Firestore Read Behavior Change

- **Before**: `syncService.ts` ran an 8-collection `setInterval` poll every 10 minutes while idle, plus `OfflineFirstSync.ts` ran a duplicate delta sync timer.
- **After**: `syncService.ts` uses Firestore `onSnapshot` listeners with zero idle periodic polling; `OfflineFirstSync.ts` is strictly pending-outbox driven (**0 periodic idle reads**).

## CI Enforcement

`.github/workflows/quality.yml` runs `android-release-size` on every push/PR and executes `node scripts/perf/checkBuildSize.cjs`, failing CI if `arm64-v8a` Release APK or AAB grows more than **5%** above `scripts/perf/budgets.json`.

## Re-Running Benchmarks

```bash
node scripts/perf/seed10k.cjs
node scripts/perf/benchQueries.cjs --mode=sql
node scripts/perf/analyzeBundle.cjs
node scripts/perf/checkBuildSize.cjs <apk-path> <aab-path>
```
