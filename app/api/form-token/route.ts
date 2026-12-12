import { NextRequest, NextResponse } from 'next/server';
import { clientIp, issueFormToken } from '@/lib/botProtection';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest) {
  return NextResponse.json(
    { token: issueFormToken(clientIp(req.headers)) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
