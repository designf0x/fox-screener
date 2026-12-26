import { Env } from "./types";
import { sendTelegramMessage, TelegramApiError } from "./messaging";
import { formatTradingStatsCard, getOpenTrades, getTradingStats, isTradingEnabled } from "./trader";

interface DailyStatsReport {
  id: number;
  chat_id: string;
  message_text: string | null;
  attempts: number;
}

export async function handleScheduledDailyStats(env: Env, scheduledAt = new Date()): Promise<void> {
  if (!env.TRADING_CHANNEL_ID) return;
  try {
    if (isTradingEnabled(env)) {
      const targetHour = Number(env.DAILY_STATS_HOUR || "21");
      const targetMinute = Number(env.DAILY_STATS_MINUTE || "0");
      const scheduledMinute = scheduledAt.getUTCHours() * 60 + scheduledAt.getUTCMinutes();
      if (Number.isInteger(targetHour) && targetHour >= 0 && targetHour < 24 &&
          Number.isInteger(targetMinute) && targetMinute >= 0 && targetMinute < 60 &&
          scheduledMinute >= targetHour * 60 + targetMinute) {
        // Catch up later the same day if the scheduled tick or initial D1 write failed.
        // Save the intent before reading stats so generation failures remain retryable.
        await env.DB.prepare(`
          INSERT INTO daily_stats_reports (chat_id, report_date) VALUES (?, ?)
          ON CONFLICT (chat_id, report_date) DO NOTHING
        `).bind(env.TRADING_CHANNEL_ID, scheduledAt.toISOString().slice(0, 10)).run();
      }
    }
    // Retry explicitly queued reports on every tick, even when trading is paused.
    await flushDailyStatsReports(env);
  } catch (error) {
    console.error("Error processing daily trading stats:", error);
  }
}

async function flushDailyStatsReports(env: Env): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const { results } = await env.DB.prepare(`
    SELECT id FROM daily_stats_reports
    WHERE delivered_at IS NULL AND next_attempt_at <= ? AND lease_until <= ?
    ORDER BY report_date, id LIMIT 5
  `).bind(now, now).all<{ id: number }>();

  for (const item of results || []) {
    const token = crypto.randomUUID();
    const claimNow = Math.floor(Date.now() / 1000);
    const report = await env.DB.prepare(`
      UPDATE daily_stats_reports SET lease_token = ?, lease_until = ?, attempts = attempts + 1
      WHERE id = ? AND delivered_at IS NULL AND lease_until <= ? AND next_attempt_at <= ?
      RETURNING id, chat_id, message_text, attempts
    `).bind(token, claimNow + 120, item.id, claimNow, claimNow).first<DailyStatsReport>();
    if (!report) continue;

    try {
      let text = report.message_text;
      if (text === null) {
        const stats = await getTradingStats(env);
        const openTrades = await getOpenTrades(env);
        text = formatTradingStatsCard(stats, openTrades);
      }
      // Freeze the card before sending and renew ownership after generating it.
      const sendNow = Math.floor(Date.now() / 1000);
      const ready = await env.DB.prepare(`
        UPDATE daily_stats_reports SET message_text = ?, lease_until = ?
        WHERE id = ? AND lease_token = ? AND lease_until > ? AND delivered_at IS NULL
        RETURNING id
      `).bind(text, sendNow + 120, report.id, token, sendNow).first();
      if (!ready) continue;

      await sendTelegramMessage(report.chat_id, text, env);
      await env.DB.prepare(`
        UPDATE daily_stats_reports SET delivered_at = ?, lease_until = 0, lease_token = NULL
        WHERE id = ? AND lease_token = ?
      `).bind(Math.floor(Date.now() / 1000), report.id, token).run();
    } catch (error) {
      const delay = Math.max(error instanceof TelegramApiError ? error.retryAfter : 60,
        Math.min(3600, 60 * 2 ** Math.min(report.attempts - 1, 6)));
      await env.DB.prepare(`
        UPDATE daily_stats_reports SET next_attempt_at = ?, lease_until = 0, lease_token = NULL
        WHERE id = ? AND lease_token = ?
      `).bind(Math.floor(Date.now() / 1000) + delay, report.id, token).run();
      console.error(`Daily stats report ${report.id} deferred:`, error);
    }
  }
}
