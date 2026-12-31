import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";

// ── Minimal stateful React hook harness for invoking real hooks in Node ──
function createHookHarness<T>(renderHook: () => T) {
  const states: any[] = [];
  const refs: Array<{ current: any }> = [];
  const memos: Array<{ deps: any[] | undefined; value: any }> = [];
  const callbacks: Array<{ deps: any[] | undefined; fn: any }> = [];
  const effects: Array<{ deps: any[] | undefined; cleanup?: (() => void) | void }> = [];

  let stateIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let cbIdx = 0;
  let effectIdx = 0;
  let latest!: T;
  let isRendering = false;
  let pendingRerender = false;
  let pendingEffects: Array<{ idx: number; deps: any[] | undefined; effect: () => (() => void) | void }> = [];

  const depsChanged = (prev: any[] | undefined, next: any[] | undefined) => {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  };

  const reactMock = {
    createElement: (type: any, props: any, ...children: any[]) => ({
      type,
      props: { ...(props || {}), children },
    }),
    Fragment: "Fragment",
    useState: (initial: any) => {
      const idx = stateIdx++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (update: any) => {
        const nextVal =
          typeof update === "function" ? update(states[idx]) : update;
        if (!Object.is(states[idx], nextVal)) {
          states[idx] = nextVal;
          if (!isRendering) {
            rerender();
          } else {
            pendingRerender = true;
          }
        }
      };
      return [states[idx], setState];
    },
    useRef: (initial: any) => {
      const idx = refIdx++;
      if (!refs[idx]) refs[idx] = { current: initial };
      return refs[idx];
    },
    useMemo: (factory: () => any, deps?: any[]) => {
      const idx = memoIdx++;
      if (!memos[idx] || depsChanged(memos[idx].deps, deps)) {
        memos[idx] = { deps, value: factory() };
      }
      return memos[idx].value;
    },
    useCallback: (fn: any, deps?: any[]) => {
      const idx = cbIdx++;
      if (!callbacks[idx] || depsChanged(callbacks[idx].deps, deps)) {
        callbacks[idx] = { deps, fn };
      }
      return callbacks[idx].fn;
    },
    useEffect: (effect: () => (() => void) | void, deps?: any[]) => {
      const idx = effectIdx++;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ idx, deps, effect });
      }
    },
  };

  const rerender = () => {
    isRendering = true;
    pendingEffects = [];
    try {
      stateIdx = 0;
      refIdx = 0;
      memoIdx = 0;
      cbIdx = 0;
      effectIdx = 0;
      latest = renderHook();
    } finally {
      isRendering = false;
    }
    const toRun = pendingEffects.slice();
    pendingEffects = [];
    for (const item of toRun) {
      effects[item.idx]?.cleanup?.();
      effects[item.idx] = { deps: item.deps, cleanup: undefined };
      effects[item.idx].cleanup = item.effect();
    }
    if (pendingRerender) {
      pendingRerender = false;
      rerender();
    }
    return latest;
  };

  const unmount = () => {
    for (const eff of effects) {
      eff?.cleanup?.();
    }
  };

  return {
    reactMock,
    mount: () => rerender(),
    current: () => latest,
    rerender,
    unmount,
  };
}

function createRealSqliteAdapter(nativeDb: DatabaseSync) {
  return {
    execAsync: async (sql: string) => {
      nativeDb.exec(sql);
    },
    getFirstAsync: async <T = any>(sql: string, ...rawParams: any[]): Promise<T | null> => {
      const params =
        rawParams.length === 1 && Array.isArray(rawParams[0]) ? rawParams[0] : rawParams;
      const row = nativeDb.prepare(sql).get(...params);
      return (row ?? null) as T | null;
    },
    getAllAsync: async <T = any>(sql: string, ...rawParams: any[]): Promise<T[]> => {
      const params =
        rawParams.length === 1 && Array.isArray(rawParams[0]) ? rawParams[0] : rawParams;
      return nativeDb.prepare(sql).all(...params) as T[];
    },
    runAsync: async (sql: string, ...rawParams: any[]) => {
      const params =
        rawParams.length === 1 && Array.isArray(rawParams[0]) ? rawParams[0] : rawParams;
      return nativeDb.prepare(sql).run(...params);
    },
    closeAsync: async () => {
      nativeDb.close();
    },
  };
}

function findElements(node: any, predicate: (n: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props?.children) {
    findElements(node.props.children, predicate, out);
  }
  return out;
}

function extractText(node: any): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  if (Array.isArray(node)) return node.map(extractText).join("");
  return extractText(node.props?.children);
}

function makeDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function runBlockerHandlerTests(): Promise<void> {
  // Register .tsx compiler for rendering real AiChatBubble
  (require.extensions as any)[".tsx"] = function (mod: any, filename: string) {
    const src = readFileSync(filename, "utf8");
    const compiled = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.React,
        esModuleInterop: true,
        skipLibCheck: true,
      },
      fileName: filename,
    });
    return mod._compile(compiled.outputText, filename);
  };

  // Shared mutable test wiring for hooked React / Navigation / Redux / Toast / Alert
  let activeReactMock: any = null;
  const reactProxy: any = {
    __esModule: true,
    Fragment: "Fragment",
    createElement: (...args: any[]) => activeReactMock.createElement(...args),
    useState: (...args: any[]) => activeReactMock.useState(...args),
    useRef: (...args: any[]) => activeReactMock.useRef(...args),
    useMemo: (...args: any[]) => activeReactMock.useMemo(...args),
    useCallback: (...args: any[]) => activeReactMock.useCallback(...args),
    useEffect: (...args: any[]) => activeReactMock.useEffect(...args),
  };
  reactProxy.default = reactProxy;
  let currentRouteParams: any = {};
  const navCalls = { goBack: 0, replace: [] as any[], navigate: [] as any[] };
  const toastCalls = { success: [] as string[], error: [] as string[] };
  let reduxState: any = {
    auth: {
      user: {
        uid: "test_owner_uid",
        email: "owner@financy.app",
        displayName: "Owner",
        emailVerified: true,
        isGuest: false,
      },
      loading: false,
      error: null,
      isAuthenticated: true,
    },
    categories: { items: {}, ids: [] },
    budgets: { items: {}, ids: [] },
    transactions: { items: {}, dataVersion: 0 },
    debts: { items: {}, payments: {} },
    settings: { data: { currency: "EGP", billingPeriodStartDay: 1 } },
  };
  let dispatchImpl: (action: any) => any = () => ({ unwrap: async () => ({ id: "tx_mock" }) });
  let lastAlert: { title: string; message?: string; buttons?: any[] } | null = null;
  let sendAiChatMessageMock: (params: any) => Promise<any> = async () => ({
    assistantMessage: {
      id: "ai_new",
      role: "assistant",
      text: "Fresh reply",
      createdAt: new Date().toISOString(),
    },
  });
  let createLiveVoiceStreamerMock: (lang: any, file: string, cbs: any) => any = () => ({
    pushStreamedText: () => {},
    finish: async () => {},
    cancel: () => {},
  });
  let getAIConfigMock: () => Promise<any> = async () => ({
    provider: "gemini",
    model: "gemini-3.8-flash",
  });

  const stableNavigation = {
    goBack: () => {
      navCalls.goBack += 1;
    },
    replace: (...args: any[]) => {
      navCalls.replace.push(args);
    },
    navigate: (...args: any[]) => {
      navCalls.navigate.push(args);
    },
  };
  const stableDispatch = (action: any) => dispatchImpl(action);
  const stableToast = {
    showSuccess: (m: string) => toastCalls.success.push(m),
    showError: (m: string) => toastCalls.error.push(m),
  };
  const stableLiveVoice = {
    isSupported: false,
    isActive: false,
    activeChatSessionId: null,
    expandLiveSession: () => {},
    endLiveSession: async () => {},
    startLiveSession: async () => {},
  };

  const loader = Module as any;
  const origLoad = loader._load;
  loader._load = function (request: string, parent: any, isMain: boolean) {
    if (request === "react") return reactProxy;
    if (request === "@react-navigation/native") {
      return {
        useNavigation: () => stableNavigation,
        useRoute: () => ({ params: currentRouteParams }),
      };
    }
    if (request === "react-redux") {
      return {
        useSelector: (sel: (s: any) => any) => sel(reduxState),
        useDispatch: () => stableDispatch,
      };
    }
    if (request === "../../../shared/ui" || request.endsWith("/shared/ui")) {
      return {
        useToast: () => stableToast,
      };
    }
    if (request === "../../../shared/services/AlertService") {
      return {
        AlertService: {
          alert: (title: string, message?: string, buttons?: any[]) => {
            lastAlert = { title, message, buttons };
          },
        },
      };
    }
    if (request === "../../auth/hooks/useIsOwner") {
      return { useIsOwner: () => true };
    }
    if (request === "../providers/DeferredLiveVoiceProvider") {
      return {
        useLiveVoice: () => stableLiveVoice,
      };
    }
    if (request === "../services/freshAiDataset") {
      return {
        loadFreshAiDataset: async (ds: any) => ({
          ...ds,
          transactions: ds?.transactions || [],
          categories: ds?.categories || [],
          budgets: ds?.budgets || [],
          debts: ds?.debts || [],
          debtPayments: ds?.debtPayments || [],
          wallets: ds?.wallets || [],
          currency: "EGP",
          billingPeriodStartDay: 1,
          includeSecretVaults: false,
        }),
      };
    }
    if (request === "@expo/vector-icons") {
      return { Ionicons: "Ionicons" };
    }
    if (request.endsWith("/theme/ThemeProvider")) {
      return {
        RADIUS: { sm: 10, md: 16, lg: 20, pill: 999 },
        SPACING: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 },
        useAppTheme: () => ({
          isDark: false,
          radius: { sm: 10, md: 16, lg: 20, pill: 999 },
          spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 },
          colors: {
            primary: "#14B8A6",
            onPrimary: "#FFFFFF",
            primaryContainer: "#CCFBF1",
            onPrimaryContainer: "#115E59",
            surface: "#FFFFFF",
            surfaceVariant: "#F1F5F9",
            onBackground: "#0F172A",
            onSurfaceVariant: "#64748B",
            outlineVariant: "#CBD5E1",
            error: "#DC2626",
            errorContainer: "#FEE2E2",
            onError: "#FFFFFF",
            onErrorContainer: "#991B1B",
          },
          categoryPalette: {
            green: { light: "#DCFCE7", dark: "#14532D", iconLight: "#15803D", iconDark: "#86EFAC" },
            blue: { light: "#DBEAFE", dark: "#1E3A8A", iconLight: "#1D4ED8", iconDark: "#93C5FD" },
            red: { light: "#FEE2E2", dark: "#7F1D1D", iconLight: "#DC2626", iconDark: "#FCA5A5" },
          },
        }),
      };
    }
    if (request === "react-native") {
      const base = origLoad.call(this, request, parent, isMain);
      return {
        ...base,
        View: "View",
        Text: "Text",
        Image: "Image",
        Pressable: "Pressable",
        TouchableOpacity: "TouchableOpacity",
        ActivityIndicator: "ActivityIndicator",
        StyleSheet: {
          create: (s: any) => s,
          flatten: (s: any) => s,
          hairlineWidth: 1,
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  // Seed real in-memory SQLite DB
  const { DatabaseManager, runDatabaseMigrations } = require("../../src/infrastructure/database");
  const { db } = require("../../src/infrastructure/database/repositories");
  const { walletService } = require("../../src/features/wallets/services/walletService");
  const { addTransaction } = require("../../src/features/transactions/store/transactionsSlice");
  const { enqueuePendingProposal } = require("../../src/features/transactions/services/learningRulesService");
  const AsyncStorage = require("@react-native-async-storage/async-storage").default;

  const nativeDb = new DatabaseSync(":memory:");
  const adapter = createRealSqliteAdapter(nativeDb);
  await runDatabaseMigrations(adapter);
  const dbManager = DatabaseManager.getInstance() as any;
  dbManager.db = adapter;
  dbManager.isInitialized = true;
  dbManager.isInitializing = false;

  try {
    // ════════════════════════════════════════════════════════════════════════
    // BLOCKER 1: Real useVoiceVerifyScreen handleEdit + saveEdit + handleConfirmAll
    // ════════════════════════════════════════════════════════════════════════
    const now = new Date();
    nativeDb.exec(`
      INSERT INTO wallets (id, name, type, initial_balance, is_secret, archived, updated_at, sync_updated_at, deleted, sync_status) VALUES
        ('default_cash', 'Cash', 'cash', 1000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced'),
        ('w_cib', 'CIB Bank', 'bank', 5000, 0, 0, ${now.getTime()}, ${now.getTime()}, 0, 'synced');
    `);
    await walletService.refreshCache();

    const catFood = await db.categories.createCategory({
      name: "Food",
      type: "expense",
      color: "#F97316",
      icon: "fast-food-outline",
      entryCount: 0,
      updatedAt: now.getTime(),
    });
    const budgetFood = await db.budgets.createBudget({
      name: "Food Budget",
      amount: 3000,
      currentBalance: 3000,
      categoryId: catFood.id,
      period: "monthly",
      periodType: "monthly",
      resetDay: 1,
    });

    reduxState = {
      auth: {
        user: {
          uid: "test_owner_uid",
          email: "owner@financy.app",
          displayName: "Owner",
          emailVerified: true,
          isGuest: false,
        },
        loading: false,
        error: null,
        isAuthenticated: true,
      },
      categories: { items: { [catFood.id]: catFood }, ids: [catFood.id] },
      budgets: { items: { [budgetFood.id]: budgetFood }, ids: [budgetFood.id] },
      transactions: { items: {}, dataVersion: 0 },
      debts: { items: {}, payments: {} },
      settings: { data: { currency: "EGP", billingPeriodStartDay: 1 } },
    };

    // Real addTransaction thunk execution backed by real SQLite DB
    dispatchImpl = (action: any) => {
      if (typeof action === "function") {
        const promise = action(
          () => {},
          () => reduxState,
          undefined,
        );
        return {
          unwrap: async () => {
            const res = await promise;
            if (res?.error) throw new Error(res.payload || res.error.message);
            return res?.payload ?? res;
          },
        };
      }
      return { unwrap: async () => action };
    };

    const { useVoiceVerifyScreen } = require("../../src/features/voice/hooks/useVoiceVerifyScreen");

    // ── 1A: Editing a pending transfer preserves transfer type + source/dest wallets and debits+credits ──
    const atmProp = await enqueuePendingProposal({
      source: "sms",
      parsed: {
        amount: 500,
        type: "transfer",
        description: "ATM Withdrawal",
        accountId: "w_cib",
        toAccountId: "default_cash",
        currency: "EGP",
        date: now,
        confidence: 0.9,
        rawText: "",
        sender: "CIB",
        reference: "ATM_EDIT_1",
      },
      possibleDuplicate: false,
      now: now.getTime(),
    });

    currentRouteParams = {
      source: "pending",
      parsedTransactions: [
        {
          amount: 500,
          type: "transfer",
          description: "ATM Withdrawal",
          accountId: "w_cib",
          toAccountId: "default_cash",
          proposalId: atmProp.id,
          sender: "CIB",
          reference: "ATM_EDIT_1",
          date: now.toISOString(),
          rawText: "",
        },
      ],
    };

    const verifyHarness1 = createHookHarness(() => useVoiceVerifyScreen());
    activeReactMock = verifyHarness1.reactMock;
    verifyHarness1.mount();
    await new Promise((r) => setTimeout(r, 10));

    // Invoke real handleEdit on transfer item
    verifyHarness1.current().handleEdit(0);
    assert.equal(verifyHarness1.current().editData.type, "transfer", "Blocker 1: handleEdit must preserve transfer type");
    assert.equal(verifyHarness1.current().editData.accountId, "w_cib", "Blocker 1: handleEdit preserves source wallet");
    assert.equal(verifyHarness1.current().editData.toAccountId, "default_cash", "Blocker 1: handleEdit preserves destination wallet");
    assert.equal(verifyHarness1.current().editData.categoryId, "", "Blocker 1: transfer edit has no category");
    assert.equal(verifyHarness1.current().editData.budgetId, undefined, "Blocker 1: transfer edit has no budget");

    // Change amount 500 -> 600 and save via real saveEdit
    verifyHarness1.current().setEditData((prev: any) => ({
      ...prev,
      amount: "600",
      description: "Edited ATM Cash",
    }));
    verifyHarness1.current().saveEdit();

    const editedEntry = verifyHarness1.current().parsedTransactions[0];
    assert.equal(editedEntry.type, "transfer", "Blocker 1: saveEdit must NOT convert transfer to expense");
    assert.equal(editedEntry.amount, 600);
    assert.equal(editedEntry.accountId, "w_cib");
    assert.equal(editedEntry.toAccountId, "default_cash");
    assert.equal(editedEntry.categoryId, undefined);
    assert.equal(editedEntry.budgetId, undefined);

    // Confirm via real handleConfirmAll -> executes real addTransaction -> SQLite
    await verifyHarness1.current().handleConfirmAll();
    verifyHarness1.unmount();

    const walletsAfter1A = await db.wallets.getAllWallets();
    const dash1A = await db.transactions.getDashboardAggregates({
      startIso: new Date(now.getTime() - 86400000).toISOString(),
      endIso: new Date(now.getTime() + 86400000).toISOString(),
      prevStartIso: new Date(now.getTime() - 172800000).toISOString(),
      prevEndIso: new Date(now.getTime() - 86400000).toISOString(),
      todayStartIso: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
      todayEndIso: new Date(now.getTime() + 86400000).toISOString(),
      wallets: walletsAfter1A,
      budgets: [{ id: budgetFood.id, categoryId: budgetFood.categoryId, deleted: false }],
    });
    assert.equal(dash1A.walletBalances["w_cib"], 4400, "Blocker 1: edited transfer debits source wallet by 600");
    assert.equal(dash1A.walletBalances["default_cash"], 1600, "Blocker 1: edited transfer credits destination wallet by 600");
    assert.equal(dash1A.totalExpenses, 0, "Blocker 1: edited transfer never counted in expenses");
    assert.equal(dash1A.budgetedExpenses, 0, "Blocker 1: edited transfer never counted in budgets");

    // ── 1B: Invalid-wallet transfers (src==dst and phantom wallet) skip with per-item error, confirm valid rest, and succeed after wallet edit ──
    navCalls.goBack = 0;
    toastCalls.error.length = 0;
    toastCalls.success.length = 0;

    currentRouteParams = {
      source: "pending",
      parsedTransactions: [
        {
          amount: 200,
          type: "transfer",
          description: "Same Wallet Transfer",
          accountId: "w_cib",
          toAccountId: "w_cib",
          date: now.toISOString(),
          rawText: "",
        },
        {
          amount: 75,
          type: "expense",
          description: "Lunch",
          categoryId: catFood.id,
          budgetId: budgetFood.id,
          accountId: "default_cash",
          date: now.toISOString(),
          rawText: "",
        },
        {
          amount: 300,
          type: "transfer",
          description: "Phantom Wallet Transfer",
          accountId: "w_cib",
          toAccountId: "w_phantom_deleted",
          date: now.toISOString(),
          rawText: "",
        },
      ],
    };

    const verifyHarness1B = createHookHarness(() => useVoiceVerifyScreen());
    activeReactMock = verifyHarness1B.reactMock;
    verifyHarness1B.mount();
    await new Promise((r) => setTimeout(r, 10));

    await verifyHarness1B.current().handleConfirmAll();

    // Valid expense MUST have been confirmed; 2 invalid transfers remain with per-item errors
    assert.equal(navCalls.goBack, 0, "Blocker 1: stays on screen when invalid items were skipped");
    assert.equal(verifyHarness1B.current().parsedTransactions.length, 2, "Blocker 1: confirmed valid item removed, 2 invalid transfers remain");
    assert.ok(verifyHarness1B.current().itemErrors[0], "Blocker 1: src==dst transfer receives per-item error");
    assert.ok(verifyHarness1B.current().itemErrors[1], "Blocker 1: phantom-wallet transfer receives per-item error");

    // Remedy both transfers via real handleEdit -> setEditData -> saveEdit
    verifyHarness1B.current().handleEdit(0);
    verifyHarness1B.current().setEditData((prev: any) => ({ ...prev, toAccountId: "default_cash" }));
    verifyHarness1B.current().saveEdit();
    assert.equal(verifyHarness1B.current().itemErrors[0], undefined, "Blocker 1: error clears after wallet edit");

    verifyHarness1B.current().handleEdit(1);
    verifyHarness1B.current().setEditData((prev: any) => ({ ...prev, toAccountId: "default_cash" }));
    verifyHarness1B.current().saveEdit();
    assert.equal(verifyHarness1B.current().itemErrors[1], undefined, "Blocker 1: phantom wallet error clears after edit");

    await verifyHarness1B.current().handleConfirmAll();
    verifyHarness1B.unmount();

    assert.equal(navCalls.goBack, 1, "Blocker 1: navigates back once all remaining items succeed");
    const dash1B = await db.transactions.getDashboardAggregates({
      startIso: new Date(now.getTime() - 86400000).toISOString(),
      endIso: new Date(now.getTime() + 86400000).toISOString(),
      prevStartIso: new Date(now.getTime() - 172800000).toISOString(),
      prevEndIso: new Date(now.getTime() - 86400000).toISOString(),
      todayStartIso: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
      todayEndIso: new Date(now.getTime() + 86400000).toISOString(),
      wallets: walletsAfter1A,
      budgets: [{ id: budgetFood.id, categoryId: budgetFood.categoryId, deleted: false }],
    });
    // w_cib: 4400 - 200 - 300 = 3900; default_cash: 1600 - 75 + 200 + 300 = 2025; totalExpenses = 75
    assert.equal(dash1B.walletBalances["w_cib"], 3900, "Blocker 1: remedied transfers debit source wallet");
    assert.equal(dash1B.walletBalances["default_cash"], 2025, "Blocker 1: remedied transfers credit destination wallet minus expense");
    assert.equal(dash1B.totalExpenses, 75, "Blocker 1: only the 75 EGP expense counts as expense");

    // ════════════════════════════════════════════════════════════════════════
    // BLOCKERS 2 & 3: Real useAiChatScreen + real AiChatBubble
    // ════════════════════════════════════════════════════════════════════════
    const aiChatService = require("../../src/features/analysis/services/aiChatService");
    const aiVoiceService = require("../../src/features/analysis/services/aiVoiceService");
    const aiConfigService = require("../../src/infrastructure/ai/aiConfigService");

    const origSendAiChatMessage = aiChatService.sendAiChatMessage;
    const origCreateLiveVoiceStreamer = aiVoiceService.createLiveVoiceStreamer;
    const origStopAiSpeech = aiVoiceService.stopAiSpeech;
    const origGetAiConfig = aiConfigService.getAIConfig;

    aiChatService.sendAiChatMessage = (p: any) => sendAiChatMessageMock(p);
    aiVoiceService.createLiveVoiceStreamer = (l: any, f: string, c: any) =>
      createLiveVoiceStreamerMock(l, f, c);
    aiVoiceService.stopAiSpeech = async () => {};
    aiConfigService.getAIConfig = () => getAIConfigMock();

    try {
      const { useAiChatScreen } = require("../../src/features/analysis/hooks/useAiChatScreen");
      const { AiChatBubble } = require("../../src/features/analysis/components/AiChatBubble");

      // ── BLOCKER 2A: Proposal confirm disabled while isSending & guarded in handleConfirmProposedActions ──
      await AsyncStorage.clear();
      const proposalMsg = {
        id: "a1",
        role: "assistant" as const,
        text: "Original full reply with proposal",
        audioUri: "file:///orig_reply.wav",
        audioDurationMs: 2500,
        isVoiceMessage: true,
        createdAt: "2026-12-29T10:00:05.000Z",
        proposalStatus: "pending" as const,
        proposedActions: [
          {
            id: "act_1",
            kind: "create_transaction" as const,
            type: "expense" as const,
            amount: 120,
            description: "Groceries",
            categoryId: catFood.id,
            categoryName: "Food",
            accountId: "default_cash",
            accountName: "Cash",
            date: "2026-12-29",
          },
        ],
      };
      const baseSession = {
        id: "sess_blocker2",
        title: "Blocker 2",
        periodFilter: "This Month" as const,
        language: "en" as const,
        createdAt: "2026-12-29T10:00:00.000Z",
        updatedAt: "2026-12-29T10:00:05.000Z",
        messages: [
          {
            id: "u1",
            role: "user" as const,
            text: "Log 120 groceries",
            createdAt: "2026-12-29T10:00:00.000Z",
          },
          proposalMsg,
        ],
      };
      await aiChatService.saveAiChatSession(baseSession);

      let confirmedDispatchCount = 0;
      dispatchImpl = () => ({
        unwrap: async () => {
          confirmedDispatchCount += 1;
          return { id: `tx_chat_${confirmedDispatchCount}` };
        },
      });

      currentRouteParams = {};
      const chatHarness2 = createHookHarness(() => useAiChatScreen());
      activeReactMock = chatHarness2.reactMock;
      chatHarness2.mount();
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(chatHarness2.current().messages.length, 2, "Blocker 2: loaded persisted session");

      const regenDeferred = makeDeferred<any>();
      sendAiChatMessageMock = async () => regenDeferred.promise;

      // Start regenerate via real handleRetryMessage
      chatHarness2.current().handleRetryMessage(proposalMsg);
      assert.equal(chatHarness2.current().isSending, true, "Blocker 2: isSending set synchronously on regenerate");

      // Real AiChatBubble disables Confirm & Save and Cancel while isSending
      const bubbleTree = AiChatBubble({
        message: proposalMsg,
        isLastMessage: true,
        showFollowUps: false,
        disabled: chatHarness2.current().isSending,
        onConfirmProposal: chatHarness2.current().handleConfirmProposedActions,
        onCancelProposal: chatHarness2.current().handleCancelProposedActions,
        onSelectFollowUp: () => {},
      });
      const touchables = findElements(bubbleTree, (n) => n.type === "TouchableOpacity");
      const confirmBtn = touchables.find((t) => extractText(t).includes("Confirm & Save"));
      const cancelBtn = touchables.find((t) => extractText(t).includes("Cancel"));
      assert.ok(confirmBtn, "Blocker 2: Confirm & Save button rendered");
      assert.equal(confirmBtn.props.disabled, true, "Blocker 2: Confirm & Save MUST be disabled while isSending");
      assert.equal(cancelBtn?.props?.disabled, true, "Blocker 2: Cancel MUST be disabled while isSending");

      // Calling real handleConfirmProposedActions directly mid-regenerate MUST be blocked
      await chatHarness2.current().handleConfirmProposedActions("a1", ["act_1"]);
      assert.equal(confirmedDispatchCount, 0, "Blocker 2: handleConfirmProposedActions blocked while regenerate in flight");

      // Regenerate fails -> original reply restored cleanly with 0 duplicate writes
      regenDeferred.reject(new Error("Network error"));
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(chatHarness2.current().isSending, false);
      assert.equal(chatHarness2.current().messages[1].text, "Original full reply with proposal");
      assert.equal(chatHarness2.current().messages[1].proposalStatus, "pending");
      assert.equal(confirmedDispatchCount, 0);

      // Now confirm once after regenerate settles -> saves exactly once
      await chatHarness2.current().handleConfirmProposedActions("a1", ["act_1"]);
      assert.equal(confirmedDispatchCount, 1, "Blocker 2: confirming after regenerate settles saves exactly once");

      // ── BLOCKER 2B: Voice regenerate onAudioSaved does NOT persist partial text over original ──
      // Reset session to clean original reply with voice replies enabled
      const voiceOrigMsg = {
        ...proposalMsg,
        proposalStatus: "pending" as const,
      };
      await aiChatService.saveAiChatSession({
        ...baseSession,
        messages: [baseSession.messages[0], voiceOrigMsg],
      });
      chatHarness2.unmount();

      const chatHarness2B = createHookHarness(() => useAiChatScreen());
      activeReactMock = chatHarness2B.reactMock;
      chatHarness2B.mount();
      await new Promise((r) => setTimeout(r, 30));

      chatHarness2B.current().toggleVoiceReplies();
      assert.equal(chatHarness2B.current().voiceRepliesEnabled, true);

      let partialAudioFired = false;
      createLiveVoiceStreamerMock = (_lang, _file, cbs) => ({
        pushStreamedText: () => {
          if (!partialAudioFired) {
            partialAudioFired = true;
            cbs.onAudioSaved({ uri: "file:///partial_failed.wav", durationMs: 800 });
          }
        },
        finish: async () => {},
        cancel: () => {},
      });
      sendAiChatMessageMock = async (params) => {
        params.onStreamText?.("Partial streamed text that will fail...");
        throw new Error("Stream disconnected mid-way");
      };

      chatHarness2B.current().handleRetryMessage(voiceOrigMsg);
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(partialAudioFired, true, "Blocker 2B: onAudioSaved fired during partial stream");
      const persistedAfterVoiceFail = (await aiChatService.getAiChatSessions()).find(
        (s: any) => s.id === "sess_blocker2",
      );
      assert.equal(
        persistedAfterVoiceFail?.messages[1]?.text,
        "Original full reply with proposal",
        "Blocker 2B: voice regenerate onAudioSaved MUST NOT persist partial text over original",
      );
      assert.equal(
        persistedAfterVoiceFail?.messages[1]?.audioUri,
        "file:///orig_reply.wav",
        "Blocker 2B: original audioUri preserved in storage on regenerate failure",
      );
      assert.equal(
        chatHarness2B.current().messages[1].text,
        "Original full reply with proposal",
        "Blocker 2B: in-memory message restored to original",
      );
      chatHarness2B.unmount();

      // ── BLOCKER 2C: Listen button disabled in UI & handleTogglePlayVoice guarded during regenerate ──
      await AsyncStorage.clear();
      const textOnlyReply = {
        id: "a_listen",
        role: "assistant" as const,
        text: "Original reply before listen-during-regenerate",
        createdAt: "2026-12-29T10:00:05.000Z",
      };
      const listenSession = {
        id: "sess_listen_guard",
        title: "Listen Guard",
        periodFilter: "This Month" as const,
        language: "en" as const,
        createdAt: "2026-12-29T10:00:00.000Z",
        updatedAt: "2026-12-29T10:00:05.000Z",
        messages: [
          {
            id: "u_listen",
            role: "user" as const,
            text: "Summarize my spending",
            createdAt: "2026-12-29T10:00:00.000Z",
          },
          textOnlyReply,
        ],
      };
      await aiChatService.saveAiChatSession(listenSession);

      const origGetCachedAudio = aiVoiceService.getCachedAiReplyAudio;
      const origPlayVoiceFile = aiVoiceService.playVoiceFile;
      const origSpeakProgressively = aiVoiceService.speakAiReplyProgressively;
      let ttsCalledCount = 0;
      aiVoiceService.getCachedAiReplyAudio = async () => {
        ttsCalledCount += 1;
        return { uri: "file:///cached_tts.wav", durationMs: 1200 };
      };
      aiVoiceService.playVoiceFile = async () => {
        ttsCalledCount += 1;
        return { positionMs: 0, durationMs: 1200 };
      };
      aiVoiceService.speakAiReplyProgressively = async () => {
        ttsCalledCount += 1;
      };

      const listenHarness = createHookHarness(() => useAiChatScreen());
      activeReactMock = listenHarness.reactMock;
      listenHarness.mount();
      await new Promise((r) => setTimeout(r, 30));

      try {
        const listenRegenDeferred = makeDeferred<any>();
        sendAiChatMessageMock = async (params) => {
          params.onStreamText?.("Partial regenerated text that must not persist...");
          return listenRegenDeferred.promise;
        };

        listenHarness.current().handleRetryMessage(textOnlyReply);
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(listenHarness.current().isSending, true, "Listen guard: isSending active during regenerate");

        // Real AiChatBubble disables Listen button while isSending
        const listenBubble = AiChatBubble({
          message: textOnlyReply,
          isLastMessage: true,
          showFollowUps: false,
          disabled: listenHarness.current().isSending,
          onTogglePlayVoice: listenHarness.current().handleTogglePlayVoice,
          onSelectFollowUp: () => {},
        });
        const listenTouchables = findElements(listenBubble, (n) => n.type === "TouchableOpacity");
        const listenBtn = listenTouchables.find(
          (t) => t.props?.accessibilityLabel === "Listen to reply",
        );
        assert.ok(listenBtn, "Listen guard: Listen button rendered");
        assert.equal(listenBtn.props.disabled, true, "Listen guard: Listen button MUST be disabled while isSending");

        // Direct handler call mid-regenerate must early-return and persist nothing
        await listenHarness.current().handleTogglePlayVoice(listenHarness.current().messages[1]);
        assert.equal(ttsCalledCount, 0, "Listen guard: handleTogglePlayVoice must early-return while isSending");

        const persistedMidRegen = (await aiChatService.getAiChatSessions()).find(
          (s: any) => s.id === "sess_listen_guard",
        );
        assert.equal(
          persistedMidRegen?.messages[1]?.text,
          "Original reply before listen-during-regenerate",
          "Listen guard: tapping Listen mid-regenerate must NOT persist partial streamed text",
        );

        // Fail regenerate and verify original reply stays intact in memory and storage
        listenRegenDeferred.reject(new Error("Network error during regenerate"));
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(
          listenHarness.current().messages[1].text,
          "Original reply before listen-during-regenerate",
          "Listen guard: original reply preserved in memory after regenerate failure",
        );
        const persistedAfterFail = (await aiChatService.getAiChatSessions()).find(
          (s: any) => s.id === "sess_listen_guard",
        );
        assert.equal(
          persistedAfterFail?.messages[1]?.text,
          "Original reply before listen-during-regenerate",
          "Listen guard: original reply preserved on disk after regenerate failure",
        );
      } finally {
        listenHarness.unmount();
        aiVoiceService.getCachedAiReplyAudio = origGetCachedAudio;
        aiVoiceService.playVoiceFile = origPlayVoiceFile;
        aiVoiceService.speakAiReplyProgressively = origSpeakProgressively;
      }

      // ── BLOCKER 3A: Edit-replace send failure restores full original conversation & never persists truncation ──
      await AsyncStorage.clear();
      const fourMsgSession = {
        id: "sess_blocker3",
        title: "Blocker 3",
        periodFilter: "This Month" as const,
        language: "en" as const,
        createdAt: "2026-12-29T10:00:00.000Z",
        updatedAt: "2026-12-29T10:02:00.000Z",
        messages: [
          { id: "u1", role: "user" as const, text: "First question", createdAt: "2026-12-29T10:00:00.000Z" },
          { id: "a1", role: "assistant" as const, text: "First answer", createdAt: "2026-12-29T10:00:05.000Z" },
          { id: "u2", role: "user" as const, text: "Second question", createdAt: "2026-12-29T10:01:00.000Z" },
          { id: "a2", role: "assistant" as const, text: "Second answer", createdAt: "2026-12-29T10:01:05.000Z" },
        ],
      };
      await aiChatService.saveAiChatSession(fourMsgSession);

      const chatHarness3 = createHookHarness(() => useAiChatScreen());
      activeReactMock = chatHarness3.reactMock;
      chatHarness3.mount();
      await new Promise((r) => setTimeout(r, 30));

      assert.deepEqual(
        chatHarness3.current().messages.map((m: any) => m.id),
        ["u1", "a1", "u2", "a2"],
      );

      // Enter edit mode on u1 via real menu handlers
      chatHarness3.current().handleOpenMessageMenu(fourMsgSession.messages[0], {
        x: 10,
        y: 10,
        width: 100,
        height: 40,
      });
      chatHarness3.current().handleSelectMessageMenuAction("edit");
      chatHarness3.current().setInputText("Edited first question");

      sendAiChatMessageMock = async () => {
        throw new Error("Offline during edit-replace");
      };
      lastAlert = null;
      await chatHarness3.current().sendMessage();
      assert.ok(lastAlert, "Blocker 3A: edit with following replies prompts Replace vs Send as new");
      const replaceBtn = (lastAlert as any).buttons?.find(
        (b: any) => b.text === "Replace from here",
      );
      assert.ok(replaceBtn, "Blocker 3A: Replace from here button present");

      // Trigger Replace from here and wait for failed send to settle
      replaceBtn.onPress();
      await new Promise((r) => setTimeout(r, 40));

      assert.deepEqual(
        chatHarness3.current().messages.map((m: any) => m.id),
        ["u1", "a1", "u2", "a2"],
        "Blocker 3A: full original conversation restored in memory when edit-replace fails",
      );
      const persistedAfterEditFail = (await aiChatService.getAiChatSessions()).find(
        (s: any) => s.id === "sess_blocker3",
      );
      assert.deepEqual(
        persistedAfterEditFail?.messages.map((m: any) => m.id),
        ["u1", "a1", "u2", "a2"],
        "Blocker 3A: truncation MUST NOT be persisted when edit-replace send fails",
      );
      assert.equal(
        chatHarness3.current().editingMessageId,
        "u1",
        "Blocker 3A: edit target restored on failure so user can retry",
      );

      // ── BLOCKER 3B: Double-submit window closed synchronously BEFORE async validation await ──
      const configDeferred = makeDeferred<any>();
      getAIConfigMock = () => configDeferred.promise;
      let sendCallCount = 0;
      sendAiChatMessageMock = async () => {
        sendCallCount += 1;
        return {
          assistantMessage: {
            id: "ai_replaced",
            role: "assistant",
            text: "Replaced reply",
            createdAt: new Date().toISOString(),
          },
        };
      };

      // Put an image on u1 so edit-replace runs async getAIConfig() vision validation
      const FileSystemMod: any = require("expo-file-system/legacy");
      const origFsRead = FileSystemMod.readAsStringAsync;
      const tinyValidJpegB64 = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
        0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
      ]).toString("base64");
      FileSystemMod.readAsStringAsync = async (uri: string) =>
        uri === "file:///retained_receipt.jpg" ? tinyValidJpegB64 : origFsRead(uri);

      const imgSession = {
        ...fourMsgSession,
        messages: [
          {
            ...fourMsgSession.messages[0],
            imageUri: "file:///retained_receipt.jpg",
          },
          ...fourMsgSession.messages.slice(1),
        ],
      };
      await aiChatService.saveAiChatSession(imgSession);
      chatHarness3.unmount();

      const chatHarness3B = createHookHarness(() => useAiChatScreen());
      activeReactMock = chatHarness3B.reactMock;
      chatHarness3B.mount();
      await new Promise((r) => setTimeout(r, 30));

      chatHarness3B.current().handleOpenMessageMenu(imgSession.messages[0], {
        x: 10,
        y: 10,
        width: 100,
        height: 40,
      });
      chatHarness3B.current().handleSelectMessageMenuAction("edit");
      chatHarness3B.current().setInputText("Edited with image");

      lastAlert = null;
      await chatHarness3B.current().sendMessage();
      const replaceBtn2 = (lastAlert as any).buttons?.find(
        (b: any) => b.text === "Replace from here",
      );
      assert.ok(replaceBtn2);

      // Fire Replace from here TWICE back-to-back while getAIConfig validation is still awaiting!
      replaceBtn2.onPress();
      assert.equal(
        chatHarness3B.current().isSending,
        true,
        "Blocker 3B: isSending MUST be true synchronously BEFORE async validation await",
      );
      replaceBtn2.onPress();

      // Resolve async validation and let send complete
      configDeferred.resolve({ provider: "gemini", model: "gemini-3.8-flash" });
      await new Promise((r) => setTimeout(r, 40));

      FileSystemMod.readAsStringAsync = origFsRead;
      assert.equal(
        sendCallCount,
        1,
        "Blocker 3B: double-submit during validation await must invoke sendAiChatMessage exactly ONCE",
      );
      assert.equal(chatHarness3B.current().isSending, false);
      chatHarness3B.unmount();

      // ════════════════════════════════════════════════════════════════════════
      // BLOCKER 4: Tapping a stale pending notification after in-app confirm
      //            must dismiss/no-op and NEVER open prefilled manual-add
      // ════════════════════════════════════════════════════════════════════════
      const Notifications: any = require("expo-notifications");
      const {
        processIncomingSms,
        storeSmsTransaction,
        retrieveSmsTransaction,
      } = require("../../src/features/sms/services/smsService");
      const {
        resolvePendingProposal,
      } = require("../../src/features/transactions/services/learningRulesService");
      const {
        handlePendingOrSmsNotificationTap,
      } = require("../../src/app/bootstrap/pendingNotificationTap");

      const origScheduleNotif = Notifications.scheduleNotificationAsync;
      const origDismissNotif = Notifications.dismissNotificationAsync;
      const scheduledNotifs: any[] = [];
      const dismissedNotifIds: string[] = [];
      Notifications.scheduleNotificationAsync = async (req: any) => {
        scheduledNotifs.push(req);
        return req?.identifier || `notif_${scheduledNotifs.length}`;
      };
      Notifications.dismissNotificationAsync = async (id: string) => {
        dismissedNotifIds.push(id);
      };

      try {
        // 4A: SMS captured to pending_proposals, then confirmed in-app; tapping stale notification must dismiss/no-op
        const smsCaptured = await processIncomingSms(
          {
            originatingAddress: "CIB",
            body: "Paid 180.00 EGP at STARBUCKS on 29/12/26 Ref REF_STALE_180",
            timestamp: Date.now() + 20000,
          },
          {
            categories: [{ id: catFood.id, name: "Food" }],
            wallets: [
              { id: "default_cash", name: "Cash", type: "cash" } as any,
              { id: "w_cib", name: "CIB Bank", type: "bank" } as any,
            ],
            budgets: { [budgetFood.id]: budgetFood },
          },
        );
        assert.ok(smsCaptured?.proposalId, "Blocker 4: SMS creates pending proposal");
        const pendingNotif = scheduledNotifs[scheduledNotifs.length - 1];
        assert.equal(pendingNotif?.content?.data?.type, "pending-review");
        assert.equal(
          await retrieveSmsTransaction(pendingNotif.identifier),
          null,
          "Blocker 4: pending-review SMS does not leave stale sms_tx_* fallback entry",
        );

        // Even if a legacy/leftover sms_tx_* key exists in AsyncStorage, confirming in-app must block manual-add
        await storeSmsTransaction(pendingNotif.identifier, {
          ...smsCaptured!,
          rawText: "",
        });
        await resolvePendingProposal(smsCaptured!.proposalId!, "approved");

        let openedPendingCount = 0;
        let openedManualAddCount = 0;
        const staleOutcome = await handlePendingOrSmsNotificationTap({
          requestNotifId: pendingNotif.identifier,
          data: {
            ...pendingNotif.content.data,
            smsNotifId: pendingNotif.identifier,
          },
          navigateToPendingVerify: () => {
            openedPendingCount += 1;
          },
          navigateToManualAdd: () => {
            openedManualAddCount += 1;
          },
        });
        assert.equal(staleOutcome, "dismissed_stale", "Blocker 4: stale confirmed pending notification must dismiss/no-op");
        assert.equal(openedManualAddCount, 0, "Blocker 4: must NEVER open prefilled manual-add for already-confirmed transaction");
        assert.equal(openedPendingCount, 0, "Blocker 4: must NOT reopen pending review for already-confirmed notification");
        assert.ok(
          dismissedNotifIds.includes(pendingNotif.identifier),
          "Blocker 4: dismisses stale notification from tray",
        );
        assert.equal(
          await retrieveSmsTransaction(pendingNotif.identifier),
          null,
          "Blocker 4: cleans up any leftover sms_tx_* payload",
        );

        // 4B: Genuine fallbackManualAdd (DB insert failed) still opens prefilled manual AddTransaction
        const fallbackNotifId = "sms_fallback_manual_1";
        await storeSmsTransaction(fallbackNotifId, {
          amount: 95,
          type: "expense",
          description: "PHARMACY",
          date: new Date(),
          confidence: 0.7,
          rawText: "",
        });
        let openedManualTx: any = null;
        const fallbackOutcome = await handlePendingOrSmsNotificationTap({
          requestNotifId: fallbackNotifId,
          data: {
            type: "sms-transaction",
            smsNotifId: fallbackNotifId,
            fallbackManualAdd: true,
          },
          navigateToPendingVerify: () => {},
          navigateToManualAdd: (tx: any) => {
            openedManualTx = tx;
          },
        });
        assert.equal(fallbackOutcome, "opened_manual_add", "Blocker 4: genuine fallbackManualAdd still opens prefilled manual-add");
        assert.equal(openedManualTx?.amount, 95);

        // ════════════════════════════════════════════════════════════════════════
        // RESTORE DISMISSED INSIGHTS: dismiss -> hidden -> restore -> shows again
        // ════════════════════════════════════════════════════════════════════════
        const {
          computeDailyProactiveInsight,
          dismissInsightForToday,
          dismissInsightForever,
          getDismissedInsightCount,
          restoreInsight,
          restoreAllDismissedInsights,
        } = require("../../src/features/analysis/services/proactiveInsightService");

        const midMonth = new Date("2026-12-10T12:00:00.000Z");
        await db.transactions.createTransaction({
          amount: 2700,
          type: "expense",
          categoryId: catFood.id,
          budgetId: budgetFood.id,
          accountId: "default_cash",
          description: "Monthly Bulk Groceries",
          date: midMonth.toISOString(),
          updatedAt: midMonth.getTime(),
        });

        await AsyncStorage.removeItem("@financy_last_proactive_insight_date");
        const initialInsight = await computeDailyProactiveInsight(midMonth);
        assert.ok(initialInsight, "Dismiss/restore: daily insight triggers before dismissal");
        assert.equal(await getDismissedInsightCount(), 0);

        // Dismiss for today only -> suppressed today, shows again tomorrow, never adds to dismissed_insights
        await dismissInsightForToday(midMonth);
        assert.equal(await getDismissedInsightCount(), 0, "Dismiss for today must not permanently hide insight");
        assert.equal(
          await computeDailyProactiveInsight(midMonth),
          null,
          "Dismiss for today suppresses insight for the rest of today",
        );
        const nextDay = new Date("2026-12-11T12:00:00.000Z");
        const tomorrowInsight = await computeDailyProactiveInsight(nextDay);
        assert.equal(
          tomorrowInsight?.type,
          initialInsight.type,
          "Dismiss for today allows insight to show again the next day",
        );

        // Dismiss forever (existing/legacy rows) -> count becomes 1 and insight no longer shows
        await dismissInsightForever(initialInsight.type);
        assert.equal(await getDismissedInsightCount(), 1, "Dismiss/restore: dismissed count increments");
        const hiddenCheck = await computeDailyProactiveInsight(midMonth, { ignoreDailyCap: true });
        assert.notEqual(
          hiddenCheck?.type,
          initialInsight.type,
          "Dismiss/restore: dismissed insight type must not reappear",
        );

        // Undo toast path (single insight restore) -> count 0 and insight shows again without ignoreDailyCap
        await restoreInsight(initialInsight.type);
        assert.equal(await getDismissedInsightCount(), 0, "Dismiss/restore: Undo restore clears dismissed row");
        const afterUndo = await computeDailyProactiveInsight(midMonth);
        assert.equal(
          afterUndo?.type,
          initialInsight.type,
          "Dismiss/restore: insight shows again after Undo restore",
        );

        // Settings "Restore hidden insights" path (restoreAllDismissedInsights)
        await dismissInsightForever(initialInsight.type);
        assert.equal(await getDismissedInsightCount(), 1);
        const restoredCount = await restoreAllDismissedInsights();
        assert.equal(restoredCount, 1, "Dismiss/restore: restoreAll returns cleared row count");
        assert.equal(await getDismissedInsightCount(), 0, "Dismiss/restore: Settings row hides once count is 0");
        const afterRestoreAll = await computeDailyProactiveInsight(midMonth);
        assert.equal(
          afterRestoreAll?.type,
          initialInsight.type,
          "Dismiss/restore: insight shows again after Settings restore all",
        );

        // ════════════════════════════════════════════════════════════════════════
        // SPACED ARABIC AI DAILY MESSAGES (Home 3 slots + Smart Nudges overlay)
        // ════════════════════════════════════════════════════════════════════════
        const {
          getOrGenerateDailyAiMessages,
          getHomeAiInsightForNow,
          dismissAiSlotForToday,
          applyAiMessagesToPlannedNudges,
          clearCachedDailyAiMessages,
        } = require("../../src/features/analysis/services/aiDailyMessagesService");

        await clearCachedDailyAiMessages();
        let aiGenCalls = 0;
        const mockArabicAiJson = JSON.stringify({
          messages: [
            {
              slot: "morning",
              title: "صباح الخير على ميزانيتك 💡",
              body: "ميزانية الأكل وصلت 2700 جنيه من 3000 جنيه، خليك ماشي بهدوء النهاردة.",
              minimalBody: "متابعة 2700 جنيه جاهزة في التطبيق.", // deliberately includes digits to verify sanitizer!
              sourceLabel: "بناءً على بياناتك المحلية اليوم",
            },
            {
              slot: "afternoon",
              title: "نظرة سريعة على اليوم",
              body: "لسه عندك مساحة آمنة للصرف اليومي، لو اشتريت حاجة كاش سجلها في ثانية.",
              minimalBody: "ملخص منتصف اليوم جاهز في Financy وقت ما تحب.",
              sourceLabel: "بناءً على بياناتك المحلية اليوم",
            },
            {
              slot: "evening",
              title: "ملخص آخر اليوم",
              body: "يومك هادي ومصاريفك متسجلة، تقدر تراجع رصيد الكاش قبل النوم.",
              minimalBody: "ملخص يومك جاهز في Financy لو حابب تطمن.",
              sourceLabel: "بناءً على بياناتك المحلية اليوم",
            },
          ],
        });
        const mockGenerator = async () => {
          aiGenCalls += 1;
          return mockArabicAiJson;
        };

        const morningTime = new Date("2026-12-10T09:15:00");
        const afternoonTime = new Date("2026-12-10T15:30:00");
        const eveningTime = new Date("2026-12-10T21:10:00");

        const bundle1 = await getOrGenerateDailyAiMessages(morningTime, { generator: mockGenerator });
        assert.ok(bundle1, "AI daily messages: generates 3 Arabic slots");
        assert.equal(aiGenCalls, 1);
        assert.ok(!/\p{Extended_Pictographic}/u.test(bundle1.messages.morning.title), "AI daily messages: strips emojis");
        assert.ok(
          !/[0-9\u0660-\u0669]/.test(bundle1.messages.morning.minimalBody),
          "AI daily messages: minimalBody must NEVER leak digits/amounts on lock screen",
        );

        // Cache is fresh only within its slot: same-slot reuse makes ZERO
        // extra AI calls, but afternoon/evening regenerate from fresh data
        // instead of citing numbers frozen in the morning.
        const homeMorning = await getHomeAiInsightForNow(morningTime, { generator: mockGenerator });
        assert.equal(aiGenCalls, 1, "AI daily messages: same-slot cache reuse, zero extra AI calls");
        const homeAfternoon = await getHomeAiInsightForNow(afternoonTime, { generator: mockGenerator });
        const homeEvening = await getHomeAiInsightForNow(eveningTime, { generator: mockGenerator });
        assert.equal(aiGenCalls, 3, "AI daily messages: each new slot regenerates with fresh data, no stale cache");
        assert.equal(homeMorning?.slot, "morning");
        assert.equal(homeAfternoon?.slot, "afternoon");
        assert.equal(homeEvening?.slot, "evening");
        assert.notEqual(homeMorning?.messageAr, homeAfternoon?.messageAr);

        // Dismissing morning slot hides morning only; afternoon still appears
        await dismissAiSlotForToday("morning", morningTime);
        assert.equal(await getHomeAiInsightForNow(morningTime, { generator: mockGenerator }), null);
        assert.equal(
          (await getHomeAiInsightForNow(afternoonTime, { generator: mockGenerator }))?.slot,
          "afternoon",
          "AI daily messages: dismissing morning slot keeps afternoon slot visible",
        );

        // Smart Nudges overlay: replaces generic slots, preserves trigger slot, never exceeds cap, respects minimal lock screen
        const samplePlanned = [
          {
            identifier: "n1",
            scheduledAt: morningTime,
            minuteOfDay: 555,
            intent: "cash_capture",
            templateId: "cc_1",
            tone: "playful",
            title: "Generic morning",
            body: "Generic body",
          },
          {
            identifier: "n2",
            scheduledAt: afternoonTime,
            minuteOfDay: 930,
            intent: "payday_or_upcoming",
            trigger: "upcoming",
            templateId: "trig_upcoming",
            tone: "playful",
            title: "Payment due soon",
            body: "Debt due within 48h",
          },
          {
            identifier: "n3",
            scheduledAt: eveningTime,
            minuteOfDay: 1270,
            intent: "evening_recap",
            templateId: "er_1",
            tone: "playful",
            title: "Generic evening",
            body: "Generic evening body",
          },
        ];
        const overlaidMinimal = applyAiMessagesToPlannedNudges(samplePlanned, bundle1, "minimal");
        assert.equal(overlaidMinimal.length, 3, "AI nudges: count never exceeds planned cap");
        assert.equal(overlaidMinimal[0].title, bundle1.messages.morning.title);
        assert.equal(overlaidMinimal[0].body, bundle1.messages.morning.minimalBody, "AI nudges: minimal lock-screen uses digit-free minimalBody");
        assert.equal(overlaidMinimal[1].title, "Payment due soon", "AI nudges: trigger nudge is NEVER overwritten");
        assert.equal(
          overlaidMinimal[2].title,
          "Generic evening",
          "AI nudges: morning bundle must not schedule an evening notification with stale morning numbers",
        );

        const overlaidFull = applyAiMessagesToPlannedNudges(samplePlanned, bundle1, "full");
        assert.equal(overlaidFull[0].body, bundle1.messages.morning.body, "AI nudges: full detail uses full Arabic body");

        // ── Number validation: invented amounts never shown/cached/notified ──
        // Generators below read the real snapshot out of the prompt, exactly
        // like the AI would, so "correct" numbers are correct by construction.
        const parseSnapshot = (userPrompt: string) =>
          JSON.parse(userPrompt.slice(userPrompt.indexOf("{")));
        const aiJson = (morningBody: string) =>
          JSON.stringify({
            messages: [
              { slot: "morning", title: "صباح الخير", body: morningBody, minimalBody: "ملخص الصباح جاهز في Financy.", sourceLabel: "بناءً على بياناتك المحلية اليوم" },
              { slot: "afternoon", title: "نظرة سريعة", body: "متابعة هادية لمصاريفك النهاردة من غير أي أرقام.", minimalBody: "ملخص منتصف اليوم جاهز في Financy.", sourceLabel: "بناءً على بياناتك المحلية اليوم" },
              { slot: "evening", title: "ملخص آخر اليوم", body: "يومك هادي، راجع مصاريفك قبل النوم لو حابب.", minimalBody: "ملخص يومك جاهز في Financy.", sourceLabel: "بناءً على بياناتك المحلية اليوم" },
            ],
          });

        // 1) Invented amount on every attempt -> regenerate once, then the
        //    deterministic fallback with real numbers replaces that slot.
        await clearCachedDailyAiMessages();
        let inventedCalls = 0;
        let inventedSnapshot: any = null;
        const inventedGenerator = async (_system: string, userPrompt: string) => {
          inventedCalls += 1;
          inventedSnapshot = parseSnapshot(userPrompt);
          return aiJson("مصاريفك وصلت 987654 جنيه، رقم كبير يستاهل وقفة.");
        };
        const inventedBundle = await getOrGenerateDailyAiMessages(morningTime, { generator: inventedGenerator });
        assert.equal(inventedCalls, 2, "AI validation: invented number triggers exactly one regeneration");
        assert.ok(inventedBundle, "AI validation: fallback bundle still returned");
        assert.ok(
          !JSON.stringify(inventedBundle).includes("987654"),
          "AI validation: invented amount is never shown",
        );
        assert.ok(
          inventedBundle.messages.morning.body.includes(
            String(
              inventedSnapshot.dailySafeToSpend > 0
                ? inventedSnapshot.dailySafeToSpend
                : inventedSnapshot.cycleExpenses,
            ),
          ),
          "AI validation: fallback morning body cites a real snapshot amount",
        );
        assert.ok(
          inventedBundle.messages.afternoon.body.includes("من غير أي أرقام"),
          "AI validation: valid AI slots are kept, only the invalid slot falls back",
        );
        // Cached copy is the validated bundle: same-slot re-read, no new AI
        // call, still no invented amount; overlay cannot notify it either.
        const inventedCached = await getOrGenerateDailyAiMessages(morningTime, { generator: inventedGenerator });
        assert.equal(inventedCalls, 2, "AI validation: validated fallback is cached for the slot");
        assert.ok(!JSON.stringify(inventedCached).includes("987654"), "AI validation: invented amount is never cached");
        const inventedOverlay = applyAiMessagesToPlannedNudges(samplePlanned, inventedBundle, "full");
        assert.ok(!inventedOverlay[0].body.includes("987654"), "AI validation: invented amount is never notified");

        // 2) Correct snapshot numbers (incl. a derivable percentage) pass
        //    untouched on the first attempt.
        await clearCachedDailyAiMessages();
        let correctCalls = 0;
        let correctBody = "";
        const correctGenerator = async (_system: string, userPrompt: string) => {
          correctCalls += 1;
          const snap = parseSnapshot(userPrompt);
          const pct = Math.round((snap.todayExpenses / snap.cycleExpenses) * 100);
          correctBody = `مصاريف النهاردة ${snap.todayExpenses} جنيه من إجمالي ${snap.cycleExpenses} جنيه في الدورة، يعني حوالي ${pct}٪ منها.`;
          return aiJson(correctBody);
        };
        const correctBundle = await getOrGenerateDailyAiMessages(morningTime, { generator: correctGenerator });
        assert.equal(correctCalls, 1, "AI validation: correct numbers need no regeneration");
        assert.equal(correctBundle?.messages.morning.body, correctBody, "AI validation: correct numbers pass verbatim");

        // 3) Arabic-Indic digits with Arabic thousands separator pass.
        await clearCachedDailyAiMessages();
        let arabicCalls = 0;
        let arabicBody = "";
        const toArabicIndic = (value: number) =>
          String(value)
            .replace(/\B(?=(\d{3})+(?!\d))/g, "٬")
            .replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
        const arabicGenerator = async (_system: string, userPrompt: string) => {
          arabicCalls += 1;
          const snap = parseSnapshot(userPrompt);
          arabicBody = `إجمالي مصاريف الدورة ${toArabicIndic(snap.cycleExpenses)} جنيه، وفاضل ${toArabicIndic(snap.daysLeftInCycle)} يوم فيها.`;
          return aiJson(arabicBody);
        };
        const arabicBundle = await getOrGenerateDailyAiMessages(morningTime, { generator: arabicGenerator });
        assert.equal(arabicCalls, 1, "AI validation: Arabic-Indic digits need no regeneration");
        assert.equal(arabicBundle?.messages.morning.body, arabicBody, "AI validation: Arabic-Indic digits pass verbatim");
      } finally {
        Notifications.scheduleNotificationAsync = origScheduleNotif;
        Notifications.dismissNotificationAsync = origDismissNotif;
      }
    } finally {
      aiChatService.sendAiChatMessage = origSendAiChatMessage;
      aiVoiceService.createLiveVoiceStreamer = origCreateLiveVoiceStreamer;
      aiVoiceService.stopAiSpeech = origStopAiSpeech;
      aiConfigService.getAIConfig = origGetAiConfig;
    }

    console.log("blockerHandlers tests passed");
  } finally {
    loader._load = origLoad;
    nativeDb.close();
  }
}

if (require.main === module) {
  runBlockerHandlerTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
