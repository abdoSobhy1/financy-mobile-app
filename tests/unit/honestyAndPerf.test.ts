import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";
import authReducer, { setUser } from "../../src/features/auth/store/authSlice";
import {
  buildDirectLiveVoiceConnection,
  isLiveVoiceSupportedFor,
} from "../../src/features/analysis/services/liveVoiceSupport";
import {
  CollectionMarkerStore,
  SerialQueue,
  createSingleFlight,
  debounce,
} from "../../src/infrastructure/sync/syncGuards";
import { parseSharedText } from "../../src/features/transactions/services/shareIntakeService";
import {
  buildWidgetThemePalette,
  computeWidgetSnapshot,
  isWidgetSelectionFresh,
  WIDGET_SELECTION_TTL_MS,
} from "../../src/features/wallets/services/widgetDataService";
import {
  DatabaseManager,
  runDatabaseMigrations,
  type SqliteLikeDatabase,
} from "../../src/infrastructure/database";
import { db } from "../../src/infrastructure/database/repositories";

// Plain JS plugin helper, loaded directly.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { replaceOrThrow } = require("../../plugins/patchUtils");

function wrapNodeSqlite(raw: DatabaseSync): SqliteLikeDatabase {
  const flatten = (params: any[]) =>
    params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async getFirstAsync<T = any>(sql: string, ...params: any[]): Promise<T | null> {
      return (raw.prepare(sql).get(...flatten(params)) as T) ?? null;
    },
    async getAllAsync<T = any>(sql: string, ...params: any[]): Promise<T[]> {
      return raw.prepare(sql).all(...flatten(params)) as T[];
    },
    async runAsync(sql: string, ...params: any[]) {
      return raw.prepare(sql).run(...flatten(params));
    },
  };
}

