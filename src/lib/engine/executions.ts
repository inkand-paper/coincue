import { metric } from '@vercel/functions';
import { decryptSecret } from '@/lib/crypto/encryption';
import { executeBinanceMarketBuy, fetchLivePrice } from '@/lib/binance/client';
import { createWorkerClient } from '@/lib/supabase/server';
import {
  buildExecutionResultTelegramHtml,
  sendApprovalPromptTelegram,
  sendTelegramText,
  updateTelegramPromptAfterDecision,
} from '@/lib/telegram/bot';

export interface ClaimedAlarmExecution {
  execution_id: number;
  public_token: string;
  alarm_id: number;
  user_id: string;
  alarm_name: string;
  symbol: string;
  base_asset: string;
  quote_asset: string;
  trading_mode: 'demo' | 'live';
  amount_usdt: number | string;
  require_approval: boolean;
  approval_expiry_minutes: number;
  run_number: number;
  max_runs: number | null;
  expires_at: string | null;
  telegram_chat_id: string | null;
}

function getServerRpcSecret(): string {
  const secret = process.env.SERVER_RPC_SECRET;
  if (!secret) {
    throw new Error('SERVER_RPC_SECRET is not configured.');
  }
  return secret;
}

async function executeOrderAndFinalize(params: {
  executionId: number;
  userId: string;
  alarmName: string;
  symbol: string;
  baseAsset: string;
  tradingMode: 'demo' | 'live';
  amountUsdt: number;
  runNumber: number;
  maxRuns: number | null;
  telegramChatId: string | null;
  telegramMessageId: number | null;
  autoExecuted: boolean;
  source: 'telegram' | 'dashboard' | 'auto';
}): Promise<{
  status: 'completed' | 'failed';
  executedPrice?: number;
  executedQuantity?: number;
  orderId?: string;
  errorMessage?: string;
  alarmCompleted?: boolean;
}> {
  const startedAt = performance.now();
  const worker = createWorkerClient();
  const serverSecret = getServerRpcSecret();

  try {
    let executedPrice = 0;
    let executedQuantity = 0;
    let quoteSpent = params.amountUsdt;
    let orderId = '';

    if (params.tradingMode === 'demo') {
      const livePrice = await fetchLivePrice(params.symbol);
      executedPrice = livePrice;
      executedQuantity = params.amountUsdt / livePrice;
      quoteSpent = params.amountUsdt;
      orderId = `DEMO-${Date.now().toString(36).toUpperCase()}`;
    } else {
      const { data: creds, error: credErr } = await worker.rpc(
        'server_get_binance_credentials',
        {
          p_server_secret: serverSecret,
          p_user_id: params.userId,
        }
      );

      if (credErr || !creds || creds.length === 0) {
        throw new Error(
          'Live Binance API keys are not connected. Connect your Binance key in Settings or switch this alarm to Demo Wallet.'
        );
      }

      const apiKey = decryptSecret(creds[0].api_key_encrypted);
      const apiSecret = decryptSecret(creds[0].api_secret_encrypted);

      const fill = await executeBinanceMarketBuy(
        apiKey,
        apiSecret,
        params.symbol,
        params.amountUsdt
      );
      executedPrice = fill.avgFillPrice;
      executedQuantity = fill.executedQty;
      quoteSpent = fill.quoteSpentUsdt;
      orderId = fill.orderId;
    }

    const { data: finalized, error: finErr } = await worker.rpc(
      'server_finalize_execution',
      {
        p_server_secret: serverSecret,
        p_execution_id: params.executionId,
        p_succeeded: true,
        p_executed_price: executedPrice,
        p_executed_quantity: executedQuantity,
        p_actual_quote_spent: quoteSpent,
        p_exchange_order_id: orderId,
        p_error_message: null,
      }
    );

    if (finErr) {
      throw new Error(finErr.message);
    }

    const row = Array.isArray(finalized) ? finalized[0] : finalized;
    if (row?.final_status === 'failed') {
      throw new Error(row.final_error ?? 'Execution failed during settlement');
    }

    const alarmCompleted = Boolean(row?.alarm_completed);

    metric('coincue.executions.completed', 1, {
      mode: params.tradingMode,
      outcome: 'completed',
      source: params.source,
    });
    metric('coincue.executions.duration_ms', performance.now() - startedAt, {
      mode: params.tradingMode,
      outcome: 'completed',
    });

    if (params.telegramChatId) {
      const html = buildExecutionResultTelegramHtml({
        alarmName: params.alarmName,
        baseAsset: params.baseAsset,
        tradingMode: params.tradingMode,
        outcome: 'completed',
        amountUsdt: quoteSpent,
        executedPrice,
        executedQuantity,
        orderId,
        runNumber: params.runNumber,
        maxRuns: params.maxRuns,
        alarmCompleted,
        autoExecuted: params.autoExecuted,
      });

      if (params.telegramMessageId) {
        await updateTelegramPromptAfterDecision({
          chatId: params.telegramChatId,
          messageId: params.telegramMessageId,
          htmlText: html,
        });
      } else {
        await sendTelegramText(params.telegramChatId, html).catch(() => null);
      }
    }

    return {
      status: 'completed',
      executedPrice,
      executedQuantity,
      orderId,
      alarmCompleted,
    };
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : 'Unexpected order execution failure';

    await worker.rpc('server_finalize_execution', {
      p_server_secret: serverSecret,
      p_execution_id: params.executionId,
      p_succeeded: false,
      p_error_message: errorMessage,
    });

    metric('coincue.executions.completed', 1, {
      mode: params.tradingMode,
      outcome: 'failed',
      source: params.source,
    });
    metric('coincue.executions.duration_ms', performance.now() - startedAt, {
      mode: params.tradingMode,
      outcome: 'failed',
    });

    if (params.telegramChatId) {
      const html = buildExecutionResultTelegramHtml({
        alarmName: params.alarmName,
        baseAsset: params.baseAsset,
        tradingMode: params.tradingMode,
        outcome: 'failed',
        amountUsdt: params.amountUsdt,
        runNumber: params.runNumber,
        maxRuns: params.maxRuns,
        errorMessage,
      });

      if (params.telegramMessageId) {
        await updateTelegramPromptAfterDecision({
          chatId: params.telegramChatId,
          messageId: params.telegramMessageId,
          htmlText: html,
        });
      } else {
        await sendTelegramText(params.telegramChatId, html).catch(() => null);
      }
    }

    return {
      status: 'failed',
      errorMessage,
    };
  }
}

