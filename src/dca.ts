import { Env, DcaAsset, DcaLot, DcaQuote, DcaAssetSummary, DcaPortfolioSummary } from "./types";
import { fetchSymbolChart } from "./yahoo";
import { sendTelegramMessage, TelegramApiError } from "./messaging";

export const BEST_STRATEGY = "BEST";
export const BEST_START_DATE_DEFAULT = "2026-12-26";
export const BEST_INTERVAL_DAYS_DEFAULT = 14;
export const BEST_FEE_RATE_DEFAULT = 0.001; // Bybit VIP 0 spot taker/maker fee (0.10%)

export const BEST_ALLOCATION: ReadonlyArray<{ asset: DcaAsset; usdc: number; name: string; decimals: number; priceDecimals: number }> = [
  { asset: "BTC", usdc: 40, name: "Bitcoin", decimals: 8, priceDecimals: 2 },
  { asset: "ETH", usdc: 40, name: "Ethereum", decimals: 6, priceDecimals: 2 },
  { asset: "SOL", usdc: 35, name: "Solana", decimals: 4, priceDecimals: 2 },
  { asset: "TRX", usdc: 35, name: "Tron", decimals: 2, priceDecimals: 4 }
];

export const BEST_CYCLE_TOTAL_USDC = BEST_ALLOCATION.reduce((sum, item) => sum + item.usdc, 0);

const DAY_MS = 86_400_000;

interface PendingDcaReport {
  id: number;
  chat_id: string;
  report_key: string;
  message_text: string | null;
  attempts: number;
}

export function isDcaEnabled(env: Env): boolean {
  return env.DCA_ENABLED === "true";
}

function getDcaConfig(env: Env) {
  const startDate = env.DCA_START_DATE || BEST_START_DATE_DEFAULT;
  const intervalDays = Number(env.DCA_INTERVAL_DAYS || String(BEST_INTERVAL_DAYS_DEFAULT));
  const feeRate = Number(env.DCA_FEE_RATE || String(BEST_FEE_RATE_DEFAULT));
  const buyHour = Number(env.DCA_BUY_HOUR || "11");
  const buyMinute = Number(env.DCA_BUY_MINUTE || "0");
  return {
    startDate,
    intervalDays: Number.isInteger(intervalDays) && intervalDays > 0 ? intervalDays : BEST_INTERVAL_DAYS_DEFAULT,
    feeRate: Number.isFinite(feeRate) && feeRate >= 0 && feeRate < 0.1 ? feeRate : BEST_FEE_RATE_DEFAULT,
    buyHour: Number.isInteger(buyHour) && buyHour >= 0 && buyHour < 24 ? buyHour : 11,
    buyMinute: Number.isInteger(buyMinute) && buyMinute >= 0 && buyMinute < 60 ? buyMinute : 0
  };
}

function parseUtcDateMs(dateStr: string): number {
  return Date.parse(`${dateStr}T00:00:00Z`);
}

function formatIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatRuDate(dateStr: string): string {
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC"
    }).format(new Date(`${dateStr}T00:00:00Z`)).replace(/\s*г\.$/, "");
  } catch {
    return dateStr;
  }
}

export function getCycleInfo(now: Date, startDate: string, intervalDays: number): {
  isBuyDay: boolean;
  cycleDate: string;
  cycleNumber: number;
  nextBuyDate: string;
} {
  const todayStr = now.toISOString().slice(0, 10);
  const startMs = parseUtcDateMs(startDate);
  const todayMs = parseUtcDateMs(todayStr);
  const diffDays = Math.floor((todayMs - startMs) / DAY_MS);

  if (diffDays < 0) {
    return {
      isBuyDay: false,
      cycleDate: todayStr,
      cycleNumber: 0,
      nextBuyDate: startDate
    };
  }

  const completedCycles = Math.floor(diffDays / intervalDays);
  const isBuyDay = diffDays % intervalDays === 0;
  return {
    isBuyDay,
    cycleDate: todayStr,
    cycleNumber: completedCycles + 1,
    nextBuyDate: formatIsoDate(startMs + (completedCycles + 1) * intervalDays * DAY_MS)
  };
}

/**
 * Fetches live spot price for a BEST asset from Bybit (exact USDC pair),
 * falling back to Yahoo Finance USD chart if Bybit is unavailable.
 */
