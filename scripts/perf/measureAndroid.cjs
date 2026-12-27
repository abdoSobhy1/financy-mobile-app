#!/usr/bin/env node
/**
 * Reproducible Android cold-start and transaction-list scroll benchmark for Financy.
 *
 * Usage:
 *   node scripts/perf/measureAndroid.cjs --device=emulator-5556 --db=scripts/perf/financy-10k.db [--apk=path/to/app.apk] [--runs=5]
 *
 * Interactive Dashboard Detection Method:
 * - Cold start begins immediately before `adb shell am start -W -n com.sobhy.financy/.MainActivity`.
 * - `TotalTime` is parsed directly from ActivityManager's `am start -W` output.
 * - Time to first interactive dashboard is detected by polling `adb shell dumpsys activity top`
 *   until `MainActivity` has mounted >= 80 `com.facebook.react.views.` nodes (meaning splash has
 *   hidden and the full Dashboard screen—balance cards, wallets, quick-add, recent transactions,
 *   and tab bar—is mounted and interactive).
 * - Transaction list scroll jank is captured by tapping "View all" on Dashboard, resetting
 *   `dumpsys gfxinfo com.sobhy.financy`, executing 12 scripted vertical flings, and parsing
 *   Total frames, Janky frames, Jank %, and 50th/90th/95th/99th percentile frame times.
 */

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [k, ...rest] = arg.replace(/^--/, "").split("=");
    return [k, rest.join("=") || "true"];
  })
);

const DEVICE = args.device || "emulator-5556";
const PACKAGE = args.package || "com.sobhy.financy";
const ACTIVITY = args.activity || `${PACKAGE}/.MainActivity`;
const APK_PATH = args.apk || "";
const DB_PATH = path.resolve(args.db || path.join(__dirname, "financy-10k.db"));
const RUNS = Number(args.runs || 5);
const INTERACTIVE_VIEW_THRESHOLD = 80;

function adb(adbArgs, opts = {}) {
  return execFileSync("adb", ["-s", DEVICE, ...adbArgs], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: opts.timeout || 60000,
  });
}

