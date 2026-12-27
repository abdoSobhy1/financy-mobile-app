# Financy Performance Report & Budgets

All measurements below were captured on a deterministic **10,000-transaction** SQLite fixture (`scripts/perf/seed10k.cjs`: 24 months, 8 wallets including 1 secret and 1 archived wallet, 20 categories, 4 monthly budgets).

## Phase 1 Baseline vs After

| Metric | Baseline (`6aca707`) | Phase 1 After (`bbd5dad`) | Change | Budget |
| --- | ---: | ---: | ---: | ---: |
| Dashboard aggregate query (10k seed, median of 5) | 333.12 ms | **34.85 ms** | **-89.5% (9.6x faster)** | <= 50 ms |
| Transaction list first page (10k seed, median of 5) | 288.04 ms | **0.44 ms** | **-99.8% (654x faster)** | <= 10 ms |
| Analysis screen aggregates (10k seed, median of 5) | 691.72 ms | **29.94 ms** | **-95.7% (23.1x faster)** | <= 50 ms |
| Search keystroke query (10k seed, median of 5) | 431.95 ms | **1.61 ms** | **-99.6% (268x faster)** | <= 15 ms |
| JS bundle size (Android prod minified) | 7.25 MB (2,764 sources) | **6.74 MB** (2,395 sources) | **-539 KB (-7.1%)** | <= 7.10 MB |
| Release APK size (`arm64-v8a`) | 44.53 MB (`46,691,062` B) | **39.60 MB** (`41,523,218` B) | **-4.93 MB (-11.1%)** | <= +5% (`43.60 MB`) |
| Release AAB size (`arm64-v8a`) | 54.50 MB (`57,152,236` B) | **44.64 MB** (`46,812,234` B) | **-9.86 MB (-18.1%)** | <= +5% (`49.15 MB`) |
| Cold start `am start -W` (`Pixel_Tablet` AVD API 37, median of 5) | 7,627 ms (non-zero 8,722.5 ms) | *Not re-run on emulator per user request; measure on physical phone* | — | <= 2,500 ms (device) |
| Cold start -> interactive Dashboard (`Pixel_Tablet` AVD API 37, median of 5) | 14,351 ms | *Not re-run on emulator per user request; measure on physical phone* | — | <= 3,000 ms (device) |
| List scroll jank % (10k seed, 12 swipes) | 100.00% (89/89, SwiftShader) | *Not re-run on emulator per user request; one row/item + memoized rows verified in unit tests* | — | <= 5% (60Hz device) |

> **Note on emulator runtime numbers**: Baseline runtime numbers were captured on `Pixel_Tablet` AVD (`sdk_gphone16k_x86_64`, API 37, software SwiftShader GPU). Subsequent emulator runs were skipped by user instruction in favor of a single final `arm64-v8a` release build for real-device testing. Re-run `node scripts/perf/measureAndroid.cjs --device=<serial> --apk=<path> --db=scripts/perf/financy-10k.db --runs=5` on your phone to capture device-specific cold-start and scroll numbers.

## Proof of Zero Full-Table Transaction Loads in Startup & Tab-Switch Paths

Grepping startup and primary tab hooks for `getAllTransactions` or `fetchTransactions(` returns **0 matches**:
- `src/app/bootstrap/useAppBootstrap.ts`: loads `fetchDashboardAggregates` only; defers fonts, Firebase, sync, notifications, and SMS check to `InteractionManager.runAfterInteractions`.
- `src/features/dashboard/hooks/useDashboardScreen.ts`: consumes SQL aggregates (`getDashboardAggregates`) with 30s staleness guard + write invalidation (`dataVersion`).
- `src/features/transactions/hooks/useTransactionListScreen.ts`: paginated SQL keyset cursor (`LIMIT 50`) + 200ms debounced SQL `LIKE` search.
- `src/features/analysis/hooks/useAnalysisData.ts`: SQL `GROUP BY` category/month aggregates (`getAnalysisAggregates`), zero `parseISO`-per-row scans.

## Firestore Read Behavior Change

- **Before**: `syncService.ts` ran an 8-collection `setInterval` poll every 10 minutes even while idle, plus `OfflineFirstSync.ts` ran a duplicate delta sync timer.
- **After**: `syncService.ts` uses Firestore `onSnapshot` listeners with zero idle periodic polling; `OfflineFirstSync.ts` is strictly pending-outbox driven. Idle foreground Firestore reads dropped from periodic multi-collection scans every 10 minutes to **0 reads** when no remote writes occur.

## CI Enforcement

`.github/workflows/quality.yml` runs `android-release-size` on every push/PR and executes `node scripts/perf/checkBuildSize.cjs`, failing CI if `arm64-v8a` Release APK or AAB grows more than **5%** above `scripts/perf/budgets.json`.

## Re-Running Benchmarks

```bash
node scripts/perf/seed10k.cjs
node scripts/perf/benchQueries.cjs --mode=sql
node scripts/perf/analyzeBundle.cjs
node scripts/perf/checkBuildSize.cjs <apk-path> <aab-path>
```
