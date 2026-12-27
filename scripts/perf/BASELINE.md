# Phase 1 Step 0 — Performance Baseline (Before Code Changes)

Measured on commit `6aca707` (`master`) before any Phase 1 code modifications.

## Test Environment & Seed

- **Device / Emulator**: `Pixel_Tablet` AVD — `sdk_gphone16k_x86_64` (Android 17 / API 37, `x86_64`, software SwiftShader GPU, 2560×1600)
- **Seed Database**: `scripts/perf/financy-10k.db` generated deterministically via `node scripts/perf/seed10k.cjs` (3.49 MB):
  - 10,000 transactions across 24 months (incl. ~1.5% soft-deleted, ~3% secret wallet, ~2% archived wallet, 120 rows in last 3 days)
  - 8 wallets (Cash, CIB Bank, InstaPay, Credit Card, Vodafone Cash, Savings, Secret Vault `is_secret=1`, Archived Wallet `archived=1`)
  - 20 categories (16 expense, 4 income, Arabic/English)
  - 4 monthly budgets

## Baseline Measurements

| Metric | Baseline (Before) | Method / Notes |
| --- | ---: | --- |
| Cold start (`am start -W` TotalTime, median of 5) | **7,627 ms** (non-zero median **8,722.5 ms**) | Runs: `9818, 10256, 0*, 7627, 7363` ms (`*Run 3` timed out/0 in `am start -W` while ActivityManager waited) |
| Cold start → first interactive Dashboard (median of 5) | **14,351 ms** | Runs: `15519, 14351, 16955, 11194, 11467` ms; detected when `MainActivity` mounts ≥ 80 React views (`views=238`) |
| Transaction list scroll jank (10k seed, 12 swipes) | **100.00%** (89 / 89 janky frames) | `dumpsys gfxinfo`: p50 `250ms`, p90 `500ms`, p95 `750ms`, p99 `3800ms` |
| Release APK size (`arm64-v8a`) | **44.53 MB** (`46,691,062` B) | `./gradlew assembleRelease` |
| Release AAB size (`arm64-v8a`) | **54.50 MB** (`57,152,236` B) | `./gradlew bundleRelease` |
| JS bundle size (minified Android prod) | **7.25 MB** (`7,604,628` B) | `npx expo export:embed --platform android --dev false --minify true` (2,764 sources; Hermes bytecode in APK `8.48 MB` compressed) |
| Dashboard load (SQLite + JS agg, 10k seed, median of 5) | **333.12 ms** | `node scripts/perf/benchQueries.cjs --mode=baseline` (runs: `258.84, 209.81, 333.12, 425.88, 558.60`) |
| Transaction list first page (10k seed, median of 5) | **288.04 ms** | `benchQueries.cjs --mode=baseline` (runs: `378.65, 354.61, 288.04, 218.02, 231.39`) |
| Analysis screen compute (10k seed, median of 5) | **691.72 ms** | `benchQueries.cjs --mode=baseline` (runs: `742.74, 691.72, 647.24, 699.33, 450.87`) |
| Search keystroke response (10k seed, median of 5) | **431.95 ms** | `benchQueries.cjs --mode=baseline` (runs: `262.19, 463.70, 453.91, 345.98, 431.95`) |

## Top 10 JS Bundle Contributors (Source Map Weight)

| # | Package / Module | Source KB |
| ---: | --- | ---: |
| 1 | `react-native` | 2,065.6 KB |
| 2 | `xlsx` (eagerly imported!) | 1,276.5 KB |
| 3 | `@firebase/firestore` | 1,212.9 KB |
| 4 | `react-native-reanimated` | 920.9 KB |
| 5 | `src/features/analysis` | 648.9 KB |
| 6 | `@expo/vector-icons` | 564.5 KB |
| 7 | `date-fns` | 523.3 KB |
| 8 | `@shopify/react-native-skia` | 378.9 KB |
| 9 | `react-reconciler` | 377.3 KB |
| 10 | `@firebase/auth` | 362.2 KB |

## Top Native APK Entries (`arm64-v8a`)

1. `assets/index.android.bundle` (Hermes bytecode): 8.48 MB compressed
2. `lib/arm64-v8a/librnskia.so` (`@shopify/react-native-skia`): 4.43 MB compressed
3. `lib/arm64-v8a/libmlkit_google_ocr_pipeline.so`: 4.20 MB compressed
4. `classes.dex` + `classes2.dex`: 5.28 MB compressed
5. `lib/arm64-v8a/libreactnative.so`: 2.22 MB compressed
6. `org/bouncycastle/pqc/.../*.properties`: >3.18 MB compressed

## How to Re-Run

```bash
node scripts/perf/seed10k.cjs
node scripts/perf/benchQueries.cjs --mode=baseline
node scripts/perf/analyzeBundle.cjs
node scripts/perf/measureAndroid.cjs --device=<adb-serial> --db=scripts/perf/financy-10k.db --runs=5
```
