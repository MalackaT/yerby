import { NextRequest, NextResponse } from 'next/server';
import { verifyConfirmLink } from '@/lib/confirmation';
import { addSubscriber, invalidateSubscriberCount, sendWelcomeEmail } from '@/lib/resend';

export const dynamic = 'force-dynamic';
// GET route: without this, Next caches the Resend SDK's fetches (e.g. the
// "already on the list?" lookup) and would answer from stale data.
export const fetchCache = 'force-no-store';

// The link in the confirmation email lands here; only now does the address
// join the waitlist. Always redirects home, where the form shows the outcome.
export async function GET(req: NextRequest) {
  const home = (outcome: string) =>
    NextResponse.redirect(new URL(`/?${outcome}`, req.nextUrl.origin), 303);

  const email = verifyConfirmLink(req.nextUrl.searchParams);
  if (!email) return home('potvrzeni=neplatne');

  try {
    const result = await addSubscriber(email);
    if (!result.success) {
      console.error('[confirm] could not add contact:', result.error);
      return home('potvrzeni=chyba');
    }
    if (!result.alreadyExists) {
      invalidateSubscriberCount();
      try {
        await sendWelcomeEmail(email);
      } catch (mailErr) {
        console.error('[confirm] welcome email failed:', mailErr);
      }
    }
    return home('potvrzeno=1');
  } catch (err) {
    console.error('[confirm] error:', err);
    return home('potvrzeni=chyba');
  }
}
