#!/usr/bin/env node
/**
 * Offline YOINK license keygen (Ed25519).
 *
 * Requires the private key file (never ship this):
 *   scripts/keys/yoink-license-private.pem
 *
 * Usage:
 *   npm run license:keygen -- ABCD-EFGH-IJKL-MNOP
 *   node scripts/license-keygen.cjs ABCD-EFGH-IJKL-MNOP
 *
 * Copy the private key + this script to any machine to issue keys.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  LICENSE_DAYS,
  normalizeCode,
  ymdFromDate,
  buildPayload,
  b64url,
  verifyLicenseKey,
} = require('../electron/license.cjs');

const privatePath = path.join(__dirname, 'keys', 'yoink-license-private.pem');

function generateLicenseKey(installCode, privateKeyPem, fromDate = new Date()) {
  const installNorm = normalizeCode(installCode);
  if (installNorm.length < 12) throw new Error('Install code too short');
  const expiry = new Date(fromDate);
  expiry.setHours(12, 0, 0, 0);
  expiry.setDate(expiry.getDate() + LICENSE_DAYS);
  const expiryYmd = ymdFromDate(expiry);
  const payload = buildPayload(installNorm, expiryYmd);
  const keyObject = crypto.createPrivateKey(privateKeyPem);
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), keyObject);
  const key = `Y1.${b64url(payload)}.${b64url(sig)}`;
  return { key, expiry, expiryYmd, payload };
}

function main() {
  const installArg = process.argv[2];
  if (!installArg) {
    console.error('Usage: npm run license:keygen -- <INSTALL-CODE>');
    process.exit(1);
  }
  if (!fs.existsSync(privatePath)) {
    console.error('Missing private key:', privatePath);
    console.error('Keep a backup of scripts/keys/yoink-license-private.pem — never commit it.');
    process.exit(1);
  }
  const privateKeyPem = fs.readFileSync(privatePath, 'utf8');
  const result = generateLicenseKey(installArg, privateKeyPem);
  const check = verifyLicenseKey(installArg, result.key);
  if (!check.ok) {
    console.error('Self-check failed:', check.error);
    process.exit(1);
  }
  console.log('');
  console.log('Install :', normalizeCode(installArg));
  console.log(
    'Expires :',
    result.expiry.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }),
  );
  console.log('');
  console.log('Security key (paste into YOINK → About):');
  console.log(result.key);
  console.log('');
}

main();
