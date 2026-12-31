import { type NextRequest } from 'next/server';
import { handleExecutionDecision } from '@/lib/engine/executions';
import { createClient } from '@/lib/supabase/server';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  if (!token || !/^[0-9a-f-]{36}$/i.test(token)) {
    return Response.json({ error: 'Invalid execution token' }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (!userId) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const action = body.action === 'approve' ? 'approve' : body.action === 'skip' ? 'skip' : null;
  if (!action) {
    return Response.json({ error: 'Action must be "approve" or "skip".' }, { status: 400 });
  }

  try {
    const result = await handleExecutionDecision({
      publicToken: token,
      action,
      decisionSource: 'dashboard',
      expectedUserId: userId,
    });

    if (result.outcome === 'failed') {
      return Response.json({ error: result.message, result }, { status: 400 });
    }

    return Response.json({ result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Decision failed';
    return Response.json({ error: message }, { status: 500 });
  }
}
