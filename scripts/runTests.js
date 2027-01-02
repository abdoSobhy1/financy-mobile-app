const fs = require("fs");
const path = require("path");
const ts = require("typescript");
const Module = require("module");

const mockImagePicker = {
  launchCameraAsync: () => Promise.resolve({ canceled: true, assets: [] }),
  launchImageLibraryAsync: () => Promise.resolve({ canceled: true, assets: [] }),
  getCameraPermissionsAsync: () => Promise.resolve({ granted: true, status: "granted" }),
  getMediaLibraryPermissionsAsync: () => Promise.resolve({ granted: true, status: "granted" }),
  requestCameraPermissionsAsync: () => Promise.resolve({ granted: true, status: "granted" }),
  requestMediaLibraryPermissionsAsync: () => Promise.resolve({ granted: true, status: "granted" }),
};
const mockDocPicker = {
  getDocumentAsync: () => Promise.resolve({ canceled: true, assets: [] }),
};
const mockNetInfo = {
  fetch: () => Promise.resolve({ isConnected: true }),
};
const storageMap = new Map();
const secureStorageMap = new Map();
const mockAsyncStorage = {
  __esModule: true,
  default: {
    getItem: (key) => Promise.resolve(storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, val) => { storageMap.set(key, String(val)); return Promise.resolve(); },
    removeItem: (key) => { storageMap.delete(key); return Promise.resolve(); },
    multiRemove: (keys) => {
      for (const k of keys || []) storageMap.delete(k);
      return Promise.resolve();
    },
    getAllKeys: () => Promise.resolve(Array.from(storageMap.keys())),
    clear: () => { storageMap.clear(); return Promise.resolve(); },
  },
};
const mockSecureStore = {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: (key) => Promise.resolve(secureStorageMap.get(key) || null),
  setItemAsync: (key, value) => {
    secureStorageMap.set(key, String(value));
    return Promise.resolve();
  },
  deleteItemAsync: (key) => {
    secureStorageMap.delete(key);
    return Promise.resolve();
  },
};
const mockNotifications = {
  DEFAULT_ACTION_IDENTIFIER: "expo.modules.notifications.actions.DEFAULT",
  AndroidImportance: { DEFAULT: 3, HIGH: 4, LOW: 2, MAX: 5, MIN: 1, NONE: 0 },
  AndroidNotificationVisibility: { UNKNOWN: 0, PUBLIC: 1, PRIVATE: 2, SECRET: 3 },
  SchedulableTriggerInputTypes: { DATE: "date", TIME_INTERVAL: "timeInterval", DAILY: "daily" },
  scheduleNotificationAsync: (opts) => Promise.resolve(opts.identifier || "mock_notif_id"),
  cancelScheduledNotificationAsync: () => Promise.resolve(),
  cancelAllScheduledNotificationsAsync: () => Promise.resolve(),
  getAllScheduledNotificationsAsync: () => Promise.resolve([]),
  dismissNotificationAsync: () => Promise.resolve(),
  setNotificationCategoryAsync: () => Promise.resolve(),
  setNotificationChannelAsync: () => Promise.resolve(null),
  registerTaskAsync: () => Promise.resolve(),
  clearLastNotificationResponseAsync: () => Promise.resolve(),
  getLastNotificationResponseAsync: () => Promise.resolve(null),
  setNotificationHandler: () => {},
  getPermissionsAsync: () => Promise.resolve({ status: "granted", granted: true }),
  requestPermissionsAsync: () => Promise.resolve({ status: "granted", granted: true }),
};
const mockTaskManager = {
  defineTask: () => {},
  isTaskRegisteredAsync: () => Promise.resolve(false),
};
const mockFileSystem = {
  readAsStringAsync: () => Promise.resolve(""),
  writeAsStringAsync: () => Promise.resolve(),
  copyAsync: () => Promise.resolve(),
  deleteAsync: () => Promise.resolve(),
  makeDirectoryAsync: () => Promise.resolve(),
  getInfoAsync: () => Promise.resolve({ exists: true, size: 1024 }),
  documentDirectory: "file:///mock/documents/",
  EncodingType: { Base64: "base64", UTF8: "utf8" },
  Paths: { document: "file:///mock/documents/" },
  File: class {
    constructor(dir, name) { this.uri = (dir || "") + (name || ""); }
    create() { return Promise.resolve(); }
    text() { return Promise.resolve("{}"); }
    base64() { return Promise.resolve(""); }
    readableStream() {
      return {
        pipeTo: () => Promise.resolve(),
      };
    }
    writableStream() {
      return {
        getWriter: () => ({
          write: () => Promise.resolve(),
          close: () => Promise.resolve(),
        }),
      };
    }
  },
};
const mockSharing = {
  isAvailableAsync: () => Promise.resolve(false),
  shareAsync: () => Promise.resolve(),
};
const mockTextRec = {
  default: { recognize: () => Promise.resolve([]) },
};
const mockImgManip = {
  manipulateAsync: () => Promise.resolve({ base64: "", width: 1080, height: 1920, uri: "" }),
  SaveFormat: { JPEG: "jpeg", PNG: "png" },
};
const mockDocScan = {
  default: { scanDocument: () => Promise.resolve({ scannedImages: [], status: "success" }) },
  ResponseType: { Base64: "base64", ImageFilePath: "imageFilePath" },
  ScanDocumentResponseStatus: { Success: "success", Cancel: "cancel" },
};

