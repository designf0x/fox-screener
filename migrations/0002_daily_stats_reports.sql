-- One durable report per destination and UTC date, including failed deliveries.
CREATE TABLE daily_stats_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    report_date TEXT NOT NULL,
    message_text TEXT,
    delivered_at INTEGER,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    lease_token TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    UNIQUE (chat_id, report_date)
);
CREATE INDEX idx_daily_stats_reports_pending ON daily_stats_reports(delivered_at, next_attempt_at);
