import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { serverErrors } from './metrics.js';

/**
 * Small HTTP helpers. Everything goes through the GATEWAY (API_URL), like a real frontend.
 * Every request is tagged with a short name (no ids in tags: they'd explode the metric series).
 */
export const API = __ENV.API_URL || 'http://localhost:3000/api';
export const PASSWORD = __ENV.LOAD_PASSWORD || 'Load-test-password-1';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** Tokens per user email, per VU (each VU logs in as the users it plays). */
const sessions = {};

/** Log in (or reuse the token; refresh 2 min before the 15 min expiry, exercising rotation). */
export function token(email) {
  const s = sessions[email];
  const now = Date.now();
  if (s && s.expiresAt - now > 120_000) return s.access;
  let res;
  if (s) {
    // the refresh token is an httpOnly cookie; k6's jar won't send a Secure cookie over http, so send it by hand
    res = http.post(`${API}/identity/auth/refresh`, null, {
      headers: { Cookie: `refresh_token=${s.refresh}` },
      tags: { name: 'auth_refresh' },
    });
  }
  if (!res || res.status !== 200) {
    res = http.post(`${API}/identity/auth/login`, JSON.stringify({ email, password: PASSWORD }), {
      headers: JSON_HEADERS,
      tags: { name: 'auth_login' },
    });
  }
  if (!check(res, { 'login ok': (r) => r.status === 200 })) fail(`login failed for ${email}: ${res.status}`);
  const body = res.json();
  sessions[email] = {
    access: body.accessToken,
    refresh: res.cookies.refresh_token[0].value,
    expiresAt: now + body.accessTokenExpiresIn * 1000,
  };
  return body.accessToken;
}

function params(email, name, extra = {}) {
  return {
    headers: { ...JSON_HEADERS, Authorization: `Bearer ${token(email)}` },
    tags: { name, ...(extra.tags || {}) },
    ...(extra.expected ? { responseCallback: http.expectedStatuses(...extra.expected) } : {}),
  };
}

/** 5xx = a real failure (409/422 are business answers, counted per scenario). */
const track = (res) => {
  serverErrors.add(res.status >= 500 || res.status === 0);
  return res;
};

export const get = (email, path, name, extra) => track(http.get(`${API}${path}`, params(email, name, extra)));
export const post = (email, path, body, name, extra) =>
  track(http.post(`${API}${path}`, JSON.stringify(body ?? {}), params(email, name, extra)));
export const patch = (email, path, body, name, extra) =>
  track(http.patch(`${API}${path}`, JSON.stringify(body ?? {}), params(email, name, extra)));

/** Error code of a JSON error response ('' if none). */
export const errorCode = (res) => {
  try {
    return res.json('error') || '';
  } catch {
    return '';
  }
};

/**
 * Other services learn about a new visit from a Kafka event, so for a moment right after
 * encounter_start they answer 409 "visit not open" (a real frontend shows "retry in a few
 * seconds"). Retry only that case, up to ~5 s; any other answer is returned as is.
 */
export function retryWhileNotCopied(send, notCopied) {
  let res = send();
  for (let i = 0; i < 10 && res.status === 409 && notCopied(res); i++) {
    sleep(0.5);
    res = send();
  }
  return res;
}

/** Status check that records the endpoint name in the failure message. */
export function ok(res, label, statuses = [200, 201]) {
  return check(res, { [`${label}: ${statuses.join('/')}`]: (r) => statuses.includes(r.status) });
}

export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const chance = (p) => Math.random() < p;
/** Random UUID v4 (local: the test needs no internet). Only for idempotency keys. */
export const newId = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

/** A valid Croatian OIB (check digit ISO 7064 MOD 11,10) from a random 10-digit base. */
export function randomOib() {
  let base = '';
  for (let i = 0; i < 10; i++) base += Math.floor(Math.random() * 10);
  let a = 10;
  for (const d of base) {
    a = (a + Number(d)) % 10;
    if (a === 0) a = 10;
    a = (a * 2) % 11;
  }
  return base + ((11 - a) % 10);
}
