export interface Env {
  DB: D1Database;
  BOT_TOKEN: string;
  WEBHOOK_SECRET?: string;
  DIAGNOSTICS_TOKEN?: string;
  TRADING_CHANNEL_ID?: string;
  TRADING_CHANNEL_URL?: string;
  MAX_QUOTE_AGE_SECONDS?: string;
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_MODEL?: string;
  DEEPSEEK_MAX_TOKENS?: string;
  TAVILY_API_KEY?: string;
  BOT_USERNAME?: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  RATE_LIMIT_WINDOW_SECONDS?: string;
  DAILY_TOKEN_LIMIT?: string;
  DAILY_STATS_HOUR?: string;
  DAILY_STATS_MINUTE?: string;
  TRADING_ENABLED?: string;
  DCA_ENABLED?: string;
  DCA_START_DATE?: string;
  DCA_INTERVAL_DAYS?: string;
  DCA_FEE_RATE?: string;
  DCA_BUY_HOUR?: string;
  DCA_BUY_MINUTE?: string;
}

export type DcaAsset = "BTC" | "ETH" | "SOL" | "TRX";

export interface DcaLot {
  id: number;
  strategy: string;
  cycle_date: string;
  cycle_number: number;
  asset: DcaAsset;
  gross_usdc: number;
  fee_rate: number;
  fee_usdc: number;
  net_usdc: number;
  price_usdc: number;
  quantity: number;
  price_source: string;
  executed_at: string;
}

export interface DcaQuote {
  asset: DcaAsset;
  price: number;
  change24hPct?: number;
  source: "bybit" | "yahoo";
}

export interface DcaAssetSummary {
  asset: DcaAsset;
  targetUsdc: number;
  quantity: number;
  grossInvested: number;
  totalFees: number;
  avgEntry: number;
  currentPrice: number;
  currentValue: number;
  pnlUsdc: number;
  pnlPct: number;
  sharePct: number;
  change24hPct?: number;
  priceSource: "bybit" | "yahoo";
}

export interface DcaPortfolioSummary {
  strategy: string;
  feeRate: number;
  cycleCount: number;
  totalInvested: number;
  totalFees: number;
  totalValue: number;
  netPnlUsdc: number;
  netPnlPct: number;
  dayChangeUsdc: number | null;
  dayChangePct: number | null;
  lastBuyDate: string | null;
  nextBuyDate: string;
  assets: DcaAssetSummary[];
}

export interface UserSettings {
  chat_id: number;
  timezone: string;
  hour: number | null;
  minute: number | null;
  watchlist: string;
  updated_at: string;
}

export interface PaperTrade {
  id: number;
  source_key?: string | null;
  symbol: string;
  direction: "LONG" | "SHORT";
  entry_price: number;
  stop_loss: number;
  take_profit: number;
  risk_reward_ratio: number;
  status: "OPEN" | "CLOSED_TP" | "CLOSED_SL" | "CLOSED_MANUAL" | "CANCELLED";
  exit_price: number | null;
  pnl_percent: number | null;
  r_multiple: number | null;
  setup_reasoning: string | null;
  strategy_tag: string | null;
  opened_at: string;
  closed_at: string | null;
}

export interface TradeDecision {
  action: "OPEN_TRADE" | "HOLD";
  symbol?: string;
  direction?: "LONG" | "SHORT";
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  strategyTag?: string;
  reasoning?: string;
  confidence?: number;
}

export interface ClosedTradeEvent {
  trade: PaperTrade;
  exitPrice: number;
  reason: "TP" | "SL" | "MANUAL";
  pnlPercent: number;
  rMultiple: number;
}

export interface TraderStats {
  totalTrades: number;
  closedTrades: number;
  openTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnlPercent: number;
  averageR: number;
  profitFactor: number;
  bestTradePnl: number;
  worstTradePnl: number;
}
