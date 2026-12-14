import type { NextAuthConfig } from "next-auth";
import {
  USER_ROLES,
  UserRole,
  dashboardPathForRole,
  isAdminRole,
  isSuperadminRole,
  isSuperadminOnlyPath,
} from "@/constants/roles";

export const authConfig: NextAuthConfig = {
  pages: {
    signIn: "/login",
    signOut: "/login",
    error: "/login",
    newUser: "/register",
  },
  callbacks: {
    authorized({ auth, request: { nextUrl } }) {
      const isLoggedIn = !!auth?.user;
      const pathname = nextUrl.pathname;
      const role = (auth?.user as { role?: string })?.role as UserRole | undefined;
      const isOrganizer = Boolean(
        (auth?.user as { isOrganizer?: boolean })?.isOrganizer || role === USER_ROLES.ORGANIZER
      );

      const home = dashboardPathForRole(role, isOrganizer);
      const loginPathFor = (path: string) => {
        const portal = path.startsWith("/superadmin")
          ? "/login/superadmin"
          : path.startsWith("/admin")
            ? "/login/admin"
            : "/login";
        const url = new URL(portal, nextUrl);
        url.searchParams.set("callbackUrl", path);
        return Response.redirect(url);
      };

      // 1. Student routes protection: Only student role
      if (pathname.startsWith("/student")) {
        if (!isLoggedIn) return false;
        if (role !== USER_ROLES.STUDENT) {
          return Response.redirect(new URL(home, nextUrl));
        }
        return true;
      }

      // 2. Organizer routes protection: dedicated organizer role or approved student organizer capability
      if (pathname.startsWith("/organizer")) {
        if (!isLoggedIn) return false;
        if (!isOrganizer || isAdminRole(role)) {
          if (role === USER_ROLES.STUDENT) {
            // Students without approved organizer access land on their dashboard,
            // which explains why (application status + apply link).
            return Response.redirect(new URL("/student?organizer=not-approved", nextUrl));
          }
          return Response.redirect(new URL(home, nextUrl));
        }
        // This flag is only a fast pre-check. The organizer layout and every
        // organizer API re-verify approval and suspension in MongoDB.
        return true;
      }

      // 3. Superadmin-only areas (/superadmin, /admin/financial, /admin/users): Superadmin role only
      if (isSuperadminOnlyPath(pathname)) {
        if (!isLoggedIn) return loginPathFor(pathname);
        if (!isSuperadminRole(role)) {
          return Response.redirect(new URL(home, nextUrl));
        }
        return true;
      }

      // 4. Admin Portal: Admin or Superadmin
      if (pathname.startsWith("/admin")) {
        if (!isLoggedIn) return loginPathFor(pathname);
        if (!isAdminRole(role)) {
          return Response.redirect(new URL(home, nextUrl));
        }
        return true;
      }

      // 5. Redirect logged-in users away from visitor-only & auth pages to their respective dashboards
      if (
        isLoggedIn &&
        (pathname === "/" ||
          pathname === "/about" ||
          pathname === "/register" ||
          pathname === "/login" ||
          pathname.startsWith("/login/"))
      ) {
        return Response.redirect(new URL(home, nextUrl));
      }

      return true;
    },
    async jwt({ token, user, trigger, session: updateData }) {
      if (user) {
        token.id = user.id;
        token.role = (user as { role?: string }).role || USER_ROLES.STUDENT;
        token.isOrganizer = Boolean((user as { isOrganizer?: boolean }).isOrganizer);
        token.sessionVersion = Number((user as { sessionVersion?: number }).sessionVersion || 0);
        token.picture = (user as { image?: string }).image || (user as { profilePhotoUrl?: string }).profilePhotoUrl;
      }
      if (trigger === "update" && updateData) {
        if (updateData.image !== undefined) {
          // Never store huge base64 data URIs directly in JWT cookie (prevents 4KB browser cookie overflow)
          if (typeof updateData.image === "string" && updateData.image.startsWith("data:")) {
            token.picture = `/api/user/profile-photo?v=${Date.now()}`;
          } else {
            token.picture = updateData.image;
          }
        }
        if (updateData.name) {
          token.name = updateData.name;
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (token && session.user) {
        session.user.id = (token.id as string) || (token.sub as string);
        (session.user as { role?: string }).role = (token.role as string) || USER_ROLES.STUDENT;
        (session.user as { isOrganizer?: boolean }).isOrganizer = Boolean(token.isOrganizer);
        (session.user as { sessionVersion?: number }).sessionVersion = Number(token.sessionVersion || 0);
        if (token.picture) {
          session.user.image = token.picture as string;
        } else if (token.picture === null) {
          session.user.image = undefined;
        }
      }
      return session;
    },
  },
  providers: [],
};