/**
 * Processes a newly claimed due alarm (either sending an Approve/Skip cue or auto-executing).
 */
export async function processClaimedAlarm(
  claimed: ClaimedAlarmExecution
): Promise<{
  executionId: number;
  publicToken: string;
  mode: 'approval_sent' | 'auto_executed';
  telegramNotified: boolean;
  quotedPrice?: number;
  executionStatus: string;
  errorMessage?: string;
}> {
  const worker = createWorkerClient();
  const serverSecret = getServerRpcSecret();
  const amountUsdt = Number(claimed.amount_usdt);

  metric('coincue.alarms.triggered', 1, {
    mode: claimed.trading_mode,
    approval_required: String(claimed.require_approval),
  });

  if (!claimed.require_approval) {
    const result = await executeOrderAndFinalize({
      executionId: claimed.execution_id,
      userId: claimed.user_id,
      alarmName: claimed.alarm_name,
      symbol: claimed.symbol,
      baseAsset: claimed.base_asset,
      tradingMode: claimed.trading_mode,
      amountUsdt,
      runNumber: claimed.run_number,
      maxRuns: claimed.max_runs,
      telegramChatId: claimed.telegram_chat_id,
      telegramMessageId: null,
      autoExecuted: true,
      source: 'auto',
    });

    return {
      executionId: claimed.execution_id,
      publicToken: claimed.public_token,
      mode: 'auto_executed',
      telegramNotified: Boolean(claimed.telegram_chat_id),
      quotedPrice: result.executedPrice,
      executionStatus: result.status,
      errorMessage: result.errorMessage,
    };
  }

  // Human-in-the-loop approval cue
  let livePrice = 0;
  try {
    livePrice = await fetchLivePrice(claimed.symbol);
  } catch {
    livePrice = 0;
  }

  let tgMsgId: number | null = null;
  if (claimed.telegram_chat_id && livePrice > 0) {
    try {
      tgMsgId = await sendApprovalPromptTelegram({
        chatId: claimed.telegram_chat_id,
        publicToken: claimed.public_token,
        alarmName: claimed.alarm_name,
        symbol: claimed.symbol,
        baseAsset: claimed.base_asset,
        tradingMode: claimed.trading_mode,
        amountUsdt,
        livePrice,
        runNumber: claimed.run_number,
        maxRuns: claimed.max_runs,
        expiryMinutes: claimed.approval_expiry_minutes,
      });
    } catch {
      tgMsgId = null;
    }
  }

  await worker.rpc('server_update_execution_quote', {
    p_server_secret: serverSecret,
    p_execution_id: claimed.execution_id,
    p_quoted_price: livePrice > 0 ? livePrice : null,
    p_telegram_chat_id: claimed.telegram_chat_id,
    p_telegram_message_id: tgMsgId,
  });

  return {
    executionId: claimed.execution_id,
    publicToken: claimed.public_token,
    mode: 'approval_sent',
    telegramNotified: tgMsgId !== null,
    quotedPrice: livePrice > 0 ? livePrice : undefined,
    executionStatus: 'awaiting_approval',
  };
}

