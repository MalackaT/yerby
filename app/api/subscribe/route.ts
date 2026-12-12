import { NextRequest, NextResponse } from 'next/server';
import { addSubscriber, sendWelcomeEmail } from '@/lib/resend';
import {
  checkFormToken,
  checkRateLimit,
  clientIp,
  emailDomainCanReceiveMail,
  markFormTokenUsed,
} from '@/lib/botProtection';

export const dynamic = 'force-dynamic';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUCCESS_MESSAGE = 'Jsi na seznamu. Sleduj nás!';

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
    return NextResponse.json({ success: true, alreadyExists: false, message: SUCCESS_MESSAGE });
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

  // Domains that can't receive email are fake (and would bounce the welcome email).
  if (!(await emailDomainCanReceiveMail(normalized))) {
    console.warn('[subscribe] blocked: domain cannot receive mail');
    return NextResponse.json(
      { error: 'Tahle e-mailová adresa neexistuje. Zkontrolujte ji prosím.' },
      { status: 422 },
    );
  }

  try {
    const result = await addSubscriber(normalized);

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }

    markFormTokenUsed(body.token as string);

    // Only email — and only count — brand-new subscribers.
    if (!result.alreadyExists) {
      try {
        await sendWelcomeEmail(normalized);
      } catch (mailErr) {
        console.error('[subscribe] welcome email failed:', mailErr);
      }
    }

    return NextResponse.json({
      success: true,
      alreadyExists: result.alreadyExists,
      message: result.alreadyExists ? 'Na seznamu už jsi. Díky! 🌿' : SUCCESS_MESSAGE,
    });
  } catch (err) {
    console.error('[subscribe] error:', err);
    return NextResponse.json({ error: 'Něco se pokazilo. Zkuste to prosím znovu.' }, { status: 500 });
  }
}
