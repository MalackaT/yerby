/*
 * Cloudflare Turnstile: a free, mostly invisible check that the visitor is a
 * person (catches browser-automation bots that the invisible layers in
 * botProtection.ts can't). Activates only when both keys are set, so a
 * half-finished setup never locks real visitors out.
 */

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const TURNSTILE_ACTION = 'waitlist';

export function turnstileEnabled(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY && process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
}

// 'unavailable' = Cloudflare unreachable or our own config is wrong: callers
// let the signup through (the other layers still apply) rather than block people.
export type TurnstileResult = 'ok' | 'failed' | 'unavailable';

export async function verifyTurnstile(token: unknown, ip: string): Promise<TurnstileResult> {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return 'failed';

  const body = new URLSearchParams({
    secret: process.env.TURNSTILE_SECRET_KEY ?? '',
    response: token,
  });
  if (ip !== 'unknown') body.set('remoteip', ip);

  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return 'unavailable';

    const data = (await res.json()) as {
      success?: boolean;
      action?: string;
      'error-codes'?: string[];
    };
    const errors = data['error-codes'] ?? [];
    if (errors.some((e) => e === 'missing-input-secret' || e === 'invalid-input-secret')) {
      console.error('[turnstile] TURNSTILE_SECRET_KEY is missing or wrong — check the Vercel env var');
      return 'unavailable';
    }
    if (errors.includes('internal-error')) return 'unavailable';
    if (!data.success) return 'failed';
    if (data.action && data.action !== TURNSTILE_ACTION) return 'failed';
    return 'ok';
  } catch {
    return 'unavailable';
  }
}