/**
 * Handles a 1-tap Approve or Skip decision from Telegram or the Web Dashboard.
 * Protected against double-taps and expired quotes via atomic Postgres row locking.
 */
export async function handleExecutionDecision(params: {
  publicToken: string;
  action: 'approve' | 'skip';
  decisionSource: 'telegram' | 'dashboard';
  expectedUserId?: string;
  expectedTelegramChatId?: string;
}): Promise<{
  outcome:
    | 'completed'
    | 'skipped'
    | 'expired'
    | 'already_handled'
    | 'not_found'
    | 'failed';
  message: string;
  executedPrice?: number;
  executedQuantity?: number;
  orderId?: string;
}> {
  const worker = createWorkerClient();
  const serverSecret = getServerRpcSecret();

  const { data, error } = await worker.rpc('server_claim_execution_for_action', {
    p_server_secret: serverSecret,
    p_public_token: params.publicToken,
    p_action: params.action,
    p_decision_source: params.decisionSource,
    p_expected_user_id: params.expectedUserId ?? null,
    p_expected_telegram_chat_id: params.expectedTelegramChatId ?? null,
  });

  if (error) {
    throw new Error(error.message);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || row.claim_outcome === 'not_found') {
    return {
      outcome: 'not_found',
      message: 'Investment prompt was not found.',
    };
  }

  if (row.claim_outcome === 'already_handled') {
    return {
      outcome: 'already_handled',
      message: `This investment prompt was already ${row.current_status}.`,
    };
  }

  const amountUsdt = Number(row.amount_usdt);

  if (row.claim_outcome === 'expired') {
    if (row.telegram_chat_id && row.telegram_message_id) {
      const html = buildExecutionResultTelegramHtml({
        alarmName: row.alarm_name,
        baseAsset: row.base_asset,
        tradingMode: row.trading_mode,
        outcome: 'expired',
        amountUsdt,
        runNumber: row.run_number,
        maxRuns: row.max_runs_snapshot,
      });
      await updateTelegramPromptAfterDecision({
        chatId: row.telegram_chat_id,
        messageId: Number(row.telegram_message_id),
        htmlText: html,
      });
    }
    return {
      outcome: 'expired',
      message: 'This approval prompt expired to protect you from stale prices.',
    };
  }

  if (row.claim_outcome === 'skipped') {
    metric('coincue.executions.completed', 1, {
      mode: row.trading_mode,
      outcome: 'skipped',
      source: params.decisionSource,
    });

    if (row.telegram_chat_id && row.telegram_message_id) {
      const html = buildExecutionResultTelegramHtml({
        alarmName: row.alarm_name,
        baseAsset: row.base_asset,
        tradingMode: row.trading_mode,
        outcome: 'skipped',
        amountUsdt,
        runNumber: row.run_number,
        maxRuns: row.max_runs_snapshot,
      });
      await updateTelegramPromptAfterDecision({
        chatId: row.telegram_chat_id,
        messageId: Number(row.telegram_message_id),
        htmlText: html,
      });
    }
    return {
      outcome: 'skipped',
      message: `Skipped $${amountUsdt.toFixed(2)} ${row.base_asset} investment.`,
    };
  }

  // Claimed for execution -> place order now
  const execRes = await executeOrderAndFinalize({
    executionId: Number(row.execution_id),
    userId: row.user_id,
    alarmName: row.alarm_name,
    symbol: row.symbol,
    baseAsset: row.base_asset,
    tradingMode: row.trading_mode,
    amountUsdt,
    runNumber: row.run_number,
    maxRuns: row.max_runs_snapshot,
    telegramChatId: row.telegram_chat_id,
    telegramMessageId: row.telegram_message_id ? Number(row.telegram_message_id) : null,
    autoExecuted: false,
    source: params.decisionSource,
  });

  if (execRes.status === 'failed') {
    return {
      outcome: 'failed',
      message: execRes.errorMessage ?? 'Order execution failed.',
    };
  }

  return {
    outcome: 'completed',
    message: `Bought ${execRes.executedQuantity?.toFixed(6)} ${row.base_asset} at $${execRes.executedPrice?.toFixed(4)}!`,
    executedPrice: execRes.executedPrice,
    executedQuantity: execRes.executedQuantity,
    orderId: execRes.orderId,
  };
}