// Intercept Module._load which Node uses internally for all CJS require calls
const origLoad = Module._load;
const mockReactNative = {
  Platform: { OS: "android" },
  Clipboard: { setString: () => {}, getString: () => Promise.resolve("") },
  NativeModules: {
    DeviceIdModule: {
      getAndroidId: () => Promise.resolve("android_test_hw_aid_12345"),
    },
  },
  PermissionsAndroid: {
    PERMISSIONS: { READ_SMS: "android.permission.READ_SMS", RECEIVE_SMS: "android.permission.RECEIVE_SMS" },
    RESULTS: { GRANTED: "granted" },
    check: () => Promise.resolve(true),
    requestMultiple: () => Promise.resolve({
      "android.permission.READ_SMS": "granted",
      "android.permission.RECEIVE_SMS": "granted",
    }),
  },
  DeviceEventEmitter: {
    addListener: () => ({ remove: () => {} }),
    emit: () => {},
  },
  Dimensions: { get: () => ({ width: 1080, height: 2400 }) },
  Image: { getSize: (u, cb) => cb(1000, 1000) },
};

Module._load = function (request, parent, isMain) {
  if (typeof request === "string") {
    if (request === "react-native" || request.startsWith("react-native/")) {
      return mockReactNative;
    }
    if (request.includes("@react-native-community/netinfo")) return mockNetInfo;
    if (request.includes("@react-native-async-storage/async-storage")) return mockAsyncStorage;
    if (request === "expo-secure-store") return mockSecureStore;
    if (request === "expo-notifications" || request.includes("expo-notifications")) return mockNotifications;
    if (request.includes("expo-file-system")) return mockFileSystem;
    if (request.includes("expo-sharing")) return mockSharing;
    if (request.includes("@dariyd/react-native-text-recognition")) return mockTextRec;
    if (request.includes("expo-image-manipulator")) return mockImgManip;
    if (request.includes("react-native-document-scanner-plugin")) return mockDocScan;
    if (request.includes("expo-image-picker")) return mockImagePicker;
    if (request.includes("expo-document-picker")) return mockDocPicker;
    if (request.includes("expo-sqlite")) {
      return {
        openDatabaseSync: () => ({ execSync: () => {}, getAllSync: () => [], getFirstSync: () => null, runSync: () => ({}) }),
        openDatabaseAsync: () => Promise.resolve({
          execAsync: () => Promise.resolve(),
          getAllAsync: () => Promise.resolve([{ name: "transactions" }, { name: "categories" }]),
          getFirstAsync: () => Promise.resolve({ count: 5 }),
          runAsync: () => Promise.resolve({ lastInsertRowId: 1, changes: 1 }),
          databasePath: "file:///mock/databases/financy.db",
          closeAsync: () => Promise.resolve(),
          prepareAsync: () => Promise.resolve({
            executeAsync: () => Promise.resolve(),
            finalizeAsync: () => Promise.resolve(),
          }),
        }),
        backupDatabaseAsync: () => Promise.resolve(),
        deleteDatabaseAsync: () => Promise.resolve(),
        defaultDatabaseDirectory: "file:///mock/databases/",
      };
    }
    if (request.includes("expo-modules-core")) return { requireNativeModule: () => ({}), NativeModulesProxy: {}, EventEmitter: class {} };
    if (request.includes("expo-task-manager")) return mockTaskManager;
    if (request === "expo-blur") {
      return {
        BlurView: () => null,
        BlurTargetView: ({ children }) => children || null,
      };
    }
    if (request === "@shopify/react-native-skia") {
      return {
        Canvas: () => null,
        Circle: () => null,
        Fill: () => null,
        FractalNoise: () => null,
        Group: ({ children }) => children || null,
        Rect: () => null,
        RoundedRect: () => null,
        RadialGradient: () => null,
        Shader: () => null,
        vec: (x, y) => ({ x, y }),
        Skia: { RuntimeEffect: { Make: () => null } },
      };
    }
    if (request.includes("expo-crypto")) {
      return {
        randomUUID: () => "mock-uuid",
        CryptoDigestAlgorithm: { SHA256: "SHA-256" },
        digestStringAsync: () => Promise.resolve("mock-crypto-digest"),
      };
    }
  }
  return origLoad.apply(this, arguments);
};

