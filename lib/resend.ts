import { Resend } from 'resend';

// Lazily initialised so the module doesn't fail during `next build`
// when env vars are absent.
let _client: Resend | null = null;
function getClient() {
  if (!_client) _client = new Resend(process.env.RESEND_API_KEY ?? '');
  return _client;
}

export type SubscribeResult =
  | { success: true; alreadyExists: boolean }
  | { success: false; error: string };

// Since Resend's November 2025 "Global Contacts" change, contacts belong to the
// whole account and the former Audience is a Segment with the same ID. The
// waitlist is therefore the *segment* RESEND_AUDIENCE_ID — never count or
// dedupe against account-wide contacts, which include people not on it.

/**
 * Real waitlist size: the number of contacts in the waitlist segment.
 * Returns null when env vars are missing or the API call fails —
 * callers hide the counter in that case.
 */
export async function getSubscriberCount(): Promise<number | null> {
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_AUDIENCE_ID) {
    return null;
  }

  try {
    const segmentId = process.env.RESEND_AUDIENCE_ID;
    // Pages default to only 20 items, so a single call would plateau the
    // counter well before every email is counted. Page through the whole
    // segment, deduping by id so a repeated/stuck cursor can never overcount.
    const ids = new Set<string>();
    let after: string | undefined;

    for (let page = 0; page < 200; page++) {
      // GET /segments/{id}/contacts — members of the waitlist segment only.
      const { data, error } = await getClient().contacts.list({
        segmentId,
        limit: 100,
        ...(after ? { after } : {}),
      });

      if (error || !data || !Array.isArray(data.data)) {
        // First page failed → unknown; a later page failed → keep what we have.
        return page === 0 ? null : ids.size;
      }

      const seenBefore = ids.size;
      for (const contact of data.data) ids.add(contact.id);

      // Stop when the API says there's no more, the page was empty, or the
      // cursor stopped yielding new ids (guards against an infinite loop).
      if (!data.has_more || data.data.length === 0 || ids.size === seenBefore) {
        break;
      }

      after = data.data[data.data.length - 1].id;
    }

    return ids.size;
  } catch {
    return null;
  }
}

// Tiny in-memory cache so bursts of page loads don't hammer the Resend API.
// Cleared whenever someone joins, so a confirmation shows up right away.
const COUNT_TTL_MS = 5_000;
let countCache: { count: number | null; at: number } | null = null;

export async function getCachedSubscriberCount(): Promise<number | null> {
  if (!countCache || countCache.count === null || Date.now() - countCache.at > COUNT_TTL_MS) {
    countCache = { count: await getSubscriberCount(), at: Date.now() };
  }
  return countCache.count;
}

export function invalidateSubscriberCount(): void {
  countCache = null;
}

function requireConfig(): string {
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_AUDIENCE_ID) {
    throw new Error('RESEND_API_KEY and RESEND_AUDIENCE_ID must be set in .env.local');
  }
  return process.env.RESEND_AUDIENCE_ID;
}

/**
 * Whether the email is already in the waitlist segment — not merely an
 * existing contact somewhere in the account. A failed lookup (e.g. the email
 * isn't a contact yet) counts as "no".
 */
export async function isOnWaitlist(email: string): Promise<boolean> {
  const segmentId = requireConfig();
  try {
    const membership = await getClient().contacts.segments.list({ email, limit: 100 });
    return Boolean(!membership.error && membership.data?.data.some((s) => s.id === segmentId));
  } catch {
    return false;
  }
}

