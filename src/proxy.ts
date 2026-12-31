import { type NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/proxy';

export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Exclude static assets and unauthenticated machine webhooks/schedules
     */
    '/((?!_next/static|_next/image|favicon.ico|api/telegram/webhook|api/schedules/|api/cron/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
