const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..", "..");
const budgets = JSON.parse(
  fs.readFileSync(path.join(root, "scripts", "perf", "budgets.json"), "utf8"),
);

const apkPath = process.argv[2] || path.join(root, "android", "app", "build", "outputs", "apk", "release", "app-release.apk");
const aabPath = process.argv[3] || path.join(root, "android", "app", "build", "outputs", "bundle", "release", "app-release.aab");

function mb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2);
}

let failed = false;

function check(label, filePath, baselineBytes) {
  if (!fs.existsSync(filePath)) {
    console.error(`[size-budget] Missing artifact for ${label}: ${filePath}`);
    failed = true;
    return;
  }
  const actual = fs.statSync(filePath).size;
  const maxAllowed = Math.ceil(baselineBytes * (1 + budgets.maxGrowthRatio));
  const deltaPct = (((actual - baselineBytes) / baselineBytes) * 100).toFixed(2);
  const status = actual <= maxAllowed ? "PASS" : "FAIL";
  console.log(
    `[size-budget] ${status} ${label}: ${mb(actual)} MB (${actual} B) vs baseline ${mb(baselineBytes)} MB (${baselineBytes} B) [${deltaPct >= 0 ? "+" : ""}${deltaPct}%, max +${Math.round(budgets.maxGrowthRatio * 100)}%]`,
  );
  if (actual > maxAllowed) {
    failed = true;
  }
}

check("Release APK (arm64-v8a)", apkPath, budgets.apkBytes);
check("Release AAB (arm64-v8a)", aabPath, budgets.aabBytes);

if (failed) {
  process.exit(1);
}
