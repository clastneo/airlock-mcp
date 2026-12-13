import crypto from "node:crypto";

export function base64UrlEncode(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function randomToken(byteLength = 32) {
  return base64UrlEncode(crypto.randomBytes(byteLength));
}

export function randomId(prefix) {
  return `${prefix}_${base64UrlEncode(crypto.randomBytes(10))}`;
}

export function sha256Base64Url(input) {
  return base64UrlEncode(crypto.createHash("sha256").update(input, "utf8").digest());
}

export function timingSafeEqualStr(a, b) {
  const ab = Buffer.from(String(a ?? ""), "utf8");
  const bb = Buffer.from(String(b ?? ""), "utf8");
  const len = Math.max(ab.length, bb.length, 1);
  const ap = Buffer.alloc(len);
  const bp = Buffer.alloc(len);
  ab.copy(ap);
  bb.copy(bp);
  return crypto.timingSafeEqual(ap, bp) && ab.length === bb.length;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
