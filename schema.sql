CREATE TABLE IF NOT EXISTS user_settings (
    chat_id INTEGER PRIMARY KEY,
    timezone TEXT NOT NULL,
    hour INTEGER,
    minute INTEGER,
    watchlist TEXT DEFAULT '^GSPC,^IXIC,BTC-USD,ETH-USD,GC=F,CL=F',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS chat_rate_limits (
    chat_id INTEGER,
    window_start INTEGER,
    count INTEGER,
    PRIMARY KEY (chat_id, window_start)
);

CREATE TABLE IF NOT EXISTS chat_daily_usage (
    chat_id INTEGER,
    day_start INTEGER,
    tokens_used INTEGER,
    PRIMARY KEY (chat_id, day_start)
);

CREATE TABLE IF NOT EXISTS paper_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    direction TEXT NOT NULL, -- 'LONG' or 'SHORT'
    entry_price REAL NOT NULL,
    stop_loss REAL NOT NULL,
    take_profit REAL NOT NULL,
    risk_reward_ratio REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN', -- 'OPEN', 'CLOSED_TP', 'CLOSED_SL', 'CLOSED_MANUAL', 'CANCELLED'
    exit_price REAL,
    pnl_percent REAL,
    r_multiple REAL,
    setup_reasoning TEXT,
    strategy_tag TEXT,
    opened_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    closed_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_paper_trades_status ON paper_trades(status);

CREATE TABLE IF NOT EXISTS dca_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    strategy TEXT NOT NULL DEFAULT 'BEST',
    cycle_date TEXT NOT NULL,
    cycle_number INTEGER NOT NULL,
    asset TEXT NOT NULL CHECK (asset IN ('BTC', 'ETH', 'SOL', 'TRX')),
    gross_usdc REAL NOT NULL,
    fee_rate REAL NOT NULL,
    fee_usdc REAL NOT NULL,
    net_usdc REAL NOT NULL,
    price_usdc REAL NOT NULL,
    quantity REAL NOT NULL,
    price_source TEXT NOT NULL,
    executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (strategy, cycle_date, asset)
);

CREATE INDEX IF NOT EXISTS idx_dca_lots_strategy_date ON dca_lots(strategy, cycle_date);

CREATE TABLE IF NOT EXISTS dca_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    report_key TEXT NOT NULL,
    message_text TEXT,
    delivered_at INTEGER,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    lease_token TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    UNIQUE (chat_id, report_key)
);

CREATE INDEX IF NOT EXISTS idx_dca_reports_pending ON dca_reports(delivered_at, next_attempt_at);
