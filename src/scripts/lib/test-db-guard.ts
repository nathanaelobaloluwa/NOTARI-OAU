/**
 * Shared isolation guard for database test scripts.
 *
 * A database test may only run against a database that is
 *  - explicitly named for tests: "notari_test" or "notari_test_<suffix>"
 *    (lowercase letters, digits and "_"). Every other name is refused,
 *    including "test": MongoDB uses that database when a URI names none, so
 *    production data may live there;
 *  - on this machine (localhost, 127.0.0.1 or [::1]), or on a dedicated,
 *    separate test cluster confirmed by setting NOTARI_TEST_REMOTE_DB_CONFIRM
 *    to exactly "<hosts>/<database>" as written in MONGODB_URI.
 *
 * MONGODB_URI is read from the process environment only. Test scripts never
 * load .env.local, so a production URI kept there can never be picked up.
 *
 * connectTestDatabase() applies these rules before connecting, refuses to run
 * while a live email or payment key is set, and checks after connecting that
 * the driver really reached the approved database.
 */
import mongoose, { type ConnectOptions } from "mongoose";

/** notari_test, notari_test_ci, notari_test_2, ... */
export const TEST_DATABASE_NAME = /^notari_test(?:_[a-z0-9]+)*$/;

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const CONNECTED_LOCAL_HOST = /^(localhost|127\.0\.0\.1|::1|\[::1\])$/i;

export interface DatabaseTarget {
  /** Hosts exactly as written in the URI (credentials removed). */
  hosts: string;
  database: string;
  local: boolean;
}

/**
 * Reads the hosts and database name from a MongoDB URI, without credentials.
 * Returns null unless the URI is mongodb:// or mongodb+srv:// with a database
 * path. User info may not contain "@", "/", "?" or "#" (the driver rejects
 * those unescaped too), so the host list cannot be disguised.
 */
export function parseDatabaseUri(uri: string): DatabaseTarget | null {
  const match = /^(mongodb(?:\+srv)?):\/\/(?:[^@/?#]*@)?([^@/?#]+)\/([^/?#]*)(?:\?[^#]*)?$/.exec((uri || "").trim());
  if (!match) return null;
  const [, scheme, hosts, database] = match;
  const local = scheme === "mongodb" && hosts.split(",").every((host) => LOCAL_HOST.test(host.trim()));
  return { hosts, database, local };
}

/**
 * Returns why MONGODB_URI must not be used by a database test, or null when it
 * points at an isolated test database.
 */
export function checkTestDatabase(uri: string): string | null {
  const target = parseDatabaseUri(uri);
  if (!target || !target.database) {
    return "MONGODB_URI must be a mongodb:// URI that names a database, e.g. mongodb://127.0.0.1:27017/notari_test";
  }
  const { hosts, database, local } = target;
  if (database.toLowerCase() === "test") {
    return 'Database "test" is refused: MongoDB uses it when a URI names no database, so production data may live there. Use notari_test.';
  }
  if (!TEST_DATABASE_NAME.test(database)) {
    return `Database "${database}" is not an explicitly named test database. Use notari_test or notari_test_<suffix> (lowercase letters, digits, "_").`;
  }
  if (local) return null;
  if (process.env.NOTARI_TEST_REMOTE_DB_CONFIRM === `${hosts}/${database}`) return null;
  return 'Non-local host. Only a dedicated, separate test cluster may be used, by setting NOTARI_TEST_REMOTE_DB_CONFIRM to exactly "<host>/<database>".';
}

/**
 * Returns why database tests must not run in this environment, or null.
 * A live email or payment key could reach real people or real accounts.
 */
export function checkTestEnvironment(): string | null {
  if ((process.env.RESEND_API_KEY || "").trim()) {
    return "RESEND_API_KEY is set. Unset it in this terminal so the tests cannot send real email.";
  }
  if (/^sk_live_/i.test((process.env.PAYSTACK_SECRET_KEY || "").trim())) {
    return "PAYSTACK_SECRET_KEY is a live key. Unset it in this terminal before running database tests.";
  }
  return null;
}

/** Thrown when the guard refuses a database. Nothing has been connected. */
export class TestDatabaseRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestDatabaseRefusal";
  }
}

/**
 * Connects mongoose to MONGODB_URI only when it is an isolated test database,
 * then confirms the driver connected to that same database (and, for a local
 * URI, to this machine). Throws TestDatabaseRefusal without connecting when the
 * target is not allowed; connection errors are passed on unchanged.
 */
export async function connectTestDatabase(options: ConnectOptions = {}): Promise<DatabaseTarget> {
  const uri = (process.env.MONGODB_URI || "").trim();
  const problem = uri ? checkTestDatabase(uri) || checkTestEnvironment() : "MONGODB_URI is not set.";
  if (problem) throw new TestDatabaseRefusal(problem);
  if (mongoose.connection.readyState !== 0) {
    throw new TestDatabaseRefusal("A database connection was already open before the test-database guard ran.");
  }
  const target = parseDatabaseUri(uri) as DatabaseTarget;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, ...options });
  const { name, host } = mongoose.connection;
  if (name !== target.database || (target.local && !CONNECTED_LOCAL_HOST.test(host || ""))) {
    await mongoose.disconnect();
    throw new TestDatabaseRefusal(`Connected to "${name}", not the approved test database "${target.database}". Disconnected.`);
  }
  return target;
}

/**
 * For scripts whose tests all need the database: connects as above, or prints
 * why the database tests did NOT run and exits with code 1.
 */
export async function connectTestDatabaseOrExit(script: string, options?: ConnectOptions): Promise<DatabaseTarget> {
  try {
    const target = await connectTestDatabase(options);
    console.log(`🔌 Connected to isolated test database "${target.database}" (${target.local ? "this machine" : "confirmed test cluster"}).\n`);
    return target;
  } catch (error) {
    const reason =
      error instanceof TestDatabaseRefusal
        ? `refused: ${error.message}`
        : `database unavailable: ${error instanceof Error ? error.message : String(error)}`;
    console.error(`\n❌ ${script}: database tests were NOT run (${reason})`);
    process.exit(1);
  }
}