export async function fetchDcaQuote(asset: DcaAsset): Promise<DcaQuote> {
  const bybitUrl = `https://api.bybit.com/v5/market/tickers?category=spot&symbol=${asset}USDC`;
  try {
    const response = await fetch(bybitUrl, {
      signal: AbortSignal.timeout(10000),
      headers: { "Accept": "application/json" }
    });
    if (response.ok) {
      const data: any = await response.json();
      const item = data?.result?.list?.[0];
      const price = Number(item?.lastPrice);
      const changePcntRaw = Number(item?.price24hPcnt);
      if (data?.retCode === 0 && Number.isFinite(price) && price > 0) {
        return {
          asset,
          price,
          change24hPct: Number.isFinite(changePcntRaw) ? changePcntRaw * 100 : undefined,
          source: "bybit"
        };
      }
    }
  } catch (err) {
    console.error(`Bybit quote fetch failed for ${asset}USDC, falling back to Yahoo:`, err);
  }

  const yahooQuote = await fetchSymbolChart(`${asset}-USD`);
  if (!yahooQuote.error && Number.isFinite(yahooQuote.price) && yahooQuote.price! > 0) {
    const change24hPct = Number.isFinite(yahooQuote.previousClose) && yahooQuote.previousClose! > 0
      ? ((yahooQuote.price! - yahooQuote.previousClose!) / yahooQuote.previousClose!) * 100
      : undefined;
    return {
      asset,
      price: yahooQuote.price!,
      change24hPct,
      source: "yahoo"
    };
  }

  throw new Error(`Failed to fetch live quote for ${asset}`);
}

export async function fetchAllDcaQuotes(): Promise<Map<DcaAsset, DcaQuote>> {
  const quotes = await Promise.all(BEST_ALLOCATION.map(item => fetchDcaQuote(item.asset)));
  const map = new Map<DcaAsset, DcaQuote>();
  for (const quote of quotes) {
    map.set(quote.asset, quote);
  }
  return map;
}

export async function getDcaLots(env: Env): Promise<DcaLot[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM dca_lots WHERE strategy = ? ORDER BY cycle_date ASC, id ASC"
  ).bind(BEST_STRATEGY).all<DcaLot>();
  return results || [];
}

/**
 * Executes a single biweekly BEST buy cycle atomically per asset.
 * Idempotent: assets already recorded for `cycleDate` are preserved untouched.
 */
export async function executeDcaCycle(env: Env, now = new Date()): Promise<{
  executed: boolean;
  cycleDate: string;
  cycleNumber: number;
  lots: DcaLot[];
  nextBuyDate: string;
  reason?: string;
}> {
  const config = getDcaConfig(env);
  const info = getCycleInfo(now, config.startDate, config.intervalDays);

  if (!info.isBuyDay) {
    return {
      executed: false,
      cycleDate: info.cycleDate,
      cycleNumber: info.cycleNumber,
      lots: [],
      nextBuyDate: info.nextBuyDate,
      reason: `Следующая плановая покупка: ${formatRuDate(info.nextBuyDate)}.`
    };
  }

  const { results: existingRows } = await env.DB.prepare(
    "SELECT * FROM dca_lots WHERE strategy = ? AND cycle_date = ? ORDER BY id ASC"
  ).bind(BEST_STRATEGY, info.cycleDate).all<DcaLot>();
  const existingAssets = new Set((existingRows || []).map(row => row.asset));
  const missingItems = BEST_ALLOCATION.filter(item => !existingAssets.has(item.asset));

  if (missingItems.length === 0) {
    return {
      executed: false,
      cycleDate: info.cycleDate,
      cycleNumber: info.cycleNumber,
      lots: existingRows || [],
      nextBuyDate: info.nextBuyDate,
      reason: `Покупка #${info.cycleNumber} (${info.cycleDate}) уже выполнена.`
    };
  }

  const insertedLots: DcaLot[] = [];
  for (const item of missingItems) {
    const quote = await fetchDcaQuote(item.asset);
    const grossUsdc = item.usdc;
    const feeUsdc = Number((grossUsdc * config.feeRate).toFixed(6));
    const netUsdc = Number((grossUsdc - feeUsdc).toFixed(6));
    const quantity = netUsdc / quote.price;

    const inserted = await env.DB.prepare(`
      INSERT INTO dca_lots (
        strategy, cycle_date, cycle_number, asset,
        gross_usdc, fee_rate, fee_usdc, net_usdc,
        price_usdc, quantity, price_source, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT (strategy, cycle_date, asset) DO NOTHING
      RETURNING *
    `).bind(
      BEST_STRATEGY,
      info.cycleDate,
      info.cycleNumber,
      item.asset,
      grossUsdc,
      config.feeRate,
      feeUsdc,
      netUsdc,
      quote.price,
      quantity,
      quote.source
    ).first<DcaLot>();

    if (inserted) {
      insertedLots.push(inserted);
    }
  }

  const { results: cycleLots } = await env.DB.prepare(
    "SELECT * FROM dca_lots WHERE strategy = ? AND cycle_date = ? ORDER BY id ASC"
  ).bind(BEST_STRATEGY, info.cycleDate).all<DcaLot>();

  return {
    executed: insertedLots.length > 0,
    cycleDate: info.cycleDate,
    cycleNumber: info.cycleNumber,
    lots: cycleLots || [],
    nextBuyDate: info.nextBuyDate
  };
}

