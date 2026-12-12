import { createHmac, timingSafeEqual } from 'node:crypto';
import { Resolver } from 'node:dns/promises';

/*
 * Invisible bot protection for the waitlist form. Every layer is designed to
 * fail open for real people: when in doubt, let the signup through.
 * State is in memory, i.e. per server instance — a best-effort shield, not
 * a durable one.
 */

export function clientIp(headers: Headers): string {
  return (
    headers.get('x-real-ip') ??
    headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}

/* ---------------------------------------------------------------------------
 * Signed form token: the form fetches one on page load. A signup is accepted
 * only with a token issued to the same IP, at least FORM_TOKEN_MIN_AGE_MS
 * earlier (people need a few seconds; scripts post instantly), and not
 * already used for a successful signup.
 * ------------------------------------------------------------------------- */

export const FORM_TOKEN_MIN_AGE_MS = 3_000;
const FORM_TOKEN_MAX_AGE_MS = 6 * 60 * 60_000;

// Keyed off an existing server-only secret, so no extra env var is needed.
function sign(payload: string): string {
  const secret = `yerby-form-token:${process.env.RESEND_API_KEY ?? 'dev'}`;
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function issueFormToken(ip: string, now = Date.now()): string {
  const ts = String(now);
  return `${ts}.${sign(`${ts}|${ip}`)}`;
}

export type TokenCheck = 'ok' | 'too_fast' | 'invalid';

const usedTokens = new Map<string, number>(); // signature -> expiry time

export function checkFormToken(token: unknown, ip: string, now = Date.now()): TokenCheck {
  if (typeof token !== 'string') return 'invalid';
  const [ts, sig, extra] = token.split('.');
  if (extra !== undefined || !sig || !/^\d{12,14}$/.test(ts ?? '')) return 'invalid';

  const expected = Buffer.from(sign(`${ts}|${ip}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return 'invalid';
  if (usedTokens.has(sig)) return 'invalid';

  const age = now - Number(ts);
  if (age > FORM_TOKEN_MAX_AGE_MS) return 'invalid';
  if (age < FORM_TOKEN_MIN_AGE_MS) return 'too_fast';
  return 'ok';
}

export function markFormTokenUsed(token: string, now = Date.now()): void {
  usedTokens.forEach((expiry, used) => {
    if (expiry < now) usedTokens.delete(used);
  });
  const sig = token.split('.')[1];
  if (sig) usedTokens.set(sig, now + FORM_TOKEN_MAX_AGE_MS);
}

/* ---------------------------------------------------------------------------
 * Rate limits: per IP, plus an overall cap against floods from many IPs.
 * Generous next to real traffic, so shared IPs (mobile carriers, offices)
 * aren't caught.
 * ------------------------------------------------------------------------- */

const IP_LIMIT = 5;
const IP_WINDOW_MS = 10 * 60_000;
const GLOBAL_LIMIT = 15;
const GLOBAL_WINDOW_MS = 60_000;

const ipHits = new Map<string, number[]>();
let globalHits: number[] = [];

export type RateCheck = 'ok' | 'ip' | 'global';

export function checkRateLimit(ip: string, now = Date.now()): RateCheck {
  globalHits = globalHits.filter((t) => now - t < GLOBAL_WINDOW_MS);
  const recent = (ipHits.get(ip) ?? []).filter((t) => now - t < IP_WINDOW_MS);

  if (recent.length >= IP_LIMIT) {
    ipHits.set(ip, recent);
    return 'ip';
  }
  if (globalHits.length >= GLOBAL_LIMIT) return 'global';

  recent.push(now);
  ipHits.set(ip, recent);
  globalHits.push(now);

  if (ipHits.size > 10_000) {
    ipHits.forEach((hits, key) => {
      if (!hits.some((t) => now - t < IP_WINDOW_MS)) ipHits.delete(key);
    });
  }
  return 'ok';
}

/* ---------------------------------------------------------------------------
 * Email domain check: reject only when DNS proves the domain can't receive
 * mail — it doesn't exist, or publishes a "null MX" (RFC 7505). Anything
 * uncertain (no MX but maybe A records, timeouts, a resolver that isn't
 * working) lets the address through.
 * ------------------------------------------------------------------------- */

type MxRecord = { exchange: string; priority: number };
export type MxResolver = (domain: string) => Promise<MxRecord[]>;

const resolver = new Resolver({ timeout: 2_500, tries: 1 });
const defaultResolveMx: MxResolver = (domain) => resolver.resolveMx(domain);

const goodDomains = new Map<string, number>(); // domain -> time verified
const GOOD_DOMAIN_TTL_MS = 60 * 60_000;
let dnsProbe: { healthy: boolean; at: number } | null = null;

// A "domain doesn't exist" answer is only trusted while a well-known domain
// resolves; otherwise DNS itself is broken and we must not block anyone.
async function dnsIsHealthy(resolveMx: MxResolver, now: number): Promise<boolean> {
  if (dnsProbe && now - dnsProbe.at < 10 * 60_000) return dnsProbe.healthy;
  let healthy = false;
  try {
    healthy = (await resolveMx('gmail.com')).length > 0;
  } catch {
    healthy = false;
  }
  dnsProbe = { healthy, at: now };
  return healthy;
}

export async function emailDomainCanReceiveMail(
  email: string,
  resolveMx: MxResolver = defaultResolveMx,
  now = Date.now(),
): Promise<boolean> {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  const verifiedAt = goodDomains.get(domain);
  if (verifiedAt !== undefined && now - verifiedAt < GOOD_DOMAIN_TTL_MS) return true;

  try {
    const mx = await resolveMx(domain);
    const nullMx = mx.length === 1 && (mx[0].exchange === '' || mx[0].exchange === '.');
    // Only confirmed mail domains are cached — never a rejection or a
    // fail-open guess, so a transient DNS glitch can't lock out a provider.
    if (!nullMx && mx.length > 0) {
      if (goodDomains.size > 5_000) goodDomains.clear();
      goodDomains.set(domain, now);
    }
    return !nullMx;
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOTFOUND') {
      return !(await dnsIsHealthy(resolveMx, now));
    }
    return true;
  }
}
