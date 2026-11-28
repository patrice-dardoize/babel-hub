import { fromBase64Url, randomBytes, toBase64Url } from '../core/crypto.js';

export function isWebAuthnSupported() {
  return Boolean(
    window.isSecureContext &&
      navigator.credentials &&
      typeof navigator.credentials.create === 'function' &&
      typeof navigator.credentials.get === 'function' &&
      window.PublicKeyCredential
  );
}

/**
 * Registers a platform authenticator (Windows Hello on Windows 10+,
 * Fingerprint / Biometrics on Android).
 */
export async function registerBiometric(userLabel = 'glasslinks-user') {
  if (!isWebAuthnSupported()) {
    throw new Error('WebAuthn unavailable in this context');
  }

  const rpId = window.location.hostname || 'localhost';
  const userId = randomBytes(16);
  const challenge = randomBytes(32);

  const credential = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: 'GlassLinks',
        id: rpId
      },
      user: {
        id: userId,
        name: userLabel,
        displayName: userLabel
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 }, // ES256
        { type: 'public-key', alg: -257 } // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred'
      },
      timeout: 60000,
      attestation: 'none'
    }
  });

  if (!credential) {
    throw new Error('Credential creation canceled');
  }

  return toBase64Url(credential.rawId);
}

/**
 * Verifies user presence & identity via Windows Hello or Android Fingerprint.
 */
export async function verifyBiometric(storedCredId) {
  if (!isWebAuthnSupported()) {
    throw new Error('WebAuthn unavailable in this context');
  }

  const rpId = window.location.hostname || 'localhost';
  const challenge = randomBytes(32);

  const allowCredentials = storedCredId
    ? [
        {
          type: 'public-key',
          id: fromBase64Url(storedCredId),
          transports: ['internal']
        }
      ]
    : [];

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId,
      allowCredentials,
      userVerification: 'required',
      timeout: 60000
    }
  });

  return Boolean(assertion);
}

export function matchesExpectedEmail(actualEmail, expectedEmail) {
  const expected = String(expectedEmail || '').trim().toLowerCase();
  if (!expected) return true;
  const actual = String(actualEmail || '').trim().toLowerCase();
  return actual === expected;
}
