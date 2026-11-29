import createDOMPurify, { type DOMPurify } from "dompurify";
import { JSDOM } from "jsdom";

let htmlPurifier: DOMPurify | undefined;

export const sanitizeHtml = (value: string) => {
    htmlPurifier ??= createDOMPurify(new JSDOM("").window);
    return htmlPurifier.sanitize(value, { USE_PROFILES: { html: true } });
};
