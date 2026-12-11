/**
 * Shared isolation guard for database test scripts.
 *
 * Accepts MONGODB_URI only when it names a database containing "test" AND either
 * points at localhost/127.0.0.1, or NOTARI_TEST_REMOTE_DB_CONFIRM equals exactly
 * "<host>/<database>" of a dedicated, separate test cluster. Test scripts must
 * read MONGODB_URI from the process environment only (never load .env.local), so
 * a production URI kept there for provisioning can never be picked up.
 *
 * Returns an error message, or null when the URI is acceptable.
 */
export function checkTestDatabase(uri: string): string | null {
  const match = /^(mongodb(?:\+srv)?):\/\/(?:.*@)?([^/?]+)\/([^?]+)/.exec((uri || "").trim());
  if (!match) {
    return "MONGODB_URI must be a mongodb:// URI that names a database, e.g. mongodb://127.0.0.1:27017/notari_test";
  }
  const [, scheme, hosts, database] = match;
  if (!/test/i.test(database)) return `Database name "${database}" must contain "test".`;
  const local =
    scheme === "mongodb" &&
    hosts.split(",").every((h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(h.trim()));
  if (local) return null;
  if (process.env.NOTARI_TEST_REMOTE_DB_CONFIRM === `${hosts}/${database}`) return null;
  return 'Non-local host. Only a dedicated test cluster may be used, by setting NOTARI_TEST_REMOTE_DB_CONFIRM to exactly "<host>/<database>".';
}