export async function getDcaPortfolioSummary(env: Env, now = new Date()): Promise<DcaPortfolioSummary> {
  const config = getDcaConfig(env);
  const info = getCycleInfo(now, config.startDate, config.intervalDays);
  const [lots, quotes] = await Promise.all([getDcaLots(env), fetchAllDcaQuotes()]);

  const distinctCycles = new Set<string>();
  let lastBuyDate: string | null = null;
  const byAsset = new Map<DcaAsset, { quantity: number; gross: number; fees: number }>();
  for (const item of BEST_ALLOCATION) {
    byAsset.set(item.asset, { quantity: 0, gross: 0, fees: 0 });
  }

  for (const lot of lots) {
    distinctCycles.add(lot.cycle_date);
    if (!lastBuyDate || lot.cycle_date > lastBuyDate) lastBuyDate = lot.cycle_date;
    const agg = byAsset.get(lot.asset);
    if (agg) {
      agg.quantity += lot.quantity;
      agg.gross += lot.gross_usdc;
      agg.fees += lot.fee_usdc;
    }
  }

  let totalInvested = 0;
  let totalFees = 0;
  let totalValue = 0;
  let totalPrevValue = 0;
  let hasComplete24h = true;

  const rawAssets = BEST_ALLOCATION.map(item => {
    const agg = byAsset.get(item.asset)!;
    const quote = quotes.get(item.asset)!;
    const currentValue = agg.quantity * quote.price;
    const pnlUsdc = currentValue - agg.gross;
    const pnlPct = agg.gross > 0 ? (pnlUsdc / agg.gross) * 100 : 0;
    const avgEntry = agg.quantity > 0 ? agg.gross / agg.quantity : 0;

    totalInvested += agg.gross;
    totalFees += agg.fees;
    totalValue += currentValue;

    if (currentValue > 0) {
      if (quote.change24hPct !== undefined && Number.isFinite(quote.change24hPct) && quote.change24hPct > -99.9) {
        totalPrevValue += currentValue / (1 + quote.change24hPct / 100);
      } else {
        hasComplete24h = false;
      }
    }

    return {
      asset: item.asset,
      targetUsdc: item.usdc,
      quantity: agg.quantity,
      grossInvested: agg.gross,
      totalFees: agg.fees,
      avgEntry,
      currentPrice: quote.price,
      currentValue,
      pnlUsdc,
      pnlPct,
      change24hPct: quote.change24hPct,
      priceSource: quote.source
    };
  });

  const assets: DcaAssetSummary[] = rawAssets.map(item => ({
    ...item,
    sharePct: totalValue > 0 ? (item.currentValue / totalValue) * 100 : 0
  }));

  const netPnlUsdc = totalValue - totalInvested;
  const netPnlPct = totalInvested > 0 ? (netPnlUsdc / totalInvested) * 100 : 0;
  const dayChangeUsdc = hasComplete24h && totalPrevValue > 0 ? totalValue - totalPrevValue : null;
  const dayChangePct = dayChangeUsdc !== null && totalPrevValue > 0 ? (dayChangeUsdc / totalPrevValue) * 100 : null;

  return {
    strategy: BEST_STRATEGY,
    feeRate: config.feeRate,
    cycleCount: distinctCycles.size,
    totalInvested,
    totalFees,
    totalValue,
    netPnlUsdc,
    netPnlPct,
    dayChangeUsdc,
    dayChangePct,
    lastBuyDate,
    nextBuyDate: info.nextBuyDate,
    assets
  };
}

function fmtUsdc(value: number, decimals = 2): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function fmtSignedUsdc(value: number): string {
  return `${value >= 0 ? "+" : "-"}$${fmtUsdc(Math.abs(value), 2)}`;
}

