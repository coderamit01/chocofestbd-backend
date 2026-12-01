import { createSign } from "node:crypto";
import { AppError } from "../helpers/AppError";

type ServiceAccountKey = { client_email: string; private_key: string; token_uri?: string };

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const tokens = new Map<string, { token: string; expiresAt: number }>();

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** Gets an OAuth access token for a Google service account (JWT bearer flow), cached until shortly before it expires. */
export const getGoogleAccessToken = async (key: Record<string, unknown>, scopes: string[]) => {
    const { client_email: email, private_key: privateKey, token_uri: tokenUri = TOKEN_URL } = key as ServiceAccountKey;
    const cacheKey = `${email}|${scopes.join(" ")}`;
    const cached = tokens.get(cacheKey);

    if (cached && cached.expiresAt > Date.now() + 60_000) {
        return cached.token;
    }

    const now = Math.floor(Date.now() / 1000);
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = base64url(JSON.stringify({ iss: email, scope: scopes.join(" "), aud: tokenUri, iat: now, exp: now + 3600 }));
    const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(privateKey).toString("base64url");

    const response = await fetch(tokenUri, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: `${header}.${claims}.${signature}`,
        }),
    });
    const body = (await response.json().catch(() => null)) as { access_token?: string; expires_in?: number; error_description?: string } | null;

    if (!response.ok || !body?.access_token) {
        throw new AppError(`Google rejected the service account key: ${body?.error_description ?? response.statusText}`, 502);
    }

    tokens.set(cacheKey, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 });

    return body.access_token;
};
