import { createHmac, timingSafeEqual } from 'node:crypto';

/*
 * Double opt-in: a signup joins the waitlist only once its owner clicks the
 * link we email them, so fake addresses typed in by bots never make it onto
 * the list. Links are signed (no database needed) and expire.
 */

const LINK_TTL_MS = 7 * 24 * 60 * 60_000;

// Keyed off an existing server-only secret, so no extra env var is needed.
function sign(payload: string): string {
  const secret = `yerby-confirm:${process.env.RESEND_API_KEY ?? 'dev'}`;
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function createConfirmLink(origin: string, email: string, now = Date.now()): string {
  const expires = String(now + LINK_TTL_MS);
  const params = new URLSearchParams({
    e: Buffer.from(email).toString('base64url'),
    x: expires,
    s: sign(`${email}|${expires}`),
  });
  return `${origin}/api/confirm?${params}`;
}

/** The confirmed address, or null if the link is forged, altered or expired. */
export function verifyConfirmLink(params: URLSearchParams, now = Date.now()): string | null {
  const encoded = params.get('e');
  const expires = params.get('x');
  const sig = params.get('s');
  if (!encoded || !sig || !/^\d{12,14}$/.test(expires ?? '')) return null;

  const email = Buffer.from(encoded, 'base64url').toString('utf8');
  const expected = Buffer.from(sign(`${email}|${expires}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (Number(expires) < now) return null;
  return email;
}
