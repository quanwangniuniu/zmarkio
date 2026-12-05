const { createHmac } = require('crypto');

// Compute the authenticator-app code for a base32 secret, so E2E tests and the
// Lighthouse login can complete MFA without a phone. Same algorithm as pyotp on
// the backend (RFC 6238: HMAC-SHA1, 30-second steps, 6 digits).

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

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
 * @param {number} [timeMs]
 * @param {number} [digits]
 * @returns {string}
 */
function totp(secret, timeMs = Date.now(), digits = 6) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(timeMs / 1000 / 30)));
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

module.exports = { totp };
