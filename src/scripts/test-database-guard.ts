/**
 * NOTARI 2.0 — test-database guard checks (npm run test:db-guard)
 *
 * Needs no database and never contacts one: every connection attempt below
 * uses a configuration the guard must refuse before connecting.
 *
 *  A. checkTestDatabase accepts only an explicitly named test database on this
 *     machine, or on a separate test cluster confirmed by
 *     NOTARI_TEST_REMOTE_DB_CONFIRM.
 *  B. checkTestEnvironment refuses live email and payment keys.
 *  C. connectTestDatabase refuses without opening a connection.
 *  D. Every database-backed `test:*` npm script uses the guard, never loads
 *     .env.local, has no development-database fallback, and contains no
 *     database drop, unfiltered delete or unanchored $regex filter.
 */
import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import {
  checkTestDatabase,
  checkTestEnvironment,
  connectTestDatabase,
  parseDatabaseUri,
  TestDatabaseRefusal,
} from "./lib/test-db-guard";

let passed = 0;
let failed = 0;

function check(condition: unknown, name: string, detail?: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

type EnvValues = Record<string, string | undefined>;

function applyEnv(values: EnvValues) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** Runs fn with the given variables set (undefined = unset), then restores them. */
async function withEnv<T>(values: EnvValues, fn: () => T | Promise<T>): Promise<T> {
  const saved: EnvValues = {};
  for (const key of Object.keys(values)) saved[key] = process.env[key];
  applyEnv(values);
  try {
    return await fn();
  } finally {
    applyEnv(saved);
  }
}

/** A clean starting point: no remote confirmation and no email or payment key. */
const NEUTRAL_ENV: EnvValues = {
  NOTARI_TEST_REMOTE_DB_CONFIRM: undefined,
  RESEND_API_KEY: undefined,
  PAYSTACK_SECRET_KEY: undefined,
};

/** npm scripts that use the database and must therefore be guarded. */
const EXPECTED_DATABASE_SCRIPTS = [
  "test:privileged",
  "test:admin-management",
  "test:registration",
  "test:organizer-access",
  "test:e2e",
  "test:e2e:legacy-login",
  "test:e2e:seed",
  "test:e2e:booking",
  "test:e2e:bookmark",
  "test:e2e:student",
  "test:e2e:organizer",
  "test:e2e:organizer-events",
  "test:e2e:payments",
  "test:e2e:financial",
  "test:e2e:check-in",
  "test:audit:concurrency",
];

/** A $regex value counts as anchored when it starts with "^" or is a *PATTERN constant. */
const ANCHORED_REGEX_VALUE = /^(\/\^|`\^|"\^|'\^|[A-Z][A-Z0-9_]*PATTERN\b)/;

function staticProblems(source: string): string[] {
  const problems: string[] = [];
  if (!/from ["']\.\/lib\/test-db-guard["']/.test(source)) problems.push("does not import ./lib/test-db-guard");
  if (/mongoose\.connect\(/.test(source) && !/checkTestDatabase\(/.test(source)) {
    problems.push("calls mongoose.connect without checkTestDatabase");
  }
  if (/["'`]\.env\.local["'`]|dotenv|loadLocalEnv/.test(source)) problems.push("loads .env.local");
  if (/MONGODB_URI\s*\|\|\s*["'`]mongodb/.test(source)) problems.push("falls back to a default MongoDB URI");
  if (/process\.env\.NOTARI_TEST_REMOTE_DB_CONFIRM\s*=(?!=)/.test(source)) {
    problems.push("sets NOTARI_TEST_REMOTE_DB_CONFIRM itself");
  }
  if (/dropDatabase|dropCollection|\.drop\(/.test(source)) problems.push("drops a database or collection");
  if (/delete(Many|One)\(\s*(\{\s*\})?\s*\)/.test(source)) problems.push("deletes without a filter");
  for (const match of source.matchAll(/\$regex:\s*([^,}\n]+)/g)) {
    const value = match[1].trim();
    if (!ANCHORED_REGEX_VALUE.test(value)) problems.push(`unanchored $regex filter: ${value}`);
  }
  return problems;
}

async function expectRefusedWithoutConnecting(label: string, env: EnvValues, expected: string) {
  await withEnv({ ...NEUTRAL_ENV, ...env }, async () => {
    let error: unknown = null;
    try {
      await connectTestDatabase({ serverSelectionTimeoutMS: 1000 });
    } catch (caught) {
      error = caught;
    }
    const message = error instanceof Error ? error.message : String(error);
    check(
      error instanceof TestDatabaseRefusal && message.includes(expected) && mongoose.connection.readyState === 0,
      `${label}: refused before connecting`,
      `got ${error instanceof Error ? error.name : "no error"}: ${message}; readyState ${mongoose.connection.readyState}`
    );
  });
}

async function run() {
  console.log("\n================================================================================");
  console.log("🛡️  NOTARI 2.0: TEST-DATABASE GUARD CHECKS (no database used)");
  console.log("================================================================================\n");

  console.log("--- A. Database name and host rules ---");
  await withEnv(NEUTRAL_ENV, () => {
    const accepted = [
      "mongodb://127.0.0.1:27017/notari_test",
      "mongodb://localhost:27017/notari_test_ci",
      "mongodb://[::1]:27017/notari_test_2",
      "mongodb://127.0.0.1:27017/notari_test?replicaSet=rs0",
      "mongodb://tester:not-a-real-secret@127.0.0.1:27017/notari_test?authSource=admin",
    ];
    for (const uri of accepted) {
      const problem = checkTestDatabase(uri);
      check(problem === null, `accepted: ${uri.replace(/\/\/[^@/]*@/, "//***@")}`, problem || "");
    }

    const refused: Array<[string, string]> = [
      ["", "names a database"],
      ["mongodb://127.0.0.1:27017", "names a database"],
      ["mongodb://127.0.0.1:27017/", "names a database"],
      ["postgres://127.0.0.1:5432/notari_test", "names a database"],
      ["mongodb://127.0.0.1:27017/notari_test#fragment", "names a database"],
      ["mongodb://user:p@ss@db.example.com:27017/notari_test", "names a database"],
      ["mongodb://127.0.0.1:27017/test", 'Database "test" is refused'],
      ["mongodb://127.0.0.1:27017/TEST", 'Database "test" is refused'],
      ["mongodb://127.0.0.1:27017/notari_oau", "not an explicitly named test database"],
      ["mongodb://127.0.0.1:27017/notari_testing", "not an explicitly named test database"],
      ["mongodb://127.0.0.1:27017/notari_test-ci", "not an explicitly named test database"],
      ["mongodb://127.0.0.1:27017/Notari_Test", "not an explicitly named test database"],
      ["mongodb://127.0.0.1:27017/prod_notari_test", "not an explicitly named test database"],
      ["mongodb+srv://cluster0.example.mongodb.net/notari_test", "Non-local host"],
      ["mongodb+srv://localhost/notari_test", "Non-local host"],
      ["mongodb://localhost@db.example.com:27017/notari_test", "Non-local host"],
      ["mongodb://127.0.0.1:27017,db.example.com:27017/notari_test", "Non-local host"],
    ];
    for (const [uri, expected] of refused) {
      const problem = checkTestDatabase(uri);
      check(problem !== null && problem.includes(expected), `refused (${expected}): ${uri || "<empty>"}`, problem || "accepted");
    }

    const target = parseDatabaseUri("mongodb://tester:not-a-real-secret@127.0.0.1:27017/notari_test");
    check(
      target?.hosts === "127.0.0.1:27017" && target.database === "notari_test" && target.local === true,
      "parseDatabaseUri returns hosts and database without credentials",
      JSON.stringify(target)
    );
    check(!JSON.stringify(target).includes("not-a-real-secret"), "parsed target never contains the password");
  });

  const remote = "mongodb+srv://tester:not-a-real-secret@cluster0.example.mongodb.net/notari_test?retryWrites=true";
  await withEnv({ ...NEUTRAL_ENV, NOTARI_TEST_REMOTE_DB_CONFIRM: "cluster0.example.mongodb.net/notari_test" }, () => {
    check(checkTestDatabase(remote) === null, "remote test cluster accepted only with the exact confirmation");
    check(
      checkTestDatabase("mongodb+srv://cluster0.example.mongodb.net/notari_test_ci") !== null,
      "confirmation for another database does not carry over"
    );
    check(
      checkTestDatabase("mongodb+srv://other.example.mongodb.net/notari_test") !== null,
      "confirmation for another host does not carry over"
    );
  });
  await withEnv({ ...NEUTRAL_ENV, NOTARI_TEST_REMOTE_DB_CONFIRM: "cluster0.example.mongodb.net/notari_oau" }, () => {
    check(
      checkTestDatabase("mongodb+srv://cluster0.example.mongodb.net/notari_oau") !== null,
      "confirmation cannot approve a database that is not named for tests"
    );
  });
  await withEnv({ ...NEUTRAL_ENV, NOTARI_TEST_REMOTE_DB_CONFIRM: "cluster0.example.mongodb.net/test" }, () => {
    check(checkTestDatabase("mongodb+srv://cluster0.example.mongodb.net/test") !== null, 'confirmation cannot approve "test"');
  });

  console.log("\n--- B. Live email and payment keys ---");
  const environments: Array<[string, EnvValues, string | null]> = [
    ["no keys", {}, null],
    ["Paystack test key", { PAYSTACK_SECRET_KEY: "sk_test_fake_value" }, null],
    ["blank email key", { RESEND_API_KEY: "   " }, null],
    ["email key", { RESEND_API_KEY: "re_fake_value" }, "RESEND_API_KEY"],
    ["Paystack live key", { PAYSTACK_SECRET_KEY: "sk_live_fake_value" }, "live key"],
    ["Paystack live key, upper case", { PAYSTACK_SECRET_KEY: "SK_LIVE_fake_value" }, "live key"],
  ];
  for (const [label, env, expected] of environments) {
    await withEnv({ ...NEUTRAL_ENV, ...env }, () => {
      const problem = checkTestEnvironment();
      check(
        expected === null ? problem === null : problem !== null && problem.includes(expected),
        `${label}: ${expected === null ? "allowed" : "refused"}`,
        problem || "allowed"
      );
    });
  }

  console.log("\n--- C. connectTestDatabase refuses before connecting ---");
  const localTest = "mongodb://127.0.0.1:27017/notari_test";
  await expectRefusedWithoutConnecting("MONGODB_URI unset", { MONGODB_URI: undefined }, "MONGODB_URI is not set");
  await expectRefusedWithoutConnecting("development database", { MONGODB_URI: "mongodb://127.0.0.1:27017/notari_oau" }, "not an explicitly named");
  await expectRefusedWithoutConnecting('database "test"', { MONGODB_URI: "mongodb://127.0.0.1:27017/test" }, 'Database "test" is refused');
  await expectRefusedWithoutConnecting("remote cluster without confirmation", { MONGODB_URI: remote }, "Non-local host");
  await expectRefusedWithoutConnecting("email key set", { MONGODB_URI: localTest, RESEND_API_KEY: "re_fake_value" }, "RESEND_API_KEY");
  await expectRefusedWithoutConnecting("Paystack live key set", { MONGODB_URI: localTest, PAYSTACK_SECRET_KEY: "sk_live_fake_value" }, "live key");

  console.log("\n--- D. Every database-backed npm test script is guarded ---");
  const root = process.cwd();
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8")) as {
    scripts?: Record<string, string>;
  };
  const scripts = packageJson.scripts || {};
  const thisFile = path.resolve(root, "src/scripts/test-database-guard.ts");
  const databaseScripts: string[] = [];

  for (const [name, command] of Object.entries(scripts)) {
    const file = /tsx\s+(src\/scripts\/\S+\.ts)/.exec(command)?.[1];
    if (!name.startsWith("test") || !file) continue;
    const fullPath = path.resolve(root, file);
    if (fullPath === thisFile) continue; // this file quotes the forbidden patterns itself
    const source = fs.readFileSync(fullPath, "utf-8");
    const usesDatabase = /mongoose\.connect\(|connectTestDatabase|connectToDatabase\(|\.deleteMany\(|\.insertOne\(|\.create\(/.test(source);
    if (!usesDatabase) {
      console.log(`  ℹ️  ${name}: no database use found (runs without a database)`);
      continue;
    }
    databaseScripts.push(name);
    const problems = staticProblems(source);
    check(problems.length === 0, `${name} (${file})`, problems.join("; "));
  }

  const missing = EXPECTED_DATABASE_SCRIPTS.filter((name) => !databaseScripts.includes(name));
  check(missing.length === 0, "every known database test script was found and checked", `missing: ${missing.join(", ")}`);

  console.log("\n================================================================================");
  console.log(`📊 TEST-DATABASE GUARD RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("================================================================================\n");
  process.exitCode = failed > 0 ? 1 : 0;
}

run().catch((error) => {
  console.error("❌ Guard checks crashed:", error);
  process.exitCode = 1;
});
