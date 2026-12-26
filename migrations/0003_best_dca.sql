-- BEST (Bitcoin, Ethereum, Solana, Tron) biweekly spot DCA ledger and durable report queue.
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
