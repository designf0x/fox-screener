import { Env } from "./types";
import { sendTelegramMessage, broadcastToTradingChannel } from "./messaging";
import { flushTradeNotifications } from "./notifications";
import { handleScheduledDailyStats } from "./daily-stats";
export { handleScheduledDailyStats } from "./daily-stats";
import {
  handleScheduledDca,
  executeDcaCycle,
  getDcaPortfolioSummary,
  formatDcaPortfolioCard,
  formatDcaBuyCard,
  flushDcaReports,
  isDcaEnabled,
  BEST_ALLOCATION,
  BEST_FEE_RATE_DEFAULT
} from "./dca";
export { handleScheduledDca } from "./dca";
import { matchesSecret, processWebhook } from "./webhook";
import { getMarketSummary } from "./yahoo";
import { 
  analyzeMarketAndDecide, 
  checkOpenPositions, 
  getTradingStats, 
  getOpenTrades,
  formatTradeOpenedCard, 
  formatTradingStatsCard,
  isTradingEnabled
} from "./trader";

export async function handleScheduledBriefings(env: Env, now = new Date()) {
  // Query all users that have both timezone and delivery time set
  const { results } = await env.DB.prepare(
    "SELECT chat_id, timezone, hour, minute, watchlist FROM user_settings WHERE hour IS NOT NULL AND minute IS NOT NULL"
  ).all<any>();

  if (!results || results.length === 0) return;

  for (const user of results) {
    const { chat_id, timezone, hour, minute, watchlist } = user;

    try {
      // Get the current hour and minute in the user's specific local timezone
      const formatter = new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: timezone
      });
      const timeStr = formatter.format(now); // formats as e.g., "09:30" or "09.30"
      
      // Standardize the time separator (Intl can output . or : depending on OS environment)
      const cleanTimeStr = timeStr.replace(".", ":");
      const [currentHour, currentMinute] = cleanTimeStr.split(":").map(Number);

      if (currentHour === hour && currentMinute === minute) {
        console.log(`Triggering scheduled daily briefing for user ${chat_id} at ${hour}:${minute} (${timezone}).`);
        const summary = await getMarketSummary(watchlist, timezone, env.TRADING_CHANNEL_ID, env.TRADING_CHANNEL_URL);
        await sendTelegramMessage(chat_id, summary, env);
      }
    } catch (e) {
      console.error(`Error processing scheduled briefing for user ${chat_id}:`, e);
    }
  }
}

/**
 * Checks all active open paper positions against real-time market prices for TP/SL triggers.
 */
export async function handleScheduledTradingChecks(env: Env) {
  if (!isTradingEnabled(env)) return;
  try {
    const closedEvents = await checkOpenPositions(env);
    for (const event of closedEvents) {
      console.log(`Position ${event.trade.id} (${event.trade.symbol}) closed via ${event.reason}. PnL: ${event.pnlPercent}%`);
    }
    await flushTradeNotifications(env);
  } catch (err) {
    console.error("Error during scheduled position check:", err);
  }
}

/**
 * 3x Daily Quantitative Scan (00:00 Asian Open, 08:00 London Open, 14:00 NY Open UTC).
 */
