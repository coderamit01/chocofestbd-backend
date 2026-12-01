import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { envVars } from "../config/env";

const ALGORITHM = "aes-256-gcm";
const KEY = scryptSync(envVars.BETTER_AUTH_SECRET, "chocofest:secret-box", 32);

/** Encrypts a secret for storage in the database. Output: iv.tag.data, base64url. */
export const encryptSecret = (plain: string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, KEY, iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);

    return [iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url")).join(".");
};

export const decryptSecret = (sealed: string) => {
    const [iv, tag, data] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));

    if (!iv || !tag || !data) {
        throw new Error("Encrypted secret is malformed");
    }

    const decipher = createDecipheriv(ALGORITHM, KEY, iv);
    decipher.setAuthTag(tag);

    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
};
