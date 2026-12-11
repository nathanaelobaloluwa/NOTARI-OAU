import { DefaultSession } from "next-auth";
import { UserRole } from "@/constants/roles";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: UserRole;
      isOrganizer?: boolean;
      sessionVersion?: number;
    } & DefaultSession["user"];
  }

  interface User {
    id?: string;
    role?: UserRole;
    isOrganizer?: boolean;
    sessionVersion?: number;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    role?: UserRole;
    isOrganizer?: boolean;
    sessionVersion?: number;
    /** Epoch ms when role/organizer claims were last read from MongoDB. */
    claimsCheckedAt?: number;
  }
}