export async function handleScheduledTradingScans(env: Env, now = new Date()) {
  if (!isTradingEnabled(env)) return;
  const utcHour = now.getUTCHours();
  const utcMinute = now.getUTCMinutes();

  // Scan at minute 0 of 00:00, 08:00, and 14:00 UTC
  const scanHours = [0, 8, 14];
  if (scanHours.includes(utcHour) && utcMinute === 0) {
    console.log(`Executing 3x daily quantitative trading scan at ${utcHour}:00 UTC...`);
    try {
      const { trade, rationale } = await analyzeMarketAndDecide(env, { sourceKey: `cron:${Math.floor(now.getTime() / 60000)}` });
      if (trade) {
        console.log(`New trade opened by DeepSeek: #${trade.id} ${trade.symbol} ${trade.direction}`);
        await flushTradeNotifications(env);
      } else {
        console.log(`Market scan completed with no trade opened: ${rationale}`);
      }
    } catch (err) {
      console.error("Error during scheduled trading scan:", err);
    }
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const isDiagnostic = url.pathname === "/test" || url.pathname.startsWith("/test/");
    if (isDiagnostic) {
      if (!env.DIAGNOSTICS_TOKEN) return new Response("Diagnostics disabled", { status: 503 });
      if (!await matchesSecret(request.headers.get("Authorization"), `Bearer ${env.DIAGNOSTICS_TOKEN}`)) {
        return new Response("Unauthorized", { status: 401 });
      }
      const mutating = ["/test/trader/scan", "/test/trader/check", "/test/trader/ping", "/test/best/buy", "/test/best/report"].includes(url.pathname);
      if (request.method !== (mutating ? "POST" : "GET")) return new Response("Method Not Allowed", { status: 405 });
    }

    // Diagnostics: Screener market summary test
    if (request.method === "GET" && url.pathname === "/test") {
      try {
        const summary = await getMarketSummary("^GSPC,^IXIC,BTC-USD,ETH-USD,GC=F,CL=F", "Asia/Singapore", env.TRADING_CHANNEL_ID, env.TRADING_CHANNEL_URL);
        return new Response(summary, {
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      } catch (err: any) {
        return new Response(`Error: ${err.message}`, { status: 500 });
      }
    }

    // Diagnostics: Paper Trader manual scan trigger
    if (request.method === "POST" && url.pathname === "/test/trader/scan") {
      try {
        const result = await analyzeMarketAndDecide(env);
        if (result.trade) {
          const card = formatTradeOpenedCard(result.trade);
          await flushTradeNotifications(env);
          return new Response(JSON.stringify({ success: true, trade: result.trade, card }, null, 2), {
            headers: { "Content-Type": "application/json" }
          });
        } else {
          return new Response(JSON.stringify({ success: false, rationale: result.rationale }, null, 2), {
            headers: { "Content-Type": "application/json" }
          });
        }
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // Diagnostics: Paper Trader position check trigger
    if (request.method === "POST" && url.pathname === "/test/trader/check") {
      if (!isTradingEnabled(env)) {
        return new Response(JSON.stringify({ success: false, message: "Trading is paused." }, null, 2), {
          headers: { "Content-Type": "application/json" }
        });
      }
      try {
        const closedEvents = await checkOpenPositions(env);
        await flushTradeNotifications(env);
        return new Response(JSON.stringify({ success: true, closedEvents }, null, 2), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // Diagnostics: Paper Trader stats ledger
    if (request.method === "GET" && url.pathname === "/test/trader/stats") {
      try {
        const stats = await getTradingStats(env);
        const openTrades = await getOpenTrades(env);
        const card = formatTradingStatsCard(stats, openTrades);
        return new Response(JSON.stringify({ stats, openTrades, card }, null, 2), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // Diagnostics: Send test card to TRADING_CHANNEL_ID
    if (request.method === "POST" && url.pathname === "/test/trader/ping") {
      if (!env.TRADING_CHANNEL_ID) {
        return new Response(JSON.stringify({ error: "TRADING_CHANNEL_ID secret is not set." }), {
          status: 400,
          headers: { "Content-Type": "application/json" }
        });
      }
      try {
        const stats = await getTradingStats(env);
        const openTrades = await getOpenTrades(env);
        const card = formatTradingStatsCard(stats, openTrades);
        await broadcastToTradingChannel(card, env);
        return new Response(JSON.stringify({ success: true, message: `Sent test card to ${env.TRADING_CHANNEL_ID}`, card }, null, 2), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // Diagnostics: BEST DCA portfolio snapshot
    if (request.method === "GET" && url.pathname === "/test/best/portfolio") {
      try {
        const summary = await getDcaPortfolioSummary(env);
        const card = formatDcaPortfolioCard(summary);
        return new Response(JSON.stringify({ summary, card }, null, 2), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // Diagnostics: Execute due BEST DCA buy cycle (idempotent)
    if (request.method === "POST" && url.pathname === "/test/best/buy") {
      if (!isDcaEnabled(env)) {
        return new Response(JSON.stringify({ success: false, message: "DCA is disabled." }, null, 2), {
          headers: { "Content-Type": "application/json" }
        });
      }
      try {
        const result = await executeDcaCycle(env);
        const feeRate = Number(env.DCA_FEE_RATE || String(BEST_FEE_RATE_DEFAULT));
        const card = result.lots.length === BEST_ALLOCATION.length
          ? formatDcaBuyCard(result.cycleNumber, result.cycleDate, result.lots, result.nextBuyDate, feeRate)
          : null;
        return new Response(JSON.stringify({ success: true, ...result, card }, null, 2), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // Diagnostics: Flush pending BEST DCA reports
    if (request.method === "POST" && url.pathname === "/test/best/report") {
      try {
        await flushDcaReports(env);
        return new Response(JSON.stringify({ success: true }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }

    // Webhooks are exclusively POST requests
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    if (isDiagnostic) return new Response("Not Found", { status: 404 });
    if (!env.WEBHOOK_SECRET) return new Response("Webhook is not configured", { status: 503 });
    if (!await matchesSecret(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.WEBHOOK_SECRET)) {
      return new Response("Unauthorized", { status: 401 });
    }
    return processWebhook(request, env);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    console.log(`Cron schedule triggered at: ${new Date().toISOString()}`);
    const scheduledAt = new Date(controller.scheduledTime);
    ctx.waitUntil(Promise.all([
      handleScheduledBriefings(env, scheduledAt),
      (async () => {
        await handleScheduledTradingChecks(env);
        await handleScheduledTradingScans(env, scheduledAt);
        await handleScheduledDailyStats(env, scheduledAt);
        await handleScheduledDca(env, scheduledAt);
      })()
    ]));
  }
};
