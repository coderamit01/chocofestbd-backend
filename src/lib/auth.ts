import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError } from "better-auth/api";
import { prisma } from "./prisma";
import { UserRole } from "../generated/prisma/enums";
import { envVars } from "../config/env";

const isProduction = envVars.NODE_ENV === "production";
const cookieDomain = new URL(envVars.APP_URL).hostname.replace(/^www\./, "");
const googleClient =
  envVars.GOOGLE_CLIENT_ID && envVars.GOOGLE_CLIENT_SECRET
    ? { clientId: envVars.GOOGLE_CLIENT_ID, clientSecret: envVars.GOOGLE_CLIENT_SECRET }
    : null;

export const auth = betterAuth({
  baseURL: envVars.BETTER_AUTH_URL,
  trustedOrigins: [envVars.APP_URL],
  advanced: {
    useSecureCookies: isProduction,
    crossSubDomainCookies: {
      enabled: isProduction,
      domain: cookieDomain,
    },
  },
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  emailAndPassword: { enabled: true },
  socialProviders: googleClient ? { google: { ...googleClient, prompt: "select_account" } } : {},
  account: {
    accountLinking: { enabled: true, trustedProviders: ["google"] },
  },
  user: {
    additionalFields: {
      role: {
        type: Object.values(UserRole),
        required: false,
        input: false,
      },
      phone: {
        type: "string",
        required: false,
      },
      isBanned: {
        type: "boolean",
        input: false
      },
      points: {
        type: "number",
        required: false,
        input: false,
      },
    },
  },
  databaseHooks: {
    account: {
      create: {
        before: async (account) => {
          if (account.providerId === "credential") return;
          const user = await prisma.user.findUnique({ where: { id: account.userId }, select: { role: true } });
          if (user && user.role !== UserRole.CUSTOMER) {
            throw new APIError("FORBIDDEN", { message: "Staff accounts sign in on the admin login page." });
          }
        },
      },
    },
    session: {
      create: {
        before: async (session) => {
          const user = await prisma.user.findUnique({
            where: { id: session.userId },
            select: { isBanned: true, deletedAt: true },
          });

          if (!user || user.deletedAt) {
            throw new APIError("FORBIDDEN", { message: "This account no longer exists" });
          }
          if (user.isBanned) {
            throw new APIError("FORBIDDEN", { message: "Your account has been suspended" });
          }
        },
      },
    },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
    customRules: {
      "/sign-up/email": {
        window: 3600,
        max: 5
      },
      "/sign-in/email": {
        window: 60,
        max: 5
      },
      "/get-session": false,
    }
  }
});
