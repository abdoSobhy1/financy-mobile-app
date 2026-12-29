# Financy Performance Report & Budgets

## Re-measured query benchmarks (2026-12-29)

Deterministic **10,000-transaction** SQLite fixture (`scripts/perf/seed10k.cjs`:
24 months, 8 wallets including 1 secret and 1 archived wallet, 20 categories,
4 monthly budgets), median of 5 runs, Node v24.22.1 on x86_64 (development
host, not a phone).

- "JS baseline" (`--mode=baseline`) simulates the old load-everything-into-JS path.
- "SQL" (`--mode=sql`) is a **hand-written approximation** of the repository
  queries in `scripts/perf/benchQueries.cjs`; it is not the exact repository
  SQL (it omits some clauses such as the full public-wallet clause and the
  filtered net-total). Treat the numbers as order-of-magnitude and
  host-specific. No speedup ratios are claimed: earlier ratio claims compared
  runs from different hosts and have been removed.

| Metric (10k seed, median of 5) | JS baseline | SQL approximation | CI budget |
| --- | ---: | ---: | ---: |
| Dashboard aggregates | 65.35 ms | 10.35 ms | <= 50 ms |
| Transaction list first page | 75.54 ms | 0.35 ms | <= 10 ms |
| Analysis aggregates | 78.23 ms | 16.36 ms | <= 50 ms |
| Search keystroke | 72.67 ms | 0.89 ms | <= 15 ms |

## Not re-measured in this pass (no current claim)

JS bundle size, release APK/AAB size, cold start, and list scroll jank were
not re-measured on 2026-12-29 (no Android build or device run in this pass),
so this document makes no current claim for them. Historical baseline
measurements live in `scripts/perf/BASELINE.md` and describe that older
commit/host only. The APK/AAB `<= +5%` size budget is still enforced in CI
against `scripts/perf/budgets.json` when CI builds the artifacts.

## Startup critical path (what actually runs before splash hides)

- `src/app/bootstrap/useAppBootstrap.ts`: runs `dbManager.init()` +
  settings/categories/budgets/wallets + `fetchDashboardAggregates` before
  hiding splash; fonts, Firebase, sync, notifications, widget sync, and the
  SMS check are deferred to `InteractionManager.runAfterInteractions`.
  Permission prompts are not shown during bootstrap; SMS/notification
  permission is requested from Settings with an in-app explanation first.
- `src/features/dashboard/hooks/useDashboardScreen.ts`: consumes SQL
  aggregates (`getDashboardAggregates`) with a 30s staleness guard + write
  invalidation (`dataVersion`).
- `src/features/transactions/hooks/useTransactionListScreen.ts`:
  keyset-paginated SQL (`LIMIT 50`) + 200ms debounced SQL `LIKE` search +
  one row per transaction with memoized `TransactionRowItem` and stable
  press callbacks.
- Analysis aggregates come from SQL `GROUP BY` category/month queries
  (`getAnalysisAggregates` in the transactions repository).

## Firestore read behavior

- `syncService.ts` uses Firestore `onSnapshot` listeners (no idle periodic
  polling), single-flight initialization, serialized per-collection snapshot
  handling, and per-collection delta markers.
- `OfflineFirstSync.ts` is pending-outbox driven; network-restore sync is
  debounced and runs push-then-pull sequentially.

## CI enforcement

`.github/workflows/quality.yml`:
- `check` job runs `node scripts/perf/checkQueryBudgets.cjs`, failing if a
  SQL-mode benchmark median exceeds `scripts/perf/budgets.json`
  `queryBudgetsMs`.
- `android-release-size` job runs `node scripts/perf/checkBuildSize.cjs`,
  failing if the `arm64-v8a` release APK or AAB grows more than 5% above
  `scripts/perf/budgets.json`.
- `prebuild-diff` job regenerates `android/` with
  `npx expo prebuild --platform android --clean --no-install` and fails if
  the committed `android/` differs.

## Re-running benchmarks

```bash
node scripts/perf/seed10k.cjs /tmp/financy-10k.db
node scripts/perf/benchQueries.cjs --mode=baseline /tmp/financy-10k.db
node scripts/perf/benchQueries.cjs --mode=sql /tmp/financy-10k.db
node scripts/perf/checkQueryBudgets.cjs
node scripts/perf/checkBuildSize.cjs <apk-path> <aab-path>
```