/**
 * Evaluates all due alarms across tenants + expires stale approval prompts.
 * Used by both Vercel Schedules (`/api/schedules/check-alarms`) and external 1-min cron (`/api/cron/check-alarms`).
 */
export async function evaluateDueAlarmsBatch(executionId?: string): Promise<{
  skippedDuplicate: boolean;
  expiredCount: number;
  triggeredCount: number;
}> {
  const worker = createWorkerClient();
  const serverSecret = getServerRpcSecret();

  if (executionId) {
    const { data: isNew, error: idempErr } = await worker.rpc(
      'server_record_schedule_run',
      {
        p_server_secret: serverSecret,
        p_execution_id: executionId,
        p_schedule_name: 'coincue-alarm-Sweep',
      }
    );
    if (!idempErr && isNew === false) {
      return { skippedDuplicate: true, expiredCount: 0, triggeredCount: 0 };
    }
  }

  // 1. Expire stale prompts
  const { data: expiredRows } = await worker.rpc(
    'server_expire_stale_executions',
    {
      p_server_secret: serverSecret,
    }
  );

  const expiredList = Array.isArray(expiredRows) ? expiredRows : [];
  await Promise.all(
    expiredList.map(async (exp) => {
      if (exp.telegram_chat_id && exp.telegram_message_id) {
        const baseAsset = String(exp.symbol).replace(/USDT$/, '');
        const html = buildExecutionResultTelegramHtml({
          alarmName: 'Investment Alarm',
          baseAsset,
          tradingMode: 'demo',
          outcome: 'expired',
          amountUsdt: Number(exp.amount_usdt),
          runNumber: 1,
          maxRuns: null,
        });
        await updateTelegramPromptAfterDecision({
          chatId: exp.telegram_chat_id,
          messageId: Number(exp.telegram_message_id),
          htmlText: html,
        });
      }
    })
  );

  // 2. Claim due alarms with FOR UPDATE SKIP LOCKED
  const { data: dueRows, error: claimErr } = await worker.rpc(
    'server_claim_due_alarms',
    {
      p_server_secret: serverSecret,
      p_batch_limit: 25,
    }
  );

  if (claimErr) {
    throw new Error(claimErr.message);
  }

  const claimedList = (Array.isArray(dueRows) ? dueRows : []) as ClaimedAlarmExecution[];

  await Promise.all(claimedList.map((claimed) => processClaimedAlarm(claimed)));

  return {
    skippedDuplicate: false,
    expiredCount: expiredList.length,
    triggeredCount: claimedList.length,
  };
}
