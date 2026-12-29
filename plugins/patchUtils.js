/**
 * Applies a regex/string patch or throws. Config-plugin patches must fail
 * the prebuild loudly when their anchor disappears (e.g. after an Expo
 * template change) instead of silently producing a native project without
 * the widget/SMS/share wiring.
 */
function replaceOrThrow(contents, pattern, replacement, label) {
  const isRegex = pattern instanceof RegExp;
  const found = isRegex ? pattern.test(contents) : contents.includes(pattern);
  if (!found) {
    throw new Error(
      `[withFinancyNative] Patch anchor not found for ${label}. ` +
        `The Expo template may have changed; update plugins/withFinancyNative.js instead of shipping a silently unpatched native project.`,
    );
  }
  return contents.replace(pattern, replacement);
}

module.exports = { replaceOrThrow };
