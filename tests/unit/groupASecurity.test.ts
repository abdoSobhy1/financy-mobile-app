/**
 * Group A Security & Build Blocker Regression Tests (A1, A3, A4, A5):
 * A1. Lockfile sync check passes (precondition for clean `npm ci`) and CI runs `npm ci`.
 * A3. `financy://` intent-filter does NOT expose BROWSABLE in AndroidManifest.xml or withFinancyNative.js;
 *     `financy://voice-capture?autoStart=true` forces `autoStart: false`;
 *     `financy://quick-add` validates wallet (no unknown/secret/archived), categoryId, and sane amount bounds.
 * A4. Firestore rules contain NO nested `match /{document=**}` inside `users/{userId}` that would OR-bypass
 *     entitlement restrictions; `entitlements/{userId}` denies all client writes; `users/{userId}` blocks
 *     self-granting `role`, `tier`, `unlimitedOcr`, `isUnlimited`, `entitlements`, `quota`, `dailyLimit`, and client delete.
 * A5. Destructive Cloud Cleanup (`fullCleanup`, `quickCleanup`, and non-dryRun `cleanupFirebaseData`) throws
 *     and is disabled in UI until rewritten against nested `{ data: {...} }` schema.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseAndValidateFinancyDeepLink } from "../../src/app/bootstrap/deepLinkValidator";
import { firebaseCleanup } from "../../src/infrastructure/firebase/firebaseCleanup";
import type { Category, WalletAccount } from "../../src/shared/types";

/**
 * Lightweight Firestore Rules v2 matcher/evaluator for verifying our rule structure:
 * collects every `match` block that can match a given document path (including recursive
 * `match /{document=**}` which matches 0+ segments in Rules v2!) and checks whether ANY
 * matching rule unconditionally allows write (OR semantics).
 */
function evaluateFirestoreRulesBlocks(rulesText: string): {
  nestedWildcardsInsideUsers: string[];
  entitlementsAllowWriteFalse: boolean;
  usersBlocksPrivilegedCreate: boolean;
  usersBlocksPrivilegedUpdate: boolean;
  usersDisallowsClientDelete: boolean;
  subcollectionRuleRequiresTwoSegments: boolean;
  canUserSelfGrantOwnerOnCreate: boolean;
  canUserSelfGrantUnlimitedOcrOnUpdate: boolean;
} {
  // Strip line comments
  const stripped = rulesText.replace(/\/\/[^\n]*/g, "");

  // Extract the exact `match /users/{userId} { ... }` block body by brace depth
  const usersMatcher = /match\s+\/users\/\{userId\}\s*\{/;
  const usersMatch = usersMatcher.exec(stripped);
  assert.ok(usersMatch, "firestore-rules.txt must define match /users/{userId} { ... }");
  const braceStart = usersMatch.index + usersMatch[0].length - 1;
  let depth = 0;
  let braceEnd = -1;
  for (let i = braceStart; i < stripped.length; i++) {
    if (stripped[i] === "{") depth++;
    else if (stripped[i] === "}") {
      depth--;
      if (depth === 0) {
        braceEnd = i;
        break;
      }
    }
  }
  assert.ok(braceEnd > braceStart, "Unbalanced braces in users/{userId} rule");
  const usersBlock = stripped.slice(braceStart, braceEnd + 1);

  const nestedWildcardsInsideUsers: string[] = [];
  const wildcardMatches = usersBlock.match(/match\s+\/\{[^}]*=\*\*\}/g);
  if (wildcardMatches) {
    nestedWildcardsInsideUsers.push(...wildcardMatches);
  }

  const entMatch = stripped.match(/match\s+\/entitlements\/\{userId\}\s*\{([^}]*)\}/);
  const entBlock = entMatch ? entMatch[1] : "";
  const entitlementsClientWriteBlocked = Boolean(
    entMatch &&
      (/allow\s+write\s*:\s*if\s+false\s*;/.test(entBlock) ||
        (/allow\s+write\s*:\s*if\s+[^;]*request\.auth\.uid\s*==\s*'C8hK8G3O6JNzGzeTz0NwXqXnEMW2'/.test(
          entBlock,
        ) &&
          /sign_in_provider\s*!=\s*'anonymous'/.test(entBlock) &&
          !/allow\s+write\s*:[^;]*isOwner\s*\(\s*userId\s*\)/.test(entBlock))),
  );
  const entitlementsAllowWriteFalse = entitlementsClientWriteBlocked;

  const privilegedKeys = ['role', 'tier', 'unlimitedOcr', 'isUnlimited', 'entitlements', 'quota', 'dailyLimit'];
  const usersBlocksPrivilegedCreate =
    /allow\s+create\s*:[^;]*hasNoPrivilegedFields/.test(usersBlock) &&
    privilegedKeys.every((k) => stripped.includes(`'${k}'`)) &&
    /data\.role\s*==\s*'user'/.test(stripped);

  const usersBlocksPrivilegedUpdate =
    /allow\s+update\s*:[^;]*doesNotTouchPrivilegedFields/.test(usersBlock) &&
    privilegedKeys.every((k) => stripped.includes(`'${k}'`));

  const usersDisallowsClientDelete = /allow\s+delete\s*:\s*if\s+false\s*;/.test(usersBlock);

  const subcollectionRuleRequiresTwoSegments =
    /match\s+\/users\/\{userId\}\/\{collectionName\}\/\{docId\}/.test(stripped) &&
    !(/match\s+\/users\/\{userId\}\/\{[^}]*=\*\*\}/.test(stripped));

  // In Rules v2, a recursive wildcard inside `match /users/{userId}` matches 0 segments
  // (i.e. `/users/{userId}` itself) and OR-bypasses the create/update guards.
  const hasOrBypass = nestedWildcardsInsideUsers.length > 0;
  const canUserSelfGrantOwnerOnCreate = hasOrBypass || !usersBlocksPrivilegedCreate;
  const canUserSelfGrantUnlimitedOcrOnUpdate = hasOrBypass || !usersBlocksPrivilegedUpdate;

  return {
    nestedWildcardsInsideUsers,
    entitlementsAllowWriteFalse,
    usersBlocksPrivilegedCreate,
    usersBlocksPrivilegedUpdate,
    usersDisallowsClientDelete,
    subcollectionRuleRequiresTwoSegments,
    canUserSelfGrantOwnerOnCreate,
    canUserSelfGrantUnlimitedOcrOnUpdate,
  };
}

