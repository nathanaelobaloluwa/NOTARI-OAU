import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { User } from "../models/User";
import { OrganizerProfile } from "../models/OrganizerProfile";
import { OrganizerApplication } from "../models/OrganizerApplication";
import { USER_ROLES, ORGANIZER_STATUS } from "../constants/roles";
import { APPLICANT_TYPES } from "../constants/organizer";

/**
 * Load .env.local if present in project root
 */
function loadLocalEnv() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, "utf-8").split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIndex = trimmed.indexOf("=");
      if (eqIndex > 0) {
        const key = trimmed.slice(0, eqIndex).trim();
        let val = trimmed.slice(eqIndex + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

loadLocalEnv();

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://localhost:27017/notari_oau";

function isLocalMongoUri(uri: string): boolean {
  const match = /^mongodb:\/\/(?:.*@)?([^/?]+)/.exec(uri.trim());
  if (!match) return false;
  return match[1]
    .split(",")
    .every((host) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host.trim()));
}

/**
 * Inserts a seed document only if none matches `filter`. Existing documents are
 * never modified ($setOnInsert), so re-running the seed can't overwrite a
 * password, role or profile that already exists.
 */
async function insertIfMissing<T>(
  model: mongoose.Model<T>,
  filter: Record<string, unknown>,
  doc: Record<string, unknown>
): Promise<{ created: boolean }> {
  const result = await model.updateOne(filter, { $setOnInsert: doc }, { upsert: true });
  return { created: result.upsertedCount > 0 };
}

async function runSeed() {
  // Production safeguard: The seed script is strictly intended for development use.
  // Execution in production is unconditionally prohibited to prevent accidental account creation.
  if (process.env.NODE_ENV === "production") {
    console.error("❌ Refusing to run development seed script in a production environment (NODE_ENV=production).");
    console.error("   Development seeding is strictly disabled in production.");
    process.exit(1);
  }

  // Second safeguard: NODE_ENV is usually unset on a developer machine, so it cannot
  // be relied on when .env.local holds a production MONGODB_URI (e.g. for account
  // provisioning). Seeding is only ever allowed against a local database.
  if (!isLocalMongoUri(MONGODB_URI)) {
    console.error("❌ Refusing to seed a non-local database. MONGODB_URI must point at localhost/127.0.0.1.");
    console.error("   The seed script is for local development only and never runs against shared or production data.");
    process.exit(1);
  }

  // Enforce required seed passwords without any hardcoded defaults or predictable fallbacks
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  const organizerPassword = process.env.SEED_ORGANIZER_PASSWORD;
  const studentPassword = process.env.SEED_STUDENT_PASSWORD;

  const missingPasswords: string[] = [];
  if (!adminPassword || adminPassword.trim() === "") missingPasswords.push("SEED_ADMIN_PASSWORD");
  if (!organizerPassword || organizerPassword.trim() === "") missingPasswords.push("SEED_ORGANIZER_PASSWORD");
  if (!studentPassword || studentPassword.trim() === "") missingPasswords.push("SEED_STUDENT_PASSWORD");

  if (missingPasswords.length > 0 || !adminPassword || !organizerPassword || !studentPassword) {
    console.error("❌ Missing required seed password environment variable(s):");
    for (const v of missingPasswords) {
      console.error(`   - ${v}`);
    }
    console.error("\nPlease define these variables in your .env.local file before running 'npm run db:seed'.");
    console.error("Example: SEED_ADMIN_PASSWORD=your_secure_development_password_here");
    console.error("Never commit .env.local or real passwords to Git.");
    console.error("See .env.example and docs/DATABASE_SETUP.md for instructions.\n");
    process.exit(1);
    return;
  }

  // Enforce password strength minimum length
  if (adminPassword.length < 8 || organizerPassword.length < 8 || studentPassword.length < 8) {
    console.error("❌ Seed passwords must each be at least 8 characters long.");
    process.exit(1);
  }

  console.log("🌱 Starting NOTARI 2.0 development database seeding...");
  console.log(`🔌 Target MongoDB: ${MONGODB_URI.replace(/\/\/[^@]+@/, "//***:***@")}`);

  try {
    await mongoose.connect(MONGODB_URI, { bufferCommands: false });
    console.log("✅ Database connection established.");

    // Ensure all Mongoose unique and sparse indexes are explicitly synchronized in MongoDB
    await User.init();
    await OrganizerProfile.init();
    await OrganizerApplication.init();
    console.log("✅ Database unique & sparse indexes synchronized.");

    // Seed Config from environment (no hardcoded passwords)
    const adminConfig = {
      name: process.env.SEED_ADMIN_NAME || "Administrator",
      email: (process.env.SEED_ADMIN_EMAIL || "admin@notari.oau.edu.ng").toLowerCase().trim(),
      password: adminPassword,
    };

    const organizerConfig = {
      name: process.env.SEED_ORGANIZER_NAME || "OAU Tech Innovation Club",
      email: (process.env.SEED_ORGANIZER_EMAIL || "organizer@notari.oau.edu.ng").toLowerCase().trim(),
      password: organizerPassword,
      category: "Technology & Innovation",
      description: "Official campus student technology organization driving student innovation at OAU.",
    };

    const studentConfig = {
      name: process.env.SEED_STUDENT_NAME || "Adeola Johnson",
      email: (process.env.SEED_STUDENT_EMAIL || "student@notari.oau.edu.ng").toLowerCase().trim(),
      password: studentPassword,
      matricNumber: (process.env.SEED_STUDENT_MATRIC || "CSC/2021/042").toUpperCase().trim(),
      faculty: "Faculty of Technology",
      department: "Computer Science & Engineering",
    };

    const report = (label: string, email: string, created: boolean) =>
      console.log(
        created
          ? `${label} Created: ${email}`
          : `${label} Already exists, left unchanged (password and role not modified): ${email}`
      );

    // 1. Seed Admin Account (create-only; never overwrites an existing account)
    const admin = await insertIfMissing(User, { email: adminConfig.email }, {
      name: adminConfig.name,
      email: adminConfig.email,
      password: await bcrypt.hash(adminConfig.password, 12),
      role: USER_ROLES.ADMIN,
      isVerified: true,
      emailVerifiedAt: new Date(),
    });
    report("👤 [ADMIN]     ", adminConfig.email, admin.created);

    // 2. Seed Organizer Account & Profile (create-only)
    const organizer = await insertIfMissing(User, { email: organizerConfig.email }, {
      name: organizerConfig.name,
      email: organizerConfig.email,
      password: await bcrypt.hash(organizerConfig.password, 12),
      role: USER_ROLES.ORGANIZER,
      isVerified: true,
      emailVerifiedAt: new Date(),
    });
    report("🏢 [ORGANIZER] ", organizerConfig.email, organizer.created);
    const orgUser = await User.findOne({ email: organizerConfig.email }).select("_id email role").lean();
    if (!orgUser) throw new Error("Organizer seed account could not be read back.");

    await insertIfMissing(OrganizerProfile, { userId: orgUser._id }, {
        userId: orgUser._id,
        organizerType: APPLICANT_TYPES.ORGANIZATION,
        organizationName: organizerConfig.name,
        displayName: organizerConfig.name,
        category: organizerConfig.category,
        description: organizerConfig.description,
        contactEmail: orgUser.email,
        contactPhone: "+2348012345678",
        status: ORGANIZER_STATUS.APPROVED,
    });

    // 3. Seed Student Account (create-only)
    const student = await insertIfMissing(User, { email: studentConfig.email }, {
      name: studentConfig.name,
      email: studentConfig.email,
      password: await bcrypt.hash(studentConfig.password, 12),
      role: USER_ROLES.STUDENT,
      matricNumber: studentConfig.matricNumber,
      faculty: studentConfig.faculty,
      department: studentConfig.department,
      isVerified: true,
      emailVerifiedAt: new Date(),
    });
    report("🎓 [STUDENT]   ", studentConfig.email, student.created);

    console.log("\n🎉 Database seeding completed successfully!");
    console.log("ℹ️  Note: Credentials were read safely from environment variables and hashed before saving.");
  } catch (error) {
    console.error("❌ Database seeding error:", (error as Error)?.message || error);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
    console.log("🔌 Database connection closed.");
  }
}

runSeed();
