/**
 * NOTARI 2.0 — Secure Admin / Superadmin Provisioning CLI
 *
 * Creates ONE privileged account per run. Never modifies an existing account.
 *
 * Usage:
 *   npm run provision:account -- --list
 *   npm run provision:account -- --role admin
 *   npm run provision:account -- --role superadmin
 *
 * Optional flags:
 *   --email <address>         Account email (otherwise prompted, or read from env)
 *   --name "<display name>"   Display name (otherwise prompted, or read from env)
 *   --allow-remote            Required when MONGODB_URI is not a local database
 *   --additional-superadmin   Required to create a second (or later) superadmin
 *
 * Password: entered interactively with hidden input (typed twice). For non-interactive
 * use only, set NOTARI_PROVISION_ADMIN_PASSWORD or NOTARI_PROVISION_SUPERADMIN_PASSWORD
 * in .env.local. Passwords are never printed, logged, or written anywhere except as a
 * bcrypt hash in MongoDB.
 */

import fs from "fs";
import path from "path";
import readline from "readline";
import mongoose from "mongoose";

function loadLocalEnv() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let val = trimmed.slice(eqIndex + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

// Must run before importing modules that read process.env at load time.
loadLocalEnv();

interface CliArgs {
  role?: string;
  email?: string;
  name?: string;
  list: boolean;
  allowRemote: boolean;
  additionalSuperadmin: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { list: false, allowRemote: false, additionalSuperadmin: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      return value;
    };
    switch (arg) {
      case "--role": args.role = next(); break;
      case "--email": args.email = next(); break;
      case "--name": args.name = next(); break;
      case "--list": args.list = true; break;
      case "--allow-remote": args.allowRemote = true; break;
      case "--additional-superadmin": args.additionalSuperadmin = true; break;
      case "--password":
        throw new Error("Passwords are never accepted as command-line arguments (they leak into shell history). Use the interactive prompt.");
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function maskUri(uri: string): string {
  return uri.replace(/\/\/[^@/]+@/, "//***:***@");
}

function isLocalMongoUri(uri: string): boolean {
  const hostPart = uri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@/]+@/, "").split(/[/?]/)[0];
  return hostPart
    .split(",")
    .every((host) => /^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?$/i.test(host.trim()));
}

const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** Reads a line without echoing characters to the terminal. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (char === "\u0003") {
          cleanup();
          process.stdout.write("\n");
          reject(new Error("Cancelled."));
          return;
        }
        if (char === "\u007f" || char === "\b") {
          value = value.slice(0, -1);
        } else if (char >= " ") {
          value += char;
        }
      }
    };
    const cleanup = () => {
      stdin.removeListener("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const {
    isPrivilegedRole,
    validateProvisioningEmail,
    validatePrivilegedPassword,
    provisionPrivilegedAccount,
    verifyProvisionedAccount,
    listPrivilegedAccounts,
    countPrivilegedAccounts,
    normalizeEmail,
  } = await import("../lib/auth/provisioning");

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error("❌ MONGODB_URI is not set. Add it to .env.local (see .env.example).");
    process.exit(1);
  }

  const remote = !isLocalMongoUri(mongoUri);
  console.log("🔐 NOTARI 2.0 — Privileged Account Provisioning");
  console.log(`🔌 Target database: ${maskUri(mongoUri)}${remote ? "  ⚠️  (REMOTE)" : "  (local)"}`);

  if (remote && !args.list && !args.allowRemote) {
    console.error("\n❌ Refusing to write to a non-local database without --allow-remote.");
    console.error("   Re-run with --allow-remote only if you intend to create the account on this database.");
    process.exit(1);
  }

  if (args.list) {
    const accounts = await listPrivilegedAccounts();
    if (accounts.length === 0) {
      console.log("\nℹ️  No Admin or Superadmin accounts exist in this database.");
    } else {
      console.log(`\nExisting privileged accounts (${accounts.length}):`);
      for (const a of accounts) {
        console.log(
          `  - [${a.role}] ${a.email}  status=${a.status || "active"}  verified=${Boolean(a.isVerified)}  created=${a.createdAt ? new Date(a.createdAt).toISOString().slice(0, 10) : "unknown"}`
        );
      }
    }
    return;
  }

  if (!isPrivilegedRole(args.role)) {
    console.error("❌ --role must be 'admin' or 'superadmin'. Use --list to see existing accounts.");
    process.exit(1);
  }
  const role = args.role;
  const envPrefix = role === "superadmin" ? "NOTARI_PROVISION_SUPERADMIN" : "NOTARI_PROVISION_ADMIN";

  const counts = await countPrivilegedAccounts();
  console.log(`ℹ️  Existing accounts in this database: ${counts.superadmins} superadmin, ${counts.admins} admin.`);

  // Email
  let email = args.email || process.env[`${envPrefix}_EMAIL`] || "";
  if (!email && isInteractive) email = await ask(`${role} email: `);
  email = normalizeEmail(email);
  const emailProblem = validateProvisioningEmail(email);
  if (emailProblem) {
    console.error(`❌ ${emailProblem}`);
    process.exit(1);
  }

  // Name
  let name = args.name || process.env[`${envPrefix}_NAME`] || "";
  if (!name && isInteractive) name = await ask(`${role} display name: `);
  name = name.trim() || (role === "superadmin" ? "Super Administrator" : "Administrator");

  // Remote confirmation: type the email back.
  if (remote) {
    if (!isInteractive) {
      console.error("❌ Remote provisioning requires an interactive terminal for confirmation.");
      process.exit(1);
    }
    const confirmation = await ask(
      `⚠️  You are about to create a ${role.toUpperCase()} account on a REMOTE database.\n   Type the account email again to confirm: `
    );
    if (normalizeEmail(confirmation) !== email) {
      console.error("❌ Confirmation did not match. Nothing was changed.");
      process.exit(1);
    }
  }

  // Password: interactive (preferred) or env (non-interactive only)
  let password = "";
  const envPassword = process.env[`${envPrefix}_PASSWORD`];
  const otherEnvPassword =
    process.env[role === "superadmin" ? "NOTARI_PROVISION_ADMIN_PASSWORD" : "NOTARI_PROVISION_SUPERADMIN_PASSWORD"];

  if (isInteractive) {
    console.log(
      "\nPassword requirements: 12+ characters with upper- and lowercase letters, a number and a symbol;\nno common words, no repeated runs, and not containing the email name. Input is hidden."
    );
    for (let attempt = 1; attempt <= 3; attempt++) {
      const first = await askHidden(`New ${role} password: `);
      const problems = validatePrivilegedPassword(first, email);
      if (problems.length > 0) {
        console.error(`   ✖ Password needs: ${problems.join("; ")}.`);
        continue;
      }
      const second = await askHidden("Confirm password: ");
      if (first !== second) {
        console.error("   ✖ Passwords did not match.");
        continue;
      }
      password = first;
      break;
    }
    if (!password) {
      console.error("❌ No valid password entered. Nothing was changed.");
      process.exit(1);
    }
  } else if (envPassword) {
    password = envPassword;
    console.log(`ℹ️  Non-interactive mode: using ${envPrefix}_PASSWORD from the environment (value not displayed).`);
  } else {
    console.error(`❌ No interactive terminal and ${envPrefix}_PASSWORD is not set. Nothing was changed.`);
    process.exit(1);
  }

  if (otherEnvPassword && otherEnvPassword === password) {
    console.error("❌ Admin and Superadmin passwords must be different. Nothing was changed.");
    process.exit(1);
  }

  const result = await provisionPrivilegedAccount({
    role,
    email,
    name,
    password,
    allowAdditionalSuperadmin: args.additionalSuperadmin,
  });

  switch (result.status) {
    case "invalid":
      console.error("❌ Validation failed. Nothing was changed:");
      for (const problem of result.problems) console.error(`   - ${problem}`);
      process.exitCode = 1;
      return;

    case "exists":
      console.log(`\n⚠️  An account with this email already exists. It was NOT modified.`);
      console.log(`   Email:  ${result.email}`);
      console.log(`   Role:   ${result.existingRole}`);
      console.log(`   Status: ${result.existingStatus}`);
      if (result.existingRole === role) {
        console.log(`\n   This ${role} account is already provisioned. Sign in at ${role === "superadmin" ? "/login/superadmin" : "/login/admin"}.`);
        console.log("   Forgot its password? Use the standard /forgot-password flow.");
      } else {
        console.log(`\n   Safe next step: provision the ${role} with a different email address.`);
        console.log("   This script never promotes or re-passwords existing accounts. Changing this account's");
        console.log("   role would be a separate, deliberate operation that is not automated here.");
      }
      process.exitCode = 2;
      return;

    case "superadmin_exists":
      console.log(`\n⚠️  ${result.count} superadmin account(s) already exist. Nothing was changed.`);
      console.log("   Run with --list to see them. To deliberately add another superadmin, re-run with --additional-superadmin.");
      process.exitCode = 2;
      return;

    case "created": {
      const check = await verifyProvisionedAccount(email, password, role);
      password = "";
      const ok = check.found && check.hashed && check.passwordMatches && check.roleMatches && check.active;
      console.log(`\n✅ ${role === "superadmin" ? "Superadmin" : "Admin"} account created.`);
      console.log(`   Email:   ${result.email}`);
      console.log(`   Role:    ${result.role}`);
      console.log(`   User ID: ${result.userId}`);
      console.log(
        `   Verification: stored as bcrypt hash=${check.hashed}, password verifies=${check.passwordMatches}, role=${check.roleMatches}, active & verified=${check.active}`
      );
      console.log(`   Sign in at: ${role === "superadmin" ? "/login/superadmin" : "/login/admin"}`);
      if (!ok) {
        console.error("❌ Post-creation verification failed. Investigate before using this account.");
        process.exitCode = 1;
      }
      return;
    }
  }
}

main()
  .catch((error: Error) => {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => undefined);
  });