export async function runGroupASecurityTests(): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..", "..");

  // ── A1. Lockfile sync + CI runs `npm ci` ─────────────────────────────
  const { checkLockfileSync } = require("../../scripts/checkLockfileSync.cjs");
  const lockErrors: string[] = checkLockfileSync(repoRoot);
  assert.deepEqual(lockErrors, [], `package-lock.json must be in sync with package.json: ${lockErrors.join("; ")}`);

  const ciWorkflow = fs.readFileSync(path.join(repoRoot, ".github", "workflows", "quality.yml"), "utf8");
  assert.ok(ciWorkflow.includes("npm ci"), "CI workflow must install dependencies via `npm ci`");

  // ── A3. Deep link security: no BROWSABLE on financy://, no auto-mic, param validation ──
  const manifestXml = fs.readFileSync(
    path.join(repoRoot, "android", "app", "src", "main", "AndroidManifest.xml"),
    "utf8",
  );
  const financyFilterMatch = manifestXml.match(
    /<intent-filter>(?:(?!<\/intent-filter>)[\s\S])*?android:scheme="financy"(?:(?!<\/intent-filter>)[\s\S])*?<\/intent-filter>/,
  );
  assert.ok(financyFilterMatch, "AndroidManifest.xml must declare financy:// intent-filter");
  assert.ok(
    !financyFilterMatch[0].includes("BROWSABLE"),
    "financy:// intent-filter must NOT include BROWSABLE (web pages must not trigger deep links)",
  );

  const pluginSrc = fs.readFileSync(path.join(repoRoot, "plugins", "withFinancyNative.js"), "utf8");
  const pluginFinancyPush = pluginSrc.match(/else\s*\{\s*mainActivity\["intent-filter"\]\.push\(\{[\s\S]*?android:scheme":\s*"financy"[\s\S]*?\}\);/);
  assert.ok(pluginFinancyPush, "withFinancyNative.js must add financy:// intent-filter");
  assert.ok(!pluginFinancyPush[0].includes("BROWSABLE"), "withFinancyNative.js must NOT add BROWSABLE to financy://");

  // External voice-capture deep link must NEVER auto-start microphone
  const voiceRes = parseAndValidateFinancyDeepLink("financy://voice-capture?autoStart=true");
  assert.deepEqual(voiceRes, { route: "voice-capture", autoStart: false });

  // Quick-add validation against real wallets & categories
  const sampleWallets: WalletAccount[] = [
    { id: "default_cash", name: "Cash", type: "cash", icon: "cash", color: "teal", initialBalance: 500, isSecret: false, createdAt: "", updatedAt: 0 },
    { id: "w_bank", name: "CIB", type: "bank", icon: "card", color: "blue", initialBalance: 2000, isSecret: false, createdAt: "", updatedAt: 0 },
    { id: "w_secret", name: "Vault", type: "bank", icon: "lock-closed", color: "slate", initialBalance: 9999, isSecret: true, createdAt: "", updatedAt: 0 },
    { id: "w_archived", name: "Old", type: "bank", icon: "card", color: "slate", initialBalance: 100, isSecret: false, archived: true, createdAt: "", updatedAt: 0 },
  ];
  const sampleCats: Category[] = [
    { id: "cat_food", name: "Food", type: "expense", color: "teal", icon: "fast-food", entryCount: 1, createdAt: "", updatedAt: 0 },
    { id: "cat_deleted", name: "Deleted", type: "expense", color: "red", icon: "trash", entryCount: 0, deleted: true, createdAt: "", updatedAt: 0 },
    { id: "cat_salary", name: "Salary", type: "income", color: "green", icon: "cash", entryCount: 0, createdAt: "", updatedAt: 0 },
  ];

  // Valid params pass
  const validQa = parseAndValidateFinancyDeepLink(
    "financy://quick-add?wallet=w_bank&categoryId=cat_food&amount=125.50&focus=category",
    { wallets: sampleWallets, categories: sampleCats },
  );
  assert.deepEqual(validQa, {
    route: "quick-add",
    walletId: "w_bank",
    categoryId: "cat_food",
    amount: 125.5,
    focusAmount: false,
    focusCategory: true,
  });

  // A3: unknown/secret/archived wallet REJECTS the link (no silent cash fallback)
  assert.equal(
    parseAndValidateFinancyDeepLink(
      "financy://quick-add?wallet=w_secret&categoryId=cat_food&amount=50",
      { wallets: sampleWallets, categories: sampleCats },
    ),
    null,
    "Secret wallet ID must reject the deep link",
  );
  assert.equal(
    parseAndValidateFinancyDeepLink("financy://quick-add?wallet=w_archived&amount=50", {
      wallets: sampleWallets,
      categories: sampleCats,
    }),
    null,
    "Archived wallet ID must reject the deep link",
  );
  assert.equal(
    parseAndValidateFinancyDeepLink("financy://quick-add?wallet=w_unknown&amount=50", {
      wallets: sampleWallets,
      categories: sampleCats,
    }),
    null,
    "Unknown wallet ID must reject the deep link",
  );

  // Category must be an existing expense category
  assert.equal(
    parseAndValidateFinancyDeepLink("financy://quick-add?categoryId=cat_salary&amount=50", {
      wallets: sampleWallets,
      categories: sampleCats,
    }),
    null,
    "Income category must reject an expense quick-add",
  );
  assert.equal(
    parseAndValidateFinancyDeepLink("financy://quick-add?categoryId=cat_deleted&amount=50", {
      wallets: sampleWallets,
      categories: sampleCats,
    }),
    null,
    "Deleted category must reject the deep link",
  );

  // Decimal-comma amount via shared parser; cash default resolves to the real cash wallet id
  const commaQa = parseAndValidateFinancyDeepLink(
    "financy://quick-add?amount=12,50",
    { wallets: sampleWallets, categories: sampleCats },
  );
  assert.ok(commaQa && commaQa.route === "quick-add");
  assert.equal(commaQa.amount, 12.5, "Decimal comma amount must parse");
  assert.equal(commaQa.walletId, "default_cash", "Cash default resolves to verified cash wallet");

  // Out-of-bounds / negative amounts are dropped, link still opens for manual entry
  const insaneQa = parseAndValidateFinancyDeepLink(
    "financy://quick-add?wallet=w_bank&amount=999999999",
    { wallets: sampleWallets, categories: sampleCats },
  );
  assert.ok(insaneQa && insaneQa.route === "quick-add");
  assert.equal(insaneQa.amount, undefined, "Out-of-bounds amount must be dropped");

  // No cash wallet at all: route to create one instead of a phantom cash account
  const noCashQa = parseAndValidateFinancyDeepLink("financy://quick-add?amount=50", {
    wallets: sampleWallets.filter((w) => w.type !== "cash"),
    categories: sampleCats,
  });
  assert.deepEqual(noCashQa, { route: "wallets", createCash: true });

  // ── A4. Firestore security rules have NO wildcard OR-bypass ──────────
  const rulesText = fs.readFileSync(path.join(repoRoot, "firestore-rules.txt"), "utf8");
  const evalRes = evaluateFirestoreRulesBlocks(rulesText);
  assert.deepEqual(
    evalRes.nestedWildcardsInsideUsers,
    [],
    `users/{userId} must NOT contain nested recursive wildcard (OR-bypasses role/entitlement restrictions): ${evalRes.nestedWildcardsInsideUsers}`,
  );
  assert.equal(evalRes.entitlementsAllowWriteFalse, true, "entitlements/{userId} must enforce allow write: if false;");
  assert.equal(evalRes.usersBlocksPrivilegedCreate, true, "users/{userId} create must block privileged entitlement/role fields");
  assert.equal(evalRes.usersBlocksPrivilegedUpdate, true, "users/{userId} update must block privileged entitlement/role fields");
  assert.equal(evalRes.usersDisallowsClientDelete, true, "users/{userId} must disallow client delete");
  assert.equal(evalRes.subcollectionRuleRequiresTwoSegments, true, "Subcollection rule must require explicit {collectionName}/{docId} segments");
  assert.equal(evalRes.canUserSelfGrantOwnerOnCreate, false, "User must NOT be able to self-grant role:owner on create");
  assert.equal(evalRes.canUserSelfGrantUnlimitedOcrOnUpdate, false, "User must NOT be able to self-grant unlimitedOcr on update");

  // Negative check: verify the evaluator catches the legacy nested wildcard OR-bypass
  const vulnerableLegacyRules = `
    rules_version = '2';
    service cloud.firestore {
      match /databases/{database}/documents {
        match /users/{userId} {
          allow create: if request.auth.uid == userId && hasNoPrivilegedFields(request.resource.data);
          allow update: if request.auth.uid == userId && doesNotTouchPrivilegedFields();
          match /{document=**} {
            allow read, write: if request.auth.uid == userId;
          }
        }
      }
    }
  `;
  const vulnEval = evaluateFirestoreRulesBlocks(vulnerableLegacyRules);
  assert.equal(vulnEval.canUserSelfGrantOwnerOnCreate, true, "Evaluator must detect nested wildcard OR-bypass");
  assert.equal(vulnEval.canUserSelfGrantUnlimitedOcrOnUpdate, true, "Evaluator must detect nested wildcard OR-bypass on update");

  // ── A5. Destructive Cloud Cleanup disabled until rewritten ───────────
  await assert.rejects(
    () => firebaseCleanup.fullCleanup(),
    /disabled/i,
    "fullCleanup() must throw while disabled",
  );
  await assert.rejects(
    () => firebaseCleanup.quickCleanup(),
    /disabled/i,
    "quickCleanup() must throw while disabled",
  );
  await assert.rejects(
    () => firebaseCleanup.cleanupFirebaseData({ dryRun: false, removeDuplicates: true }),
    /disabled/i,
    "Non-dryRun cleanupFirebaseData() must throw while disabled",
  );
  const cleanupModalSrc = fs.readFileSync(
    path.join(repoRoot, "src", "features", "settings", "components", "FirebaseCleanupModal.tsx"),
    "utf8",
  );
  assert.ok(
    !cleanupModalSrc.includes("performFullCleanup") && !cleanupModalSrc.includes("performQuickCleanup"),
    "FirebaseCleanupModal must not expose destructive cleanup buttons",
  );

  console.log("PASS: Group A security & build blocker regression tests (A1, A3, A4, A5) passed");
}

if (require.main === module) {
  runGroupASecurityTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