function fmtSignedPct(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

export function formatDcaBuyCard(cycleNumber: number, cycleDate: string, lots: DcaLot[], nextBuyDate: string, feeRate: number): string {
  const byAsset = new Map<DcaAsset, DcaLot>();
  for (const lot of lots) byAsset.set(lot.asset, lot);

  let totalGross = 0;
  let totalFees = 0;
  const lines: string[] = [];

  for (const item of BEST_ALLOCATION) {
    const lot = byAsset.get(item.asset);
    if (!lot) continue;
    totalGross += lot.gross_usdc;
    totalFees += lot.fee_usdc;
    lines.push(
      `• *${item.asset}*: $${fmtUsdc(lot.gross_usdc)} → \`${lot.quantity.toFixed(item.decimals)} ${item.asset}\` @ $${fmtUsdc(lot.price_usdc, item.priceDecimals)} (комиссия $${lot.fee_usdc.toFixed(3).replace(/0$/, "")})`
    );
  }

  return (
    `🟢 *BEST DCA: ПОКУПКА #${cycleNumber}* 🦊\n` +
    `_${formatRuDate(cycleDate)} · Bybit Spot (комиссия ${(feeRate * 100).toFixed(2)}% вычтена)_\n\n` +
    `${lines.join("\n")}\n\n` +
    `💵 *Вложено за цикл:* $${fmtUsdc(totalGross)} (комиссия: $${fmtUsdc(totalFees)})\n` +
    `📅 *Следующая покупка:* ${formatRuDate(nextBuyDate)}`
  );
}

export function formatDcaPortfolioCard(summary: DcaPortfolioSummary): string {
  const pnlEmoji = summary.netPnlUsdc >= 0 ? "❇️" : "🔻";
  const cycleWord = summary.cycleCount === 1
    ? "1 закупка"
    : summary.cycleCount >= 2 && summary.cycleCount <= 4
      ? `${summary.cycleCount} закупки`
      : `${summary.cycleCount} закупок`;

  const dayLine = summary.dayChangeUsdc !== null && summary.dayChangePct !== null
    ? ` (24ч: ${fmtSignedPct(summary.dayChangePct)} / ${fmtSignedUsdc(summary.dayChangeUsdc)})`
    : "";

  const assetLines = summary.assets.map(item => {
    const meta = BEST_ALLOCATION.find(a => a.asset === item.asset)!;
    return (
      `• *${item.asset}* (${item.sharePct.toFixed(1)}%): \`${item.quantity.toFixed(meta.decimals)}\` ≈ *$${fmtUsdc(item.currentValue)}*\n` +
      `  Цена: $${fmtUsdc(item.currentPrice, meta.priceDecimals)} | Ср. вход: $${fmtUsdc(item.avgEntry, meta.priceDecimals)} | PnL: ${fmtSignedUsdc(item.pnlUsdc)} (${fmtSignedPct(item.pnlPct)})`
    );
  });

  const usedFallback = summary.assets.some(a => a.priceSource !== "bybit");
  const sourceNote = usedFallback ? "Bybit/Yahoo Spot" : "Bybit Spot";

  return (
    `📊 *ПОРТФЕЛЬ BEST (DCA)* 🦊\n` +
    `_Bitcoin · Ethereum · Solana · Tron_\n\n` +
    `💰 *Стоимость:* *$${fmtUsdc(summary.totalValue)}*${dayLine}\n` +
    `💵 *Вложено:* $${fmtUsdc(summary.totalInvested)} (${cycleWord})\n` +
    `${pnlEmoji} *Чистый PnL (после комиссий):* *${fmtSignedUsdc(summary.netPnlUsdc)} (${fmtSignedPct(summary.netPnlPct)})*\n` +
    `💸 *Комиссии Bybit (${(summary.feeRate * 100).toFixed(2)}%):* $${fmtUsdc(summary.totalFees)}\n\n` +
    `📦 *Активы:*\n${assetLines.join("\n")}\n\n` +
    `📅 *Следующая покупка ($${BEST_CYCLE_TOTAL_USDC}):* ${formatRuDate(summary.nextBuyDate)}\n` +
    `_${sourceNote} · Pure spot DCA · без стоп-лоссов · Easy Earn вне учёта_`
  );
}

async function queueDcaReport(env: Env, chatId: string, reportKey: string, messageText: string | null = null): Promise<void> {
  await env.DB.prepare(`
    INSERT INTO dca_reports (chat_id, report_key, message_text) VALUES (?, ?, ?)
    ON CONFLICT (chat_id, report_key) DO NOTHING
  `).bind(chatId, reportKey, messageText).run();
}

export async function flushDcaReports(env: Env): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const { results } = await env.DB.prepare(`
    SELECT id FROM dca_reports
    WHERE delivered_at IS NULL AND next_attempt_at <= ? AND lease_until <= ?
    ORDER BY id LIMIT 5
  `).bind(now, now).all<{ id: number }>();

  for (const item of results || []) {
    const token = crypto.randomUUID();
    const claimNow = Math.floor(Date.now() / 1000);
    const report = await env.DB.prepare(`
      UPDATE dca_reports SET lease_token = ?, lease_until = ?, attempts = attempts + 1
      WHERE id = ? AND delivered_at IS NULL AND lease_until <= ? AND next_attempt_at <= ?
      RETURNING id, chat_id, report_key, message_text, attempts
    `).bind(token, claimNow + 120, item.id, claimNow, claimNow).first<PendingDcaReport>();
    if (!report) continue;

    try {
      let text = report.message_text;
      if (text === null) {
        const summary = await getDcaPortfolioSummary(env);
        text = formatDcaPortfolioCard(summary);
      }
      const sendNow = Math.floor(Date.now() / 1000);
      const ready = await env.DB.prepare(`
        UPDATE dca_reports SET message_text = ?, lease_until = ?
        WHERE id = ? AND lease_token = ? AND lease_until > ? AND delivered_at IS NULL
        RETURNING id
      `).bind(text, sendNow + 120, report.id, token, sendNow).first();
      if (!ready) continue;

      await sendTelegramMessage(report.chat_id, text, env);
      await env.DB.prepare(`
        UPDATE dca_reports SET delivered_at = ?, lease_until = 0, lease_token = NULL
        WHERE id = ? AND lease_token = ?
      `).bind(Math.floor(Date.now() / 1000), report.id, token).run();
    } catch (error) {
      const delay = Math.max(
        error instanceof TelegramApiError ? error.retryAfter : 60,
        Math.min(3600, 60 * 2 ** Math.min(report.attempts - 1, 6))
      );
      await env.DB.prepare(`
        UPDATE dca_reports SET next_attempt_at = ?, lease_until = 0, lease_token = NULL
        WHERE id = ? AND lease_token = ?
      `).bind(Math.floor(Date.now() / 1000) + delay, report.id, token).run();
      console.error(`DCA report ${report.id} (${report.report_key}) deferred:`, error);
    }
  }
}

