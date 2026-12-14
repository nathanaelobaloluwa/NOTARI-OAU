# NOTARI 2.0 - Local MongoDB Setup & Seeding Guide

This guide details how to configure and connect a MongoDB instance for local development and testing of NOTARI 2.0.

---

## Option 1: MongoDB Community Server (Local Machine)

### Windows
1. Download MongoDB Community Server from [mongodb.com/try/download/community](https://www.mongodb.com/try/download/community).
2. Run the installer and install MongoDB as a Windows Service.
3. Verify that the MongoDB service is running via PowerShell:
   ```powershell
   Get-Service MongoDB
   ```
4. By default, MongoDB listens on `mongodb://localhost:27017`.
5. In your `.env.local`:
   ```bash
   MONGODB_URI=mongodb://localhost:27017/notari_oau
   ```

### macOS (via Homebrew)
```bash
brew tap mongodb/brew
brew install mongodb-community
brew services start mongodb-community
```

### Linux (Ubuntu/Debian)
```bash
sudo systemctl status mongod
sudo systemctl start mongod
```

---

## Option 2: Docker (Recommended for Isolated Dev)

Run MongoDB in a lightweight Docker container:

```bash
docker run -d \
  --name notari-mongodb \
  -p 27017:27017 \
  -v notari_mongo_data:/data/db \
  mongo:7.0
```

Set in `.env.local`:
```bash
MONGODB_URI=mongodb://localhost:27017/notari_oau
```

---

## Option 3: MongoDB Atlas (Free Cloud Database)

1. Create a free M0 cluster at [mongodb.com/atlas](https://www.mongodb.com/atlas).
2. In Database Access, create a database user with Read/Write privileges.
3. In Network Access, whitelist your current IP address (or `0.0.0.0/0` for development).
4. Copy the connection string and paste it into `.env.local`:
   ```bash
   MONGODB_URI=mongodb+srv://<username>:<password>@cluster0.xxxxx.mongodb.net/notari_oau?retryWrites=true&w=majority
   ```

---

## Development Account Seeding (`npm run db:seed`)

The database seeder initializes 3 development accounts:
1. **Superadmin** (`admin@notari.oau.edu.ng`)
2. **Organizer** (`organizer@notari.oau.edu.ng`)
3. **Student** (`student@notari.oau.edu.ng`, Matric: `CSC/2021/042`)

### ⚠️ Security Requirements for Seeding

- **Development Only:** The seed script is strictly intended for local development. It unconditionally halts if executed in a production environment (`NODE_ENV=production`).
- **No Hardcoded Passwords:** The script **does not contain fallback passwords**. You must define your own secure development passwords in `.env.local` before running the seeder.
- **Never Commit Passwords:** Real or development passwords must **never** be committed to Git. `.env.local` is ignored by Git.

### Required Environment Variables

Add the following to your local `.env.local` file:

```bash
# Required seed passwords (min. 8 characters each)
SEED_ADMIN_PASSWORD=your_secure_dev_admin_password
SEED_ORGANIZER_PASSWORD=your_secure_dev_organizer_password
SEED_STUDENT_PASSWORD=your_secure_dev_student_password

# Optional customization
SEED_ADMIN_EMAIL=admin@notari.oau.edu.ng
SEED_ORGANIZER_EMAIL=organizer@notari.oau.edu.ng
SEED_STUDENT_EMAIL=student@notari.oau.edu.ng
SEED_STUDENT_MATRIC=CSC/2021/042
```

> **Tip:** You can generate strong random passwords in your terminal using:
> ```bash
> openssl rand -base64 16
> ```

### Running the Seeder

Once `MONGODB_URI` and the 3 required seed passwords are set in `.env.local`:

```bash
npm run db:seed
```

The script will hash all passwords using `bcryptjs` (12 rounds) and safely insert or update the accounts without duplication. Actual passwords are never printed to terminal logs.

---

## Database Integration Tests (isolated test database only)

Every database-backed npm test script uses the guard in `src/scripts/lib/test-db-guard.ts` and refuses to run unless `MONGODB_URI` points at an isolated test database:

- **Name:** the database must be `notari_test` or `notari_test_<suffix>` (lowercase letters, digits, `_`). Every other name is refused, including `test` (the database MongoDB uses when a URI names none) and the development database `notari_oau`.
- **Host:** this machine only (`localhost`, `127.0.0.1`, `[::1]`). A dedicated, separate test cluster is accepted only when `NOTARI_TEST_REMOTE_DB_CONFIRM` is set to exactly `<hosts>/<database>` as written in the URI. Never point it at the production cluster.
- **Environment:** `MONGODB_URI` is read from the terminal only; the test scripts never load `.env.local`. Keep the test URI out of `.env.local`.
- **Keys:** scripts that connect through `connectTestDatabase` (all except `test:privileged` and `test:admin-management`, which check the name and host before their own connection) also refuse to run while `RESEND_API_KEY` is set or `PAYSTACK_SECRET_KEY` is a live (`sk_live_`) key. Paystack is mocked in the tests.
- **After connecting**, `connectTestDatabase` checks that the driver reached that same database (and, for a local URI, this machine).

A database test that cannot run, because the URI is refused or the server is unreachable, exits with code 1 (most print `database tests were NOT run (...)`). None reports success without the database.

### Running

PowerShell:

```powershell
$env:MONGODB_URI = "mongodb://127.0.0.1:27017/notari_test"
Remove-Item Env:RESEND_API_KEY -ErrorAction SilentlyContinue
npm run test:e2e
```

bash:

```bash
export MONGODB_URI="mongodb://127.0.0.1:27017/notari_test"
unset RESEND_API_KEY
npm run test:e2e
```

| Script | Notes |
|---|---|
| `test:e2e`, `test:e2e:legacy-login`, `test:e2e:booking`, `test:e2e:bookmark`, `test:e2e:student`, `test:e2e:payments`, `test:e2e:financial`, `test:e2e:check-in`, `test:privileged`, `test:admin-management` | Test database only. |
| `test:e2e:seed`, `test:e2e:organizer` | Read the seeded accounts: seed the test database first (below). `test:e2e:seed` also needs the same `SEED_*_PASSWORD` values in the terminal. |
| `test:e2e:organizer-events` | On a replica set the booking runs in a transaction; a standalone server exercises the non-transactional fallback instead. |
| `test:audit:concurrency` | Needs multi-document transactions: the test database must be a replica set (a single-node one is enough). |
| `test:organizer-access`, `test:registration` | Part A needs no database; Part B does, and the run fails when Part B does not run. |
| `test:organizer-access:no-db`, `test:registration:no-db` | Part A only. They pass on their own and state that the database behaviour was NOT verified. |
| `test:db-guard` | No database. Checks the guard rules and that every database-backed npm test script uses the guard. |

To seed the test database, run the seeder in the same terminal; values set there take precedence over `.env.local`, and the seeder only ever runs against a local database:

```powershell
$env:MONGODB_URI = "mongodb://127.0.0.1:27017/notari_test"
npm run db:seed
```

### Test data and cleanup

Each npm test script creates and deletes only records it can identify by a test prefix: users whose email starts with a test prefix (for example `test_e2e_`, `test_e2epay_`, `test_e2efin_`, `audit_concurrent_`), events whose slug starts with one (for example `test-e2epay-`), and records that belong to those users or events. None of them drops a database or collection, deletes without a filter, or filters with an unanchored pattern (`npm run test:db-guard` checks this). A few tests also run platform-wide functions (expired-reservation sweeps, ledger reconciliation) that act on the whole test database, which is another reason never to point them at real data.