export async function addSubscriber(email: string): Promise<SubscribeResult> {
  const segmentId = requireConfig();
  const client = getClient();

  if (await isOnWaitlist(email)) {
    return { success: true, alreadyExists: true };
  }

  // Add to the waitlist (creates the contact if it doesn't exist yet).
  const created = await client.contacts.create({
    email,
    audienceId: segmentId,
    unsubscribed: false,
  });
  if (!created.error) {
    return { success: true, alreadyExists: false };
  }

  // The email is already a contact account-wide: make sure it's on the waitlist.
  if (/already\s*exist|duplicate/i.test(created.error.message)) {
    const added = await client.contacts.segments.add({ email, segmentId });
    if (!added.error) {
      return { success: true, alreadyExists: false };
    }
    if (/already/i.test(added.error.message)) {
      return { success: true, alreadyExists: true };
    }
    return { success: false, error: added.error.message };
  }

  return { success: false, error: created.error.message };
}

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export async function sendConfirmationEmail(email: string, confirmUrl: string): Promise<void> {
  const href = escapeAttr(confirmUrl);
  const { error } = await getClient().emails.send({
    from: 'Yerby <ahoj@drinkyerby.com>',
    to: email,
    subject: 'Potvrď svůj e-mail 🌿',
    html: `
  <div style="margin:0;padding:0;background-color:#f7f7f5;">
    <div style="max-width:520px;margin:0 auto;padding:48px 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">

      <div style="text-align:center;padding-bottom:36px;">
        <img src="https://drinkyerby.com/logo-wordmark.png" alt="Yerby" width="220" style="display:inline-block;height:auto;max-width:80%;" />
      </div>

      <div style="background-color:#ffffff;border-radius:20px;padding:40px 32px;text-align:center;">

        <h1 style="font-size:26px;font-weight:800;color:#2d3a2e;margin:0 0 16px;line-height:1.2;">
          Ještě jeden krok
        </h1>

        <p style="font-size:16px;line-height:1.65;color:#3d4a3e;margin:0 0 28px;">
          Klikni na tlačítko a potvrď svůj e-mail. Jakmile Yerby spustíme, ozveme se ti mezi prvními — i se slevou 20&nbsp;% na první objednávku.
        </p>

        <a href="${href}" style="display:inline-block;background-color:#598042;color:#ffffff;text-decoration:none;font-size:15px;font-weight:700;padding:14px 32px;border-radius:999px;">
          Potvrdit e-mail
        </a>

        <p style="font-size:13px;line-height:1.6;color:#9aa39b;margin:28px 0 0;">
          Odkaz platí 7 dní. Pokud jsi o nic nežádal(a), tento e-mail jednoduše ignoruj.
        </p>

      </div>

      <div style="text-align:center;padding:28px 24px 0;">
        <p style="font-size:13px;line-height:1.6;color:#9aa39b;margin:0;">
          — tým Yerby 🌿
        </p>
      </div>

    </div>
  </div>
    `,
  });
  if (error) throw new Error(`confirmation email failed: ${error.message}`);
}

export async function sendWelcomeEmail(email: string): Promise<void> {
  const { error } = await getClient().emails.send({
    from: 'Yerby <ahoj@drinkyerby.com>',
    to: email,
    subject: 'Jsi na seznamu 🌿',
    html: `
  <div style="margin:0;padding:0;background-color:#f7f7f5;">
    <div style="max-width:520px;margin:0 auto;padding:48px 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">

      <!-- Logo hlavička -->
      <div style="text-align:center;padding-bottom:36px;">
        <img src="https://drinkyerby.com/logo-wordmark.png" alt="Yerby" width="220" style="display:inline-block;height:auto;max-width:80%;" />
      </div>

      <!-- Hlavní karta -->
      <div style="background-color:#ffffff;border-radius:20px;padding:40px 32px;text-align:center;">

        <h1 style="font-size:26px;font-weight:800;color:#2d3a2e;margin:0 0 16px;line-height:1.2;">
          Jsi na seznamu. 🌿
        </h1>

        <p style="font-size:16px;line-height:1.65;color:#3d4a3e;margin:0 0 28px;">
          Jakmile budeme launchovat, ozveme se ti jako prvnímu — i s tvým slevovým kódem na první nákup.
        </p>

        <!-- Instagram CTA -->
        <a href="https://www.instagram.com/yerbycz/" style="display:inline-block;background-color:#598042;color:#ffffff;text-decoration:none;font-size:15px;font-weight:700;padding:14px 32px;border-radius:999px;">
          Sleduj nás na Instagramu →
        </a>

      </div>

      <!-- Patička -->
      <div style="text-align:center;padding:28px 24px 0;">
        <p style="font-size:13px;line-height:1.6;color:#9aa39b;margin:0;">
          — tým Yerby 🌿
        </p>
      </div>

    </div>
  </div>
    `,
  });
  if (error) throw new Error(`welcome email failed: ${error.message}`);
}
