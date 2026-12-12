import { NextResponse } from 'next/server';
import { getCachedSubscriberCount } from '@/lib/resend';

export const dynamic = 'force-dynamic';
// The Resend SDK uses global fetch, which Next would otherwise cache in the
// Data Cache for GET route handlers — freezing the count at its first value.
export const fetchCache = 'force-no-store';

// No CDN caching (no-store): a shared edge cache would serve the same stale
// number to every device for its whole lifetime.
export async function GET() {
  return NextResponse.json(
    { count: await getCachedSubscriberCount() },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