// Register .ts require hook using typescript
require.extensions[".ts"] = function (module, filename) {
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      skipLibCheck: true,
    },
    fileName: filename,
  });
  return module._compile(compiled.outputText, filename);
};

// Run the unit tests
if (process.argv.includes("--login-sync-test")) {
  require("../tests/unit/loginCloudSync.test.ts");
} else if (process.argv.includes("--restore-batches-test")) {
  require("../tests/unit/cloudRestoreBatches.test.ts");
} else if (process.argv.includes("--toast-lifecycle-test")) {
  require("../tests/unit/toastLifecycle.test.ts");
} else if (process.argv.includes("--sqlite-perf-test")) {
  require("../tests/unit/sqlitePerformanceAndPagination.test.ts");
} else if (process.argv.includes("--widget-test")) {
  require("../tests/unit/widgetQuickCapture.test.ts").runWidgetQuickCaptureTests();
} else if (process.argv.includes("--ai-privacy-test")) {
  require("../tests/unit/aiPrivacyAndSecurity.test.ts").runAiPrivacyAndSecurityTests();
} else if (process.argv.includes("--parity-test")) {
  require("../tests/unit/crossSurfaceParity.test.ts").runCrossSurfaceParityTests();
} else if (process.argv.includes("--group0-test")) {
  require("../tests/unit/group0Regressions.test.ts").runGroup0RegressionTests();
} else if (process.argv.includes("--groupA-test")) {
  require("../tests/unit/groupASecurity.test.ts").runGroupASecurityTests();
} else if (process.argv.includes("--groupB-test")) {
  require("../tests/unit/groupBMoney.test.ts").runGroupBMoneyTests();
} else if (process.argv.includes("--groupC-test")) {
  require("../tests/unit/groupCAi.test.ts").runGroupCAiTests();
} else if (process.argv.includes("--three-items-test")) {
  require("../tests/unit/threeItems.test.ts").runThreeItemsTests();
} else if (process.argv.includes("--chat-media-menu-test")) {
  require("../tests/unit/aiChatImagesAndMenu.test.ts").runAiChatImagesAndMenuTests();
} else if (process.argv.includes("--pending-quick-reply-test")) {
  require("../tests/unit/pendingInboxAndQuickReply.test.ts").runPendingInboxAndQuickReplyTests();
} else if (process.argv.includes("--blocker-handlers-test")) {
  require("../tests/unit/blockerHandlers.test.ts").runBlockerHandlerTests();
} else if (process.argv.includes("--direct-reply-hidden-test")) {
  require("../tests/unit/directReplyAndHiddenFixes.test.ts").runDirectReplyAndHiddenFixesTests();
} else if (process.argv.includes("--learned-rules-grouping-test")) {
  require("../tests/unit/learnedRulesGrouping.test.ts").runLearnedRulesGroupingTests();
} else if (process.argv.includes("--learned-rule-proposals-test")) {
  require("../tests/unit/learnedRuleProposals.test.ts").runLearnedRuleProposalsTests();
} else if (process.argv.includes("--no-auto-save-test")) {
  require("../tests/unit/noAutoSave.test.ts").runNoAutoSaveTests();
} else if (process.argv.includes("--ai-budget-proposals-test")) {
  require("../tests/unit/aiBudgetProposals.test.ts").runAiBudgetProposalsTests();
} else if (process.argv.includes("--native-nudge-claims-test")) {
  require("../tests/unit/nativeNudgeAndClaimValidation.test.ts").runNativeNudgeAndClaimValidationTests();
} else if (process.argv.includes("--twelve-items-test")) {
  require("../tests/unit/twelveItemsBehavior.test.ts").runTwelveItemsBehaviorTests();
} else if (process.argv.includes("--seven-fixes-test")) {
  require("../tests/unit/sevenFixesBehavior.test.ts").runSevenFixesBehaviorTests();
} else if (process.argv.includes("--six-fixes-test")) {
  require("../tests/unit/sixFixesBehavior.test.ts").runSixFixesBehaviorTests();
} else if (process.argv.includes("--ai-gate-sync-test")) {
  require("../tests/unit/aiGateAndSyncSelfHeal.test.ts").runAiGateAndSyncSelfHealTests();
} else if (process.argv.includes("--security-ai-glass-test")) {
  require("../tests/unit/securityAiSyncLightGlass.test.ts").runSecurityAiSyncLightGlassTests();
} else if (process.argv.includes("--sync-holes-test")) {
  require("../tests/unit/syncHolesAndNotification.test.ts").runSyncHolesAndNotificationTests();
} else if (process.argv.includes("--lag-fix-test")) {
  require("../tests/unit/lagFix.test.ts").runLagFixTests();
} else {
for (const flag of ["--login-sync-test", "--restore-batches-test", "--toast-lifecycle-test", "--sqlite-perf-test", "--widget-test", "--ai-privacy-test", "--parity-test", "--group0-test", "--groupA-test", "--groupB-test", "--groupC-test", "--three-items-test", "--chat-media-menu-test", "--pending-quick-reply-test", "--blocker-handlers-test", "--direct-reply-hidden-test", "--learned-rules-grouping-test", "--learned-rule-proposals-test", "--no-auto-save-test", "--ai-budget-proposals-test", "--native-nudge-claims-test", "--twelve-items-test", "--seven-fixes-test", "--six-fixes-test", "--ai-gate-sync-test", "--security-ai-glass-test", "--sync-holes-test", "--lag-fix-test"]) {
  const regression = require("node:child_process").spawnSync(
    process.execPath, [__filename, flag], { stdio: "inherit" },
  );
  if (regression.status !== 0) process.exit(regression.status || 1);
}
require("../tests/unit/geminiQuotaService.test.ts");
require("../tests/unit/aiConfigService.test.ts");
require("../tests/unit/aiAnalysis.test.ts");
require("../tests/unit/aiChat.test.ts");
require("../tests/unit/calculateWalletBalances.test.ts");
require("../tests/unit/transactionCalculationsAndFilters.test.ts");
require("../tests/unit/ocrService.test.ts");
require("../tests/unit/smsParser.test.ts");
require("../tests/unit/smsService.test.ts");
require("../tests/unit/voiceAndCategoryDetection.test.ts");
require("../tests/unit/toastQueue.test.ts");
require("../tests/unit/toastHosts.test.ts");
require("../tests/unit/importExportDataAlignment.test.ts");
require("../tests/unit/budgetAlertsDailyGate.test.ts");
require("../tests/unit/accentGlowTokens.test.ts");
require("../tests/unit/transactionRowMemo.test.ts");
require("../tests/unit/arabicCaptureEval.test.ts");
require("../tests/unit/smartNudges.test.ts");
require("../tests/unit/honestyAndPerf.test.ts");
}
