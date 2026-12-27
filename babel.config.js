/**
 * Zero-dependency Babel plugin to strip console.log/debug/info/warn in production
 * release builds while preserving console.error for crash diagnostics.
 */
function stripConsoleInRelease() {
  const METHODS = new Set(["log", "debug", "info", "warn", "trace"]);
  return {
    name: "financy-strip-console-in-release",
    visitor: {
      CallExpression(path) {
        const callee = path.node.callee;
        if (
          callee &&
          callee.type === "MemberExpression" &&
          !callee.computed &&
          callee.object &&
          callee.object.type === "Identifier" &&
          callee.object.name === "console" &&
          callee.property &&
          callee.property.type === "Identifier" &&
          METHODS.has(callee.property.name)
        ) {
          if (path.parentPath && path.parentPath.isExpressionStatement()) {
            path.parentPath.remove();
          } else {
            path.replaceWith({
              type: "UnaryExpression",
              operator: "void",
              argument: { type: "NumericLiteral", value: 0 },
              prefix: true,
            });
          }
        }
      },
    },
  };
}

module.exports = function (api) {
  api.cache.using(() => process.env.NODE_ENV || "development");
  const isProd = process.env.NODE_ENV === "production";
  return {
    presets: ["babel-preset-expo"],
    plugins: isProd ? [stripConsoleInRelease] : [],
  };
};
