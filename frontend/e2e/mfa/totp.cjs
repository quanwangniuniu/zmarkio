const { createHmac } = require('crypto');

// Compute the authenticator-app code for a base32 secret, so E2E tests and the
// Lighthouse login can complete MFA without a phone. Same algorithm as pyotp on
// the backend (RFC 6238: HMAC-SHA1, 30-second steps, 6 digits).

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;

/** @param {string} secret */
function base32Decode(secret) {
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const char of secret.replace(/=+$/, '').toUpperCase()) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error(`Invalid base32 character: ${char}`);
    buffer = ((buffer << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * @param {string} secret
 * @param {number} step
 * @returns {string}
 */
function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(binary % 1_000_000).padStart(6, '0');
}

/**
 * A code for a step this process (or the one that started it) has not used yet. The backend
 * accepts each step once per device and allows one step of drift, so a second sign-in in the
 * same step uses the next step's code and only a third one waits.
 * @param {string} secret
 * @returns {Promise<string>}
 */
async function totp(secret) {
  const used = Number(process.env.E2E_TOTP_LAST_STEP ?? -1);
  const step = Math.max(Math.floor(Date.now() / STEP_MS), used + 1);
  // Kept in the environment so the Lighthouse child process continues from the parent's step.
  process.env.E2E_TOTP_LAST_STEP = String(step);
  const waitMs = (step - 1) * STEP_MS - Date.now();
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs + 1000));
  return codeAt(secret, step);
}

module.exports = { totp };
