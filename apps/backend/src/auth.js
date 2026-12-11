import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scryptCb);

export const SESSION_COOKIE_NAME = 'obs_session';
export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_KEY_PREFIX = 'observability-dashboard-session-v1:';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

function sha256(value) {
  return createHash('sha256').update(String(value)).digest();
}

function safeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return timingSafeEqual(sha256(a), sha256(b));
}

function resolveSigningKey(dashboardPassword, sessionSecret) {
  if (typeof sessionSecret === 'string' && sessionSecret.trim().length > 0) {
    return sessionSecret;
  }
  if (typeof dashboardPassword !== 'string' || dashboardPassword.length === 0) {
    return null;
  }
  return createHmac('sha256', dashboardPassword).update(SESSION_KEY_PREFIX).digest('hex');
}

function signPayload(encodedPayload, signingKey) {
  return createHmac('sha256', signingKey).update(encodedPayload).digest('base64url');
}

/**
 * Hash an engineer password with Node's built-in scrypt and a 16-byte random salt.
 */
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password must be a non-empty string');
  }
  const saltHex = randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, saltHex, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltHex}$${Buffer.from(derived).toString('hex')}`;
}

/**
 * Verify a plaintext password against a stored scrypt hash in constant time.
 */
export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const expectedHex = parts[5];
  if (
    !Number.isSafeInteger(N) || N < 1024 ||
    !Number.isSafeInteger(r) || r < 1 ||
    !Number.isSafeInteger(p) || p < 1 ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    !/^[0-9a-f]+$/i.test(expectedHex) ||
    expectedHex.length % 2 !== 0
  ) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  try {
    const derived = await scryptAsync(password, saltHex, expectedBuf.length, { N, r, p });
    const derivedBuf = Buffer.from(derived);
    if (derivedBuf.length !== expectedBuf.length) {
      return false;
    }
    return timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Verify a supplied one-time setup token in constant time (fail-closed when unconfigured).
 */
export function verifySetupToken(supplied, expected) {
  if (typeof expected !== 'string' || expected.trim().length === 0) {
    return false;
  }
  if (typeof supplied !== 'string' || supplied.trim().length === 0) {
    return false;
  }
  return safeEqualText(supplied.trim(), expected.trim());
}

export function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) return cookies;

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

/**
 * Verify engineer login credentials against server-side config.
 * Fails closed when dashboardPassword is not configured.
 */
export function verifyEngineerCredentials(
  { username, password },
  { dashboardUsername = 'engineer', dashboardPassword } = {},
) {
  if (typeof dashboardPassword !== 'string' || dashboardPassword.length === 0) {
    return false;
  }
  if (typeof username !== 'string' || typeof password !== 'string') {
    return false;
  }
  const expectedUser = typeof dashboardUsername === 'string' && dashboardUsername.trim()
    ? dashboardUsername.trim()
    : 'engineer';
  return safeEqualText(username, expectedUser) && safeEqualText(password, dashboardPassword);
}

/**
 * Create an HMAC-SHA256 signed HttpOnly session cookie value and Set-Cookie header.
 */
export function createSessionCookie(
  username,
  { dashboardPassword, sessionSecret, secureCookie = false, ttlMs = DEFAULT_SESSION_TTL_MS, now = Date.now } = {},
) {
  const signingKey = resolveSigningKey(dashboardPassword, sessionSecret);
  if (!signingKey) {
    throw new Error('Dashboard authentication is not configured');
  }
  const exp = now() + ttlMs;
  const encodedPayload = Buffer.from(JSON.stringify({ u: username, exp }), 'utf8').toString('base64url');
  const signature = signPayload(encodedPayload, signingKey);
  const token = `${encodedPayload}.${signature}`;
  const maxAgeSeconds = Math.max(1, Math.floor(ttlMs / 1000));

  const attrs = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secureCookie) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearSessionCookie({ secureCookie = false } = {}) {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=0',
  ];
  if (secureCookie) attrs.push('Secure');
  return attrs.join('; ');
}

/**
 * Authenticate an incoming HTTP request using only the signed session cookie.
 * Explicitly ignores Authorization: Bearer tokens so collector ingest credentials
 * can never access engineer dashboard routes.
 */
export function authenticateEngineerRequest(
  req,
  { dashboardPassword, sessionSecret, now = Date.now } = {},
) {
  const signingKey = resolveSigningKey(dashboardPassword, sessionSecret);
  if (!signingKey) {
    return { authenticated: false, reason: 'not_configured' };
  }

  const cookies = parseCookies(req?.headers?.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (typeof token !== 'string' || !token.includes('.')) {
    return { authenticated: false, reason: 'missing_cookie' };
  }

  const dotIndex = token.indexOf('.');
  const encodedPayload = token.slice(0, dotIndex);
  const providedSig = token.slice(dotIndex + 1);
  if (!encodedPayload || !providedSig) {
    return { authenticated: false, reason: 'malformed_cookie' };
  }

  const expectedSig = signPayload(encodedPayload, signingKey);
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { authenticated: false, reason: 'invalid_signature' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { authenticated: false, reason: 'invalid_payload' };
  }

  if (
    !payload ||
    typeof payload.u !== 'string' ||
    !payload.u ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    payload.exp <= now()
  ) {
    return { authenticated: false, reason: 'expired_or_invalid' };
  }

  return { authenticated: true, username: payload.u, expiresAt: payload.exp };
}
