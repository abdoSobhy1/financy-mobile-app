const {
  withAndroidManifest,
  withAppBuildGradle,
  withGradleProperties,
  withProjectBuildGradle,
  withMainActivity,
  withMainApplication,
  withDangerousMod,
} = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");
const { replaceOrThrow } = require("./patchUtils");

const NATIVE_ROOT = path.join(__dirname, "native", "android");

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) {
    throw new Error(
      `[withFinancyNative] Native source directory missing: ${src}. ` +
        `Refusing to prebuild without the Financy native modules.`,
    );
  }
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function ensurePermission(manifest, permissionName) {
  if (!manifest["uses-permission"]) manifest["uses-permission"] = [];
  const exists = manifest["uses-permission"].some(
    (p) => p.$ && p.$["android:name"] === permissionName,
  );
  if (!exists) {
    manifest["uses-permission"].push({ $: { "android:name": permissionName } });
  }
}

function withFinancyNative(config) {
  // 1. AndroidManifest.xml: permissions, SMS receiver, bank notification listener,
  //    live voice overlay service, home-screen cash widget, widget refresh receiver,
  //    app shortcuts, financy:// deep link, and ACTION_SEND share target.
  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    manifest.$ = manifest.$ || {};
    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";

    // Normal/required permissions (READ_SMS intentionally excluded)
    for (const perm of [
      "android.permission.RECEIVE_SMS",
      "android.permission.WAKE_LOCK",
      "android.permission.POST_NOTIFICATIONS",
      "android.permission.RECEIVE_BOOT_COMPLETED",
      "android.permission.MODIFY_AUDIO_SETTINGS",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_MICROPHONE",
      "android.permission.SYSTEM_ALERT_WINDOW",
    ]) {
      ensurePermission(manifest, perm);
    }

    const app = manifest.application?.[0];
    if (!app) {
      throw new Error("[withFinancyNative] AndroidManifest has no <application> element to patch.");
    }

    // ML Kit OCR + Barcode metadata
    if (!app["meta-data"]) app["meta-data"] = [];
    if (!app["meta-data"].some((m) => m.$?.["android:name"] === "com.google.mlkit.vision.DEPENDENCIES")) {
      app["meta-data"].push({
        $: {
          "android:name": "com.google.mlkit.vision.DEPENDENCIES",
          "android:value": "barcode_ui,ocr",
          "tools:replace": "android:value",
        },
      });
    }

    // MainActivity: financy:// scheme, ACTION_SEND share target (text/plain & image/*), app shortcuts
    const mainActivity = app.activity?.find(
      (a) => a.$?.["android:name"] === ".MainActivity",
    );
    if (!mainActivity) {
      throw new Error("[withFinancyNative] MainActivity not found in AndroidManifest; cannot register share/deep-link intents.");
    }
    if (mainActivity) {
      if (!mainActivity["intent-filter"]) mainActivity["intent-filter"] = [];

      const existingFinancyFilter = mainActivity["intent-filter"].find((f) =>
        f.data?.some((d) => d.$?.["android:scheme"] === "financy"),
      );
      if (existingFinancyFilter) {
        if (Array.isArray(existingFinancyFilter.category)) {
          existingFinancyFilter.category = existingFinancyFilter.category.filter(
            (c) => c.$?.["android:name"] !== "android.intent.category.BROWSABLE",
          );
        }
      } else {
        mainActivity["intent-filter"].push({
          action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
          category: [
            { $: { "android:name": "android.intent.category.DEFAULT" } },
          ],
          data: [{ $: { "android:scheme": "financy" } }],
        });
      }

      const hasShareText = mainActivity["intent-filter"].some(
        (f) =>
          f.action?.some((a) => a.$?.["android:name"] === "android.intent.action.SEND") &&
          f.data?.some((d) => d.$?.["android:mimeType"] === "text/plain"),
      );
      if (!hasShareText) {
        mainActivity["intent-filter"].push({
          action: [{ $: { "android:name": "android.intent.action.SEND" } }],
          category: [{ $: { "android:name": "android.intent.category.DEFAULT" } }],
          data: [{ $: { "android:mimeType": "text/plain" } }],
        });
      }

      const hasShareImage = mainActivity["intent-filter"].some(
        (f) =>
          f.action?.some((a) => a.$?.["android:name"] === "android.intent.action.SEND") &&
          f.data?.some((d) => d.$?.["android:mimeType"] === "image/*"),
      );
      if (!hasShareImage) {
        mainActivity["intent-filter"].push({
          action: [{ $: { "android:name": "android.intent.action.SEND" } }],
          category: [{ $: { "android:name": "android.intent.category.DEFAULT" } }],
          data: [{ $: { "android:mimeType": "image/*" } }],
        });
      }

      if (!mainActivity["meta-data"]) mainActivity["meta-data"] = [];
      if (!mainActivity["meta-data"].some((m) => m.$?.["android:name"] === "android.app.shortcuts")) {
        mainActivity["meta-data"].push({
          $: {
            "android:name": "android.app.shortcuts",
            "android:resource": "@xml/shortcuts",
          },
        });
      }
    }

    // Receivers: SmsReceiver, FinancyCashWidgetProvider, FinancyWidgetRefreshReceiver
    if (!app.receiver) app.receiver = [];

    if (!app.receiver.some((r) => r.$?.["android:name"] === ".SmsReceiver")) {
      app.receiver.push({
        $: {
          "android:name": ".SmsReceiver",
          "android:enabled": "true",
          "android:exported": "true",
          "android:permission": "android.permission.BROADCAST_SMS",
        },
        "intent-filter": [
          {
            $: { "android:priority": "999" },
            action: [{ $: { "android:name": "android.provider.Telephony.SMS_RECEIVED" } }],
          },
        ],
      });
    }

    if (!app.receiver.some((r) => r.$?.["android:name"] === ".FinancyCashWidgetProvider")) {
      app.receiver.push({
        $: {
          "android:name": ".FinancyCashWidgetProvider",
          "android:label": "Financy — Quick Cash",
          "android:exported": "true",
        },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "android.appwidget.action.APPWIDGET_UPDATE" } },
            ],
          },
        ],
        "meta-data": [
          {
            $: {
              "android:name": "android.appwidget.provider",
              "android:resource": "@xml/appwidget_cash_info",
            },
          },
        ],
      });
    }

    if (!app.receiver.some((r) => r.$?.["android:name"] === ".FinancyWidgetActionReceiver")) {
      app.receiver.push({
        $: {
          "android:name": ".FinancyWidgetActionReceiver",
          "android:enabled": "true",
          "android:exported": "false",
        },
      });
    }

    if (!app.receiver.some((r) => r.$?.["android:name"] === ".FinancyNudgeAlarmReceiver")) {
      app.receiver.push({
        $: {
          "android:name": ".FinancyNudgeAlarmReceiver",
          "android:enabled": "true",
          "android:exported": "false",
        },
      });
    }

    if (!app.receiver.some((r) => r.$?.["android:name"] === ".FinancyNudgeActionReceiver")) {
      app.receiver.push({
        $: {
          "android:name": ".FinancyNudgeActionReceiver",
          "android:enabled": "true",
          "android:exported": "false",
        },
      });
    }

    if (!app.receiver.some((r) => r.$?.["android:name"] === ".FinancyWidgetRefreshReceiver")) {
      app.receiver.push({
        $: {
          "android:name": ".FinancyWidgetRefreshReceiver",
          "android:enabled": "true",
          "android:exported": "true",
        },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "android.intent.action.BOOT_COMPLETED" } },
              { $: { "android:name": "android.intent.action.MY_PACKAGE_REPLACED" } },
              { $: { "android:name": "android.intent.action.DATE_CHANGED" } },
              { $: { "android:name": "android.intent.action.TIME_SET" } },
              { $: { "android:name": "android.intent.action.TIMEZONE_CHANGED" } },
            ],
          },
        ],
      });
    }

    // Services: SmsHeadlessTaskService, BankNotificationListenerService, LiveVoiceOverlayService
    if (!app.service) app.service = [];

    if (!app.service.some((s) => s.$?.["android:name"] === ".SmsHeadlessTaskService")) {
      app.service.push({
        $: {
          "android:name": ".SmsHeadlessTaskService",
          "android:enabled": "true",
          "android:exported": "false",
        },
      });
    }

    if (!app.service.some((s) => s.$?.["android:name"] === ".BankNotificationListenerService")) {
      app.service.push({
        $: {
          "android:name": ".BankNotificationListenerService",
          "android:label": "Financy InstaPay & Bank Detector",
          "android:enabled": "true",
          "android:exported": "true",
          "android:permission": "android.permission.BIND_NOTIFICATION_LISTENER_SERVICE",
        },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "android.service.notification.NotificationListenerService" } },
            ],
          },
        ],
      });
    }

    if (!app.service.some((s) => s.$?.["android:name"] === ".LiveVoiceOverlayService")) {
      app.service.push({
        $: {
          "android:name": ".LiveVoiceOverlayService",
          "android:enabled": "true",
          "android:exported": "false",
          "android:foregroundServiceType": "microphone",
        },
      });
    }

    return modConfig;
  });

  // 2. android/build.gradle: JitPack repository for LiquidGlass
  config = withProjectBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes("https://www.jitpack.io")) {
      contents = replaceOrThrow(
        contents,
        /(allprojects\s*\{\s*repositories\s*\{[\s\S]*?mavenCentral\(\))/,
        `$1\n    maven { url 'https://www.jitpack.io' }`,
        "android/build.gradle JitPack repository",
      );
      modConfig.modResults.contents = contents;
    }
    return modConfig;
  });

  // 3. android/app/build.gradle: LiquidGlass dependency + arm64-v8a abiFilters
  config = withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes("com.github.QWEA0:liquidglass")) {
      contents = replaceOrThrow(
        contents,
        /implementation\("com\.facebook\.react:react-android"\)/,
        `implementation("com.facebook.react:react-android")\n    implementation("com.github.QWEA0:liquidglass:v2.0.11")`,
        "android/app/build.gradle LiquidGlass dependency",
      );
    }
    if (!contents.includes("abiFilters")) {
      contents = replaceOrThrow(
        contents,
        /(buildConfigField "String", "REACT_NATIVE_RELEASE_LEVEL"[^\n]*\n)/,
        `$1\n        ndk {\n            abiFilters (*((findProperty('reactNativeArchitectures') ?: 'arm64-v8a').split(',')))\n        }\n`,
        "android/app/build.gradle abiFilters",
      );
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  // 4. MainApplication.kt: register ALL manual native packages
  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    const packagesToRegister = [
      "DeviceIdPackage()",
      "VoicePlayerPackage()",
      "NotificationAccessPackage()",
      "LiveOverlayPackage()",
      "HapticsPackage()",
      "LiquidGlassPackage()",
      "WidgetBridgePackage()",
      "SmartNudgeNativePackage()",
      "ShareIntentPackage()",
    ];
    for (const pkg of packagesToRegister) {
      if (!contents.includes(pkg)) {
        contents = replaceOrThrow(
          contents,
          /PackageList\(this\)\.packages\.apply\s*\{/,
          `PackageList(this).packages.apply {\n          add(${pkg})`,
          `MainApplication.kt package registration (${pkg})`,
        );
      }
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  // 5. MainActivity.kt: capture ACTION_SEND & financy:// intents in onCreate + onNewIntent
  config = withMainActivity(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes("import android.content.Intent")) {
      contents = replaceOrThrow(
        contents,
        "import android.os.Bundle",
        "import android.content.Intent\nimport android.os.Bundle",
        "MainActivity.kt Intent import",
      );
    }
    if (!contents.includes("ShareIntentModule.captureIntent(this, intent)")) {
      contents = replaceOrThrow(
        contents,
        "super.onCreate(null)",
        "super.onCreate(null)\n    if (savedInstanceState == null) {\n      ShareIntentModule.captureIntent(this, intent)\n    }",
        "MainActivity.kt captureIntent in onCreate",
      );
    }
    if (!contents.includes("override fun onNewIntent(")) {
      contents = replaceOrThrow(
        contents,
        /override fun getMainComponentName\(\): String = "main"/,
        `override fun onNewIntent(intent: Intent) {\n    super.onNewIntent(intent)\n    setIntent(intent)\n    ShareIntentModule.captureIntent(this, intent)\n  }\n\n  override fun getMainComponentName(): String = "main"`,
        "MainActivity.kt onNewIntent",
      );
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  // 6. gradle.properties: R8 minify, shrink resources, legacy jni packaging, arm64-v8a default
  config = withGradleProperties(config, (modConfig) => {
    const desired = {
      reactNativeArchitectures: "arm64-v8a",
      "expo.useLegacyPackaging": "true",
      "android.enableMinifyInReleaseBuilds": "true",
      "android.enableShrinkResourcesInReleaseBuilds": "true",
    };
    for (const [key, value] of Object.entries(desired)) {
      const existing = modConfig.modResults.find(
        (item) => item.type === "property" && item.key === key,
      );
      if (existing) {
        existing.value = value;
      } else {
        modConfig.modResults.push({ type: "property", key, value });
      }
    }
    return modConfig;
  });

  // 7. Copy all authoritative native Kotlin files, XML resources, and ProGuard keep rules
  config = withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const mainRoot = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
      );
      copyDirRecursive(path.join(NATIVE_ROOT, "java"), path.join(mainRoot, "java"));
      copyDirRecursive(path.join(NATIVE_ROOT, "res"), path.join(mainRoot, "res"));

      const proguardPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "proguard-rules.pro",
      );
      const keepMarker = "-keep class com.sobhy.financy.** { *; }";
      const customProguard = `\n# Keep custom Financy native classes, Liquid Glass, Expo modules, and ML Kit OCR\n-keep class com.sobhy.financy.** { *; }\n-keep class com.example.liquidglass.** { *; }\n-keep class com.example.blur.** { *; }\n-keep class expo.modules.** { *; }\n-keep class com.google.mlkit.** { *; }\n-keep class com.google.android.gms.** { *; }\n-dontwarn com.google.mlkit.**\n-dontwarn com.google.android.odml.**\n-dontwarn com.gemalto.jp2.JP2Decoder\n`;
      if (!fs.existsSync(proguardPath)) {
        throw new Error(
          `[withFinancyNative] proguard-rules.pro missing at ${proguardPath}; cannot add Financy keep rules.`,
        );
      }
      const current = fs.readFileSync(proguardPath, "utf8");
      if (!current.includes(keepMarker)) {
        fs.writeFileSync(proguardPath, current + customProguard, "utf8");
      }
      return modConfig;
    },
  ]);

  return config;
}

module.exports = withFinancyNative;
