const fs = require("fs");
const path = require("path");

/**
 * Verifies package-lock.json is in sync with package.json (root manifest of the lockfile
 * must declare exactly the same dependency ranges, and every direct dependency must be
 * resolved in the lock). This is a fast, offline precondition for `npm ci`.
 */
function checkLockfileSync(root = path.resolve(__dirname, "..")) {
  const errors = [];
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const rootEntry = (lock.packages && lock.packages[""]) || {};

  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const want = pkg[field] || {};
    const have = rootEntry[field] || {};
    for (const name of Object.keys(want)) {
      if (have[name] !== want[name]) {
        errors.push(`${field}.${name}: package.json="${want[name]}" lock="${have[name] ?? "<missing>"}"`);
      }
      if (!lock.packages[`node_modules/${name}`]) {
        errors.push(`${field}.${name}: not resolved in package-lock.json`);
      }
    }
    for (const name of Object.keys(have)) {
      if (!(name in want)) {
        errors.push(`${field}.${name}: present in lock but removed from package.json`);
      }
    }
  }
  return errors;
}

module.exports = { checkLockfileSync };

if (require.main === module) {
  const errors = checkLockfileSync();
  if (errors.length) {
    console.error("package-lock.json is out of sync with package.json:\n" + errors.join("\n"));
    process.exit(1);
  }
  console.log("Lockfile sync check passed.");
}