export async function handleScheduledDca(env: Env, scheduledAt = new Date()): Promise<void> {
  if (!env.TRADING_CHANNEL_ID) return;
  try {
    if (isDcaEnabled(env)) {
      const config = getDcaConfig(env);
      const scheduledMinute = scheduledAt.getUTCHours() * 60 + scheduledAt.getUTCMinutes();
      const info = getCycleInfo(scheduledAt, config.startDate, config.intervalDays);

      // 1. Execute biweekly DCA buy cycle once buy time is reached (and catch up later the same UTC day).
      if (info.isBuyDay && scheduledMinute >= config.buyHour * 60 + config.buyMinute) {
        const result = await executeDcaCycle(env, scheduledAt);
        if (result.lots.length === BEST_ALLOCATION.length) {
          const card = formatDcaBuyCard(result.cycleNumber, result.cycleDate, result.lots, result.nextBuyDate, config.feeRate);
          await queueDcaReport(env, env.TRADING_CHANNEL_ID, `best-buy:${result.cycleDate}`, card);
        }
      }

      // 2. Enqueue daily portfolio summary at DAILY_STATS_HOUR:DAILY_STATS_MINUTE UTC.
      const reportHour = Number(env.DAILY_STATS_HOUR || "21");
      const reportMinute = Number(env.DAILY_STATS_MINUTE || "0");
      if (Number.isInteger(reportHour) && reportHour >= 0 && reportHour < 24 &&
          Number.isInteger(reportMinute) && reportMinute >= 0 && reportMinute < 60 &&
          scheduledMinute >= reportHour * 60 + reportMinute) {
        await queueDcaReport(env, env.TRADING_CHANNEL_ID, `best-daily:${scheduledAt.toISOString().slice(0, 10)}`);
      }
    }

    // 3. Flush queued buy announcements and daily portfolio reports.
    await flushDcaReports(env);
  } catch (error) {
    console.error("Error processing BEST DCA schedule:", error);
  }
}
