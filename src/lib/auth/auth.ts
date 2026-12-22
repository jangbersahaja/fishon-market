import { authOptions } from "@/lib/auth/auth-options";
import type { NextAuthOptions } from "next-auth";
import { getServerSession, type DefaultSession } from "next-auth";

/**
 * Current session, or null when signed out. A session revoked by account
 * deletion (see session-guard.ts) is treated as signed out.
 */
export async function auth() {
  const session = await getServerSession(authOptions as NextAuthOptions);
  if (!session || (session as { revoked?: boolean }).revoked) return null;
  return session;
}

export type AppSession = DefaultSession & {
  user?: DefaultSession["user"] & {
    id?: string;
    role?: string;
    accountStatus?: string;
  };
};
