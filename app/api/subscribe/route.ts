import { NextRequest, NextResponse } from 'next/server';
import { isOnWaitlist, sendConfirmationEmail } from '@/lib/resend';
import { createConfirmLink } from '@/lib/confirmation';
import {
  checkFormToken,
  checkRateLimit,
  clientIp,
  emailDomainCanReceiveMail,
  markFormTokenUsed,
} from '@/lib/botProtection';
import { turnstileEnabled, verifyTurnstile } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PENDING_MESSAGE =
  'Poslali jsme ti potvrzovací e-mail. Klikni na odkaz v něm a jsi na seznamu. Nevidíš ho? Mrkni do spamu.';

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Neplatný požadavek.' }, { status: 400 });
  }

  // Trap field: invisible to people, filled by form bots. Answer exactly like
  // a real signup so the bot learns nothing — but save and send nothing.
  if (typeof body.extra_note === 'string' && body.extra_note.trim() !== '') {
    console.warn('[subscribe] blocked: trap field filled');
    return NextResponse.json({ success: true, pending: true, message: PENDING_MESSAGE });
  }

  const email = body.email;
  if (!email || typeof email !== 'string' || !email.trim()) {
    return NextResponse.json({ error: 'E-mail je povinný.' }, { status: 400 });
  }

  const normalized = email.trim().toLowerCase();

  if (!EMAIL_RE.test(normalized)) {
    return NextResponse.json({ error: 'Zadejte platnou e-mailovou adresu.' }, { status: 422 });
  }

  // Signed token from a real page load on this IP, a few seconds old, unused.
  // The form fetches a fresh token and retries once on 428, so people with a
  // stale or missing token never see this.
  const ip = clientIp(req.headers);
  const tokenCheck = checkFormToken(body.token, ip);
  if (tokenCheck !== 'ok') {
    console.warn(`[subscribe] blocked: token ${tokenCheck}`);
    return NextResponse.json(
      { retry: true, error: 'Něco se pokazilo. Zkuste to prosím znovu.' },
      { status: 428 },
    );
  }

  // Cloudflare Turnstile (when configured): stops bots that drive a real browser.
  if (turnstileEnabled()) {
    const human = await verifyTurnstile(body.turnstileToken, ip);
    if (human === 'failed') {
      console.warn('[subscribe] blocked: turnstile');
      return NextResponse.json(
        { error: 'Ověření, že nejste robot, se nezdařilo. Obnovte prosím stránku a zkuste to znovu.' },
        { status: 403 },
      );
    }
    if (human === 'unavailable') {
      console.error('[subscribe] turnstile unavailable — signup allowed through');
    }
  }

  const rate = checkRateLimit(ip);
  if (rate !== 'ok') {
    console.warn(`[subscribe] blocked: rate limit (${rate})`);
    return NextResponse.json(
      {
        error:
          rate === 'ip'
            ? 'Příliš mnoho pokusů. Zkuste to prosím za pár minut.'
            : 'Teď je tu velký nával. Zkuste to prosím za minutu.',
      },
      { status: 429 },
    );
  }

  // Domains that can't receive email are fake (and would bounce our email).
  if (!(await emailDomainCanReceiveMail(normalized))) {
    console.warn('[subscribe] blocked: domain cannot receive mail');
    return NextResponse.json(
      { error: 'Tahle e-mailová adresa neexistuje. Zkontrolujte ji prosím.' },
      { status: 422 },
    );
  }

  try {
    if (await isOnWaitlist(normalized)) {
      markFormTokenUsed(body.token as string);
      return NextResponse.json({
        success: true,
        alreadyExists: true,
        message: 'Na seznamu už jsi. Díky! 🌿',
      });
    }

    // Double opt-in: nothing is added to the list until the owner of the
    // address clicks the link (see /api/confirm).
    await sendConfirmationEmail(normalized, createConfirmLink(req.nextUrl.origin, normalized));
    markFormTokenUsed(body.token as string);
    return NextResponse.json({ success: true, pending: true, message: PENDING_MESSAGE });
  } catch (err) {
    console.error('[subscribe] error:', err);
    return NextResponse.json(
      { error: 'Nepodařilo se odeslat potvrzovací e-mail. Zkuste to prosím za chvíli znovu.' },
      { status: 500 },
    );
  }
}
