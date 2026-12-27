#!/usr/bin/env node
/**
 * Exports Android production JS bundle + source map via Expo CLI and reports:
 *   - Total JS bundle size (bytes / MB)
 *   - Top 10 package / source contributors by byte size from the source map
 *
 * Usage:
 *   node scripts/perf/analyzeBundle.cjs [outDir]
 */

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.resolve(__dirname, "../..");
const outDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, "bundle-out");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const bundlePath = path.join(outDir, "index.android.bundle");
const mapPath = path.join(outDir, "index.android.bundle.map");

const cmd = [
  "npx expo export:embed",
  "--entry-file index.ts",
  "--platform android",
  "--dev false",
  "--minify true",
  `--bundle-output "${bundlePath}"`,
  `--sourcemap-output "${mapPath}"`,
  `--assets-dest "${path.join(outDir, "assets")}"`,
].join(" ");

console.log("Running:", cmd);
execSync(cmd, { cwd: root, stdio: "inherit" });

const bundleBytes = fs.statSync(bundlePath).size;
const map = JSON.parse(fs.readFileSync(mapPath, "utf8"));

const byPkg = new Map();
const sources = map.sources || [];
const contents = map.sourcesContent || [];

for (let i = 0; i < sources.length; i++) {
  const src = String(sources[i] || "").replace(/\\/g, "/");
  const contentLen = contents[i] ? Buffer.byteLength(contents[i], "utf8") : 0;
  let bucket = "app/other";
  const nmIdx = src.lastIndexOf("node_modules/");
  if (nmIdx !== -1) {
    const rest = src.slice(nmIdx + "node_modules/".length);
    const parts = rest.split("/");
    bucket = parts[0].startsWith("@") && parts.length > 1 ? `${parts[0]}/${parts[1]}` : parts[0];
  } else if (src.includes("/src/")) {
    const after = src.slice(src.indexOf("/src/") + 5);
    bucket = `src/${after.split("/").slice(0, 2).join("/")}`;
  } else {
    bucket = path.basename(src);
  }
  byPkg.set(bucket, (byPkg.get(bucket) || 0) + contentLen);
}

const top10 = [...byPkg.entries()]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 10)
  .map(([name, sourceBytes]) => ({
    name,
    sourceKB: Number((sourceBytes / 1024).toFixed(1)),
  }));

const summary = {
  bundleBytes,
  bundleMB: Number((bundleBytes / (1024 * 1024)).toFixed(2)),
  sourceCount: sources.length,
  top10BySourceSize: top10,
};

console.log(JSON.stringify(summary, null, 2));