export async function runHonestyAndPerfTests(): Promise<void> {
  // Auth: initial state is loading so SignIn never flashes before restore.
  const initial = authReducer(undefined, { type: "@@init" } as any);
  assert.equal(initial.loading, true, "auth starts loading");
  const resolved = authReducer(initial, setUser(null));
  assert.equal(resolved.loading, false, "setUser resolves loading");

  // Live voice support is honest: Android + full native module only.
  const fullModule = {
    startLiveMicStream: () => {},
    startLiveAudioPlayback: () => {},
    feedLiveAudioChunk: () => {},
  };
  assert.equal(isLiveVoiceSupportedFor("ios", fullModule), false);
  assert.equal(isLiveVoiceSupportedFor("android", null), false);
  assert.equal(isLiveVoiceSupportedFor("android", { startLiveMicStream: () => {} }), false);
  assert.equal(isLiveVoiceSupportedFor("android", fullModule), true);

  // API key travels in a header, never in the WebSocket URL.
  const conn = buildDirectLiveVoiceConnection("test-key-123");
  assert.equal(conn.url.includes("test-key-123"), false);
  assert.equal(conn.url.includes("key="), false);
  assert.equal(conn.headers["x-goog-api-key"], "test-key-123");

  // Sync guards: single-flight shares one run.
  let runs = 0;
  const flight = createSingleFlight(async () => {
    runs += 1;
    await new Promise((r) => setTimeout(r, 5));
    return runs;
  });
  const [a, b] = await Promise.all([flight(), flight()]);
  assert.equal(runs, 1);
  assert.equal(a, b);

  // Serial queue preserves order even when tasks have different delays.
  const order: number[] = [];
  const queue = new SerialQueue();
  await Promise.all([
    queue.enqueue(async () => {
      await new Promise((r) => setTimeout(r, 10));
      order.push(1);
    }),
    queue.enqueue(async () => {
      order.push(2);
    }),
  ]);
  assert.deepEqual(order, [1, 2]);

  // Debounce coalesces a burst into one call.
  let calls = 0;
  const debounced = debounce(() => {
    calls += 1;
  }, 5);
  debounced();
  debounced();
  debounced();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 1);

  // Per-collection markers advance independently and never backwards.
  const store = new Map<string, string>();
  const markers = new CollectionMarkerStore({
    getItem: async (k) => store.get(k) ?? null,
    setItem: async (k, v) => {
      store.set(k, v);
    },
  });
  await markers.advance("transactions", 1000);
  assert.equal(await markers.get("transactions", 0), 1000);
  assert.equal(await markers.get("wallets", 42), 42, "other collection keeps fallback");
  await markers.advance("transactions", 500);
  assert.equal(await markers.get("transactions", 0), 1000, "marker never moves backwards");

  // Widget selection TTL.
  const nowMs = 1_000_000;
  assert.equal(isWidgetSelectionFresh(nowMs - 1000, nowMs), true);
  assert.equal(isWidgetSelectionFresh(nowMs - WIDGET_SELECTION_TTL_MS - 1, nowMs), false);
  assert.equal(isWidgetSelectionFresh(null, nowMs), false);
  assert.equal(isWidgetSelectionFresh(0, nowMs), false);

  // Plugin patches throw on a missing anchor instead of silently no-oping.
  assert.equal(replaceOrThrow("a b", "b", "c", "demo"), "a c");
  assert.throws(() => replaceOrThrow("a b", /missing/, "c", "demo anchor"), /demo anchor/);

  // Shares always need review; there is no auto-save status.
  const shared = parseSharedText("Your account was debited EGP 250.00 at CARREFOUR", {
    categories: [],
  });
  assert.notEqual(shared.status, "invalid");
  assert.equal(shared.status, "needs_review");
  assert.equal(parseSharedText("hello there", { categories: [] }).status, "invalid");

  // DB-backed: analysis grouping merges by category id; todayExpenses is
  // independent of the selected period; widget snapshot carries hideBalances.
  const rawDb = new DatabaseSync(":memory:");
  const wrapped = wrapNodeSqlite(rawDb);
  const dbManager = DatabaseManager.getInstance();
  const prevDb = (dbManager as any).db;
  const prevInit = (dbManager as any).isInitialized;
  const prevPromise = (dbManager as any).initPromise;
  try {
    await runDatabaseMigrations(wrapped);
    (dbManager as any).db = wrapped;
    (dbManager as any).isInitialized = true;
    (dbManager as any).initPromise = Promise.resolve();

    const now = new Date();
    rawDb.exec(`
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived, updated_at, sync_updated_at, deleted, sync_status) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced');
    `);
    const cat = await db.categories.createCategory({
      name: "Food",
      type: "expense",
      color: "teal",
      icon: "fast-food",
      entryCount: 0,
      updatedAt: now.getTime(),
    });
    await db.transactions.createTransaction({
      amount: 100,
      type: "expense",
      categoryId: cat.id,
      accountId: "default_cash",
      description: "lunch",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });
    // Same category id carrying an income row must not split the category.
    await db.transactions.createTransaction({
      amount: 999,
      type: "income",
      categoryId: cat.id,
      accountId: "default_cash",
      description: "odd income row",
      date: now.toISOString(),
      updatedAt: now.getTime(),
    });

    const rangeStart = new Date(now.getTime() - 86400000).toISOString();
    const rangeEnd = new Date(now.getTime() + 86400000).toISOString();
    const analysis = await db.transactions.getAnalysisAggregates({
      startIso: rangeStart,
      endIso: rangeEnd,
      trendStartIso: rangeStart,
      trendEndIso: rangeEnd,
    });
    const foodRows = analysis.categoryTotals.filter((c: any) => c.categoryId === cat.id);
    assert.equal(foodRows.length, 1, "one row per category id");
    assert.equal(foodRows[0].amount, 100, "total counts only the category's own type");

    // Period entirely in the past: todayExpenses still reflects today.
    const wallets = await db.wallets.getAllWallets();
    const past = new Date(now.getTime() - 90 * 86400000);
    const dash = await db.transactions.getDashboardAggregates({
      startIso: past.toISOString(),
      endIso: new Date(past.getTime() + 86400000).toISOString(),
      prevStartIso: new Date(past.getTime() - 86400000).toISOString(),
      prevEndIso: past.toISOString(),
      todayStartIso: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
      todayEndIso: new Date(now.getTime() + 3600000).toISOString(),
      wallets,
      budgets: [],
    });
    assert.equal(dash.todayExpenses, 100, "todayExpenses independent of period range");

    await AsyncStorage.setItem("dashboardHideBalances", "true");
    await AsyncStorage.removeItem("financy_theme_accent_v1");
    const snap = await computeWidgetSnapshot(now);
    assert.equal(snap.hideBalances, true, "snapshot mirrors hide-balances toggle");
    assert.equal(typeof snap.dateKey, "string");
    assert.equal(snap.theme?.accentSeed, null, "Dynamic accent leaves widget in native Material You");
    assert.equal(snap.theme?.dark, undefined);

    await AsyncStorage.setItem("dashboardHideBalances", "false");
    await AsyncStorage.setItem("financy_theme_accent_v1", "#7C3AED");
    const snap2 = await computeWidgetSnapshot(now);
    assert.equal(snap2.hideBalances, false);
    assert.equal(snap2.theme?.accentSeed, "#7C3AED");
    assert.ok(snap2.theme?.light?.accentPrimary.startsWith("#"));
    assert.ok(snap2.theme?.dark?.surface.startsWith("#"));
    const palette = buildWidgetThemePalette("#2454FF");
    assert.ok(palette.light.accentContainer.startsWith("#"));
    assert.ok(palette.dark.onAccentPrimary.startsWith("#"));
    await AsyncStorage.removeItem("financy_theme_accent_v1");
  } finally {
    (dbManager as any).db = prevDb;
    (dbManager as any).isInitialized = prevInit;
    (dbManager as any).initPromise = prevPromise;
    rawDb.close();
  }

  console.log("honestyAndPerf tests passed");
}

runHonestyAndPerfTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
