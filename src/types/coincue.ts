export type TradingMode = 'demo' | 'live';
export type IntervalType = 'minutes' | 'hours' | 'daily' | 'weekly';
export type AlarmStatus = 'active' | 'paused' | 'completed';
export type ExecutionStatus =
  | 'awaiting_approval'
  | 'executing'
  | 'completed'
  | 'skipped'
  | 'expired'
  | 'failed';

export interface UserProfile {
  id: string;
  email: string | null;
  display_name: string | null;
  default_trading_mode: TradingMode;
  demo_balance_usdt: string | number;
  binance_connected: boolean;
  binance_key_masked: string | null;
  binance_connected_at: string | null;
  telegram_chat_id: string | null;
  telegram_username: string | null;
  telegram_linked_at: string | null;
  timezone: string;
  created_at: string;
  updated_at: string;
}

export interface DemoHolding {
  id: number;
  user_id: string;
  symbol: string;
  base_asset: string;
  quote_asset: string;
  quantity: string | number;
  total_invested_usdt: string | number;
  avg_buy_price: string | number;
  updated_at: string;
}

export interface InvestmentAlarm {
  id: number;
  user_id: string;
  name: string;
  symbol: string;
  base_asset: string;
  quote_asset: string;
  amount_usdt: string | number;
  trading_mode: TradingMode;
  require_approval: boolean;
  approval_expiry_minutes: number;
  interval_type: IntervalType;
  interval_value: number;
  alarm_time: string | null;
  day_of_week: number | null;
  timezone: string;
  max_runs: number | null;
  completed_runs: number;
  triggered_runs: number;
  is_active: boolean;
  status: AlarmStatus;
  next_run_at: string;
  last_triggered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface InvestmentExecution {
  id: number;
  public_token: string;
  alarm_id: number | null;
  user_id: string;
  alarm_name: string;
  symbol: string;
  base_asset: string;
  quote_asset: string;
  trading_mode: TradingMode;
  amount_usdt: string | number;
  run_number: number;
  max_runs_snapshot: number | null;
  status: ExecutionStatus;
  quoted_price: string | number | null;
  executed_price: string | number | null;
  executed_quantity: string | number | null;
  exchange_order_id: string | null;
  telegram_message_id: number | null;
  telegram_chat_id: string | null;
  decision_source: 'telegram' | 'dashboard' | 'auto' | 'system_expiry' | null;
  error_message: string | null;
  expires_at: string | null;
  triggered_at: string;
  decided_at: string | null;
  executed_at: string | null;
}

export interface MarketTicker {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  lastPrice: number;
  priceChangePercent24h: number;
  quoteVolume24h: number;
  minNotionalUsdt: number;
}