function adbSafe(adbArgs, opts = {}) {
  try {
    return adb(adbArgs, opts);
  } catch (e) {
    return (e.stdout || "") + (e.stderr || "");
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function countReactViewsInMainActivity() {
  const dump = adbSafe(["shell", "dumpsys activity top"], { timeout: 10000 });
  const idx = dump.indexOf("[MainActivity]");
  if (idx === -1) return 0;
  const slice = dump.slice(idx);
  const matches = slice.match(/com\.facebook\.react\.views\./g);
  return matches ? matches.length : 0;
}

function dumpUi() {
  adbSafe(["shell", "uiautomator dump /sdcard/financy_ui.xml"], { timeout: 25000 });
  return adbSafe(["shell", "cat /sdcard/financy_ui.xml"], { timeout: 10000 });
}

function tapRegex(xml, regex) {
  const m = xml.match(regex);
  if (!m) return null;
  const cx = Math.round((Number(m[1]) + Number(m[3])) / 2);
  const cy = Math.round((Number(m[2]) + Number(m[4])) / 2);
  adbSafe(["shell", "input", "tap", String(cx), String(cy)]);
  return { cx, cy };
}

const model = adb(["shell", "getprop", "ro.product.model"]).trim();
const release = adb(["shell", "getprop", "ro.build.version.release"]).trim();
const sdk = adb(["shell", "getprop", "ro.build.version.sdk"]).trim();
const abi = adb(["shell", "getprop", "ro.product.cpu.abi"]).trim();

console.log(`Device: ${DEVICE} — ${model} (Android ${release} / API ${sdk}, ${abi})`);

adbSafe(["root"]);
sleep(800);

if (APK_PATH && fs.existsSync(APK_PATH)) {
  console.log(`Installing ${APK_PATH}...`);
  console.log(adb(["install", "-r", "-g", APK_PATH], { timeout: 120000 }).trim());
}

for (const perm of [
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.RECEIVE_SMS",
  "android.permission.READ_SMS",
]) {
  adbSafe(["shell", "pm", "grant", PACKAGE, perm]);
}

// Push 10k seed DB (assumes app has been launched once & guest session exists in RKStorage)
adbSafe(["shell", "am", "force-stop", PACKAGE]);
sleep(800);
const uid = adb(["shell", "stat", "-c", "%u", `/data/data/${PACKAGE}`]).trim();
const gid = adb(["shell", "stat", "-c", "%g", `/data/data/${PACKAGE}`]).trim();
adb(["shell", "mkdir", "-p", `/data/data/${PACKAGE}/files/SQLite`]);
adbSafe([
  "shell",
  "rm",
  "-f",
  `/data/data/${PACKAGE}/files/SQLite/financy.db`,
  `/data/data/${PACKAGE}/files/SQLite/financy.db-wal`,
  `/data/data/${PACKAGE}/files/SQLite/financy.db-shm`,
]);
console.log(adb(["push", DB_PATH, `/data/data/${PACKAGE}/files/SQLite/financy.db`]).trim());
adb(["shell", "chown", "-R", `${uid}:${gid}`, `/data/data/${PACKAGE}/files/SQLite`]);
adb(["shell", "chmod", "660", `/data/data/${PACKAGE}/files/SQLite/financy.db`]);

// Measure N cold starts
const totalTimes = [];
const interactiveTimes = [];

for (let run = 1; run <= RUNS; run++) {
  adbSafe(["shell", "am", "force-stop", PACKAGE]);
  sleep(1500);

  const t0 = Date.now();
  const startOut = adbSafe(["shell", "am", "start", "-W", "-n", ACTIVITY], { timeout: 30000 });
  const totalMatch = startOut.match(/TotalTime:\s*(\d+)/);
  const totalTimeMs = totalMatch ? Number(totalMatch[1]) : 0;

  let interactiveMs = -1;
  let peakViews = 0;
  while (Date.now() - t0 < 25000) {
    const viewCount = countReactViewsInMainActivity();
    if (viewCount > peakViews) peakViews = viewCount;
    if (viewCount >= INTERACTIVE_VIEW_THRESHOLD) {
      interactiveMs = Date.now() - t0;
      break;
    }
    sleep(100);
  }

  console.log(
    `Run ${run}/${RUNS}: am start -W TotalTime=${totalTimeMs}ms, interactive=${interactiveMs}ms (views=${peakViews})`
  );
  totalTimes.push(totalTimeMs);
  if (interactiveMs > 0) interactiveTimes.push(interactiveMs);
}

// Verify Dashboard & navigate to TransactionListScreen for scroll benchmark
sleep(1500);
let xml = dumpUi();
let screenW = 2560;
let screenH = 1600;
const rootBounds = xml.match(/bounds="\[0,0\]\[(\d+),(\d+)\]"/);
if (rootBounds) {
  screenW = Number(rootBounds[1]);
  screenH = Number(rootBounds[2]);
}
const xMid = Math.round(screenW / 2);
const yStart = Math.round(screenH * 0.78);
const yEnd = Math.round(screenH * 0.22);

let openedList = tapRegex(
  xml,
  /(?:View all transactions|View all)[^/]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/
);
if (!openedList) {
  // Scroll down on Dashboard to bring "View all" into view
  adbSafe(["shell", "input", "swipe", String(xMid), String(yStart), String(xMid), String(yEnd), "220"]);
  sleep(1200);
  xml = dumpUi();
  openedList = tapRegex(
    xml,
    /(?:View all transactions|View all)[^/]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/
  );
}
if (openedList) {
  console.log(`Opened TransactionList at (${openedList.cx}, ${openedList.cy})`);
  sleep(3000);
} else {
  console.log("Warning: View all button not found; scrolling current view");
}

adbSafe(["shell", "dumpsys", "gfxinfo", PACKAGE, "reset"]);
for (let s = 0; s < 12; s++) {
  adbSafe(["shell", "input", "swipe", String(xMid), String(yStart), String(xMid), String(yEnd), "180"]);
  sleep(260);
}
sleep(1000);

const gfx = adbSafe(["shell", "dumpsys", "gfxinfo", PACKAGE]);
const totalFrames = Number((gfx.match(/Total frames rendered:\s*(\d+)/) || [])[1] || 0);
const jankMatch = gfx.match(/Janky frames:\s*(\d+)\s*\(([^)]+)\)/);
const jankyFrames = jankMatch ? Number(jankMatch[1]) : 0;
const jankPercent = jankMatch ? jankMatch[2] : "0%";
const p50 = (gfx.match(/50th percentile:\s*(\S+)/) || [])[1] || "n/a";
const p90 = (gfx.match(/90th percentile:\s*(\S+)/) || [])[1] || "n/a";
const p95 = (gfx.match(/95th percentile:\s*(\S+)/) || [])[1] || "n/a";
const p99 = (gfx.match(/99th percentile:\s*(\S+)/) || [])[1] || "n/a";

const result = {
  device: `${model} (Android ${release} / API ${sdk}, ${abi})`,
  runs: RUNS,
  coldStartTotalTimeRunsMs: totalTimes,
  coldStartTotalTimeMedianMs: Number(median(totalTimes).toFixed(1)),
  interactiveDashboardRunsMs: interactiveTimes,
  interactiveDashboardMedianMs: Number(median(interactiveTimes).toFixed(1)),
  scroll: {
    openedTransactionList: Boolean(openedList),
    totalFrames,
    jankyFrames,
    jankPercent,
    p50,
    p90,
    p95,
    p99,
  },
};

console.log("\n=== BENCHMARK RESULT ===");
console.log(JSON.stringify(result, null, 2));
