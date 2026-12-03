import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  const appTitle = process.env.APP_TITLE || process.env.NEXT_PUBLIC_APP_TITLE || 'DockWatch';
  const rawMins = parseInt(process.env.SESSION_IDLE_TIMEOUT_MINUTES || '10', 10);
  const idleTimeoutMinutes = !isNaN(rawMins) && rawMins > 0 ? rawMins : 10;
  return NextResponse.json(
    {
      appTitle,
      idleTimeoutMinutes,
      idleTimeoutSeconds: idleTimeoutMinutes * 60,
    },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0',
      },
    }
  );
}
