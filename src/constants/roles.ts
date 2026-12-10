export const USER_ROLES = {
  STUDENT: "student",
  ORGANIZER: "organizer",
  ADMIN: "admin",
  SUPERADMIN: "superadmin",
} as const;

export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES];

export const ROLE_LABELS: Record<UserRole, string> = {
  [USER_ROLES.STUDENT]: "Student",
  [USER_ROLES.ORGANIZER]: "Event Organizer",
  [USER_ROLES.ADMIN]: "Administrator",
  [USER_ROLES.SUPERADMIN]: "Super Administrator",
};

/**
 * True for any role with administrative privileges (Admin Portal access).
 * Superadmin inherits every Admin capability.
 */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === USER_ROLES.ADMIN || role === USER_ROLES.SUPERADMIN;
}

/** True only for the Superadmin role (Superadmin Console + Superadmin-only areas). */
export function isSuperadminRole(role: string | null | undefined): boolean {
  return role === USER_ROLES.SUPERADMIN;
}

/** Dashboard home for a given role. */
export function dashboardPathForRole(role: string | null | undefined, isOrganizer = false): string {
  if (role === USER_ROLES.SUPERADMIN) return "/superadmin";
  if (role === USER_ROLES.ADMIN) return "/admin";
  if (role === USER_ROLES.ORGANIZER || isOrganizer) return "/organizer";
  return "/student";
}

/**
 * Route prefixes restricted to Superadmin. Admins are redirected away from these
 * by middleware, and the matching API routes enforce the same rule server-side.
 */
export const SUPERADMIN_ONLY_PATH_PREFIXES = ["/superadmin", "/admin/financial", "/admin/users"] as const;

export function isSuperadminOnlyPath(pathname: string): boolean {
  return SUPERADMIN_ONLY_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/**
 * Login portals. Each portal only accepts the roles listed here; enforced
 * server-side in the Credentials provider, never trusted from the client alone.
 */
export const LOGIN_PORTALS = {
  MEMBER: "member",
  ADMIN: "admin",
  SUPERADMIN: "superadmin",
} as const;

export type LoginPortal = (typeof LOGIN_PORTALS)[keyof typeof LOGIN_PORTALS];

export const PORTAL_ALLOWED_ROLES: Record<LoginPortal, readonly UserRole[]> = {
  [LOGIN_PORTALS.MEMBER]: [USER_ROLES.STUDENT, USER_ROLES.ORGANIZER],
  [LOGIN_PORTALS.ADMIN]: [USER_ROLES.ADMIN],
  [LOGIN_PORTALS.SUPERADMIN]: [USER_ROLES.SUPERADMIN],
};

export function parseLoginPortal(value: unknown): LoginPortal {
  if (value === LOGIN_PORTALS.ADMIN || value === LOGIN_PORTALS.SUPERADMIN) return value;
  return LOGIN_PORTALS.MEMBER;
}

export const ORGANIZER_STATUS = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  SUSPENDED: "suspended",
} as const;

export type OrganizerStatus = (typeof ORGANIZER_STATUS)[keyof typeof ORGANIZER_STATUS];
