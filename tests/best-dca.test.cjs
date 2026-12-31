const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => module._compile(
  ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText, filename);

const dca = require('../src/dca.ts');
const index = require('../src/index.ts');
const realFetch = global.fetch;
const RealDate = global.Date;
const databases = [];

afterEach(() => {
  global.fetch = realFetch;
  global.Date = RealDate;
  databases.splice(0).forEach(db => db.close());
});

function fixture(overrides = {}) {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
  const migrations = path.join(__dirname, '../migrations');
  for (const file of fs.readdirSync(migrations).filter(file => file.endsWith('.sql')).sort()) {
    db.exec(fs.readFileSync(path.join(migrations, file), 'utf8'));
  }
  const env = {
    BOT_TOKEN: 'test-token',
    WEBHOOK_SECRET: 'test-webhook-secret',
    DIAGNOSTICS_TOKEN: 'test-admin-secret',
    TRADING_CHANNEL_ID: '@test_channel',
    TRADING_ENABLED: 'false',
    DCA_ENABLED: 'true',
    DCA_START_DATE: '2026-12-26',
    DCA_INTERVAL_DAYS: '14',
    DCA_FEE_RATE: '0.001',
    DCA_BUY_HOUR: '11',
    DAILY_STATS_HOUR: '21',
    DB: {
      prepare(sql) {
        let args = [];
        return {
          bind(...values) { args = values; return this; },
          async all() { return { results: db.prepare(sql).all(...args) }; },
          async first() { return db.prepare(sql).get(...args) ?? null; },
          async run() {
            const result = db.prepare(sql).run(...args);
            return { success: true, meta: { last_row_id: Number(result.lastInsertRowid), changes: Number(result.changes) } };
          }
        };
      }
    },
    ...overrides
  };

  const state = {
    sent: [],
    bybitStatus: 200,
    prices: { BTC: 50000, ETH: 2000, SOL: 100, TRX: 0.25 },
    changes: { BTC: 0.02, ETH: -0.01, SOL: 0.05, TRX: 0 }
  };

  global.fetch = async (url, init = {}) => {
    if (url.includes('api.bybit.com')) {
      if (state.bybitStatus !== 200) return new Response('error', { status: state.bybitStatus });
      const symbol = new URL(url).searchParams.get('symbol');
      const asset = symbol.replace(/USDC$/, '');
      return Response.json({
        retCode: 0,
        result: { list: [{ symbol, lastPrice: String(state.prices[asset]), price24hPcnt: String(state.changes[asset]) }] }
      });
    }
    if (url.includes('finance.yahoo.com')) {
      const match = url.match(/chart\/([A-Z]+)-USD/);
      const asset = match[1];
      const price = state.prices[asset];
      return Response.json({
        chart: { result: [{ meta: { regularMarketPrice: price, previousClose: price / (1 + state.changes[asset]) } }] }
      });
    }
    if (url.includes('api.telegram.org')) {
      state.sent.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  return { db, env, state };
}

function setTime(iso) {
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [iso])); }
    static now() { return RealDate.parse(iso); }
  };
}

async function runScheduled(f, iso) {
  setTime(iso);
  const pending = [];
  await index.default.scheduled({ scheduledTime: Date.now(), cron: '* * * * *' }, f.env, {
    waitUntil(promise) { pending.push(promise); }
  });
  await Promise.all(pending);
}

test('BEST cycle schedule matches 14-day biweekly cadence', () => {
  assert.deepEqual(dca.getCycleInfo(new Date('2026-12-26T12:00:00Z'), '2026-12-26', 14), {
    isBuyDay: true, cycleDate: '2026-12-26', cycleNumber: 1, nextBuyDate: '2027-01-09'
  });
  assert.deepEqual(dca.getCycleInfo(new Date('2026-12-27T12:00:00Z'), '2026-12-26', 14), {
    isBuyDay: false, cycleDate: '2026-12-27', cycleNumber: 1, nextBuyDate: '2027-01-09'
  });
  assert.deepEqual(dca.getCycleInfo(new Date('2027-01-09T12:00:00Z'), '2026-12-26', 14), {
    isBuyDay: true, cycleDate: '2027-01-09', cycleNumber: 2, nextBuyDate: '2027-01-23'
  });
});

test('BEST buy deducts 0.10% Bybit fee from coins and reflects fee in net PnL', async () => {
  const f = fixture();
  const result = await dca.executeDcaCycle(f.env, new Date('2026-12-26T11:30:00Z'));
  assert.equal(result.executed, true);
  assert.equal(result.lots.length, 4);

  const summary = await dca.getDcaPortfolioSummary(f.env, new Date('2026-12-26T12:00:00Z'));
  assert.equal(summary.cycleCount, 1);
  assert.equal(summary.totalInvested, 150);
  assert.equal(Number(summary.totalFees.toFixed(4)), 0.15);
  assert.equal(Number(summary.totalValue.toFixed(4)), 149.85);
  assert.equal(Number(summary.netPnlUsdc.toFixed(4)), -0.15);
  assert.equal(Number(summary.netPnlPct.toFixed(2)), -0.10);

  // Prices rise 10%: net PnL should be 149.85 * 1.10 - 150 = 14.835
  f.state.prices = { BTC: 55000, ETH: 2200, SOL: 110, TRX: 0.275 };
  const after = await dca.getDcaPortfolioSummary(f.env, new Date('2026-12-27T12:00:00Z'));
  assert.equal(Number(after.netPnlUsdc.toFixed(3)), 14.835);

  // Repeated execution on same date is a no-op
  const repeat = await dca.executeDcaCycle(f.env, new Date('2026-12-26T18:00:00Z'));
  assert.equal(repeat.executed, false);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM dca_lots').get().n, 4);
});

test('BEST falls back to Yahoo Finance when Bybit returns an error', async () => {
  const f = fixture();
  f.state.bybitStatus = 403;
  const quote = await dca.fetchDcaQuote('SOL');
  assert.equal(quote.source, 'yahoo');
  assert.equal(quote.price, 100);
});

test('BEST scheduler buys once on buy day, publishes daily report once, and skips buy on off-days', async () => {
  const f = fixture();
  // Concurrent buy-day ticks produce exactly 4 lots and 1 buy card.
  await Promise.all([
    runScheduled(f, '2026-12-26T11:30:00Z'),
    runScheduled(f, '2026-12-26T11:30:00Z')
  ]);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM dca_lots').get().n, 4);
  assert.equal(f.state.sent.length, 1);
  assert.ok(f.state.sent[0].text.includes('BEST DCA: ПОКУПКА #1'));

  // Daily report fires once at 21:00 UTC.
  await runScheduled(f, '2026-12-26T21:00:00Z');
  await runScheduled(f, '2026-12-26T21:05:00Z');
  assert.equal(f.state.sent.length, 2);
  const dailyCard = f.state.sent[1].text;
  assert.ok(dailyCard.startsWith('🦊 *ПОРТФЕЛЬ BEST (DCA)*'));
  assert.ok(dailyCard.includes('⏰ *Изменение за 24ч:*'));
  assert.ok(dailyCard.includes('*Активы:*\n*BTC:*'));
  assert.ok(dailyCard.includes('*ETH:*'));
  assert.ok(dailyCard.includes('*SOL:*'));
  assert.ok(dailyCard.includes('*TRX:*'));
  assert.ok(dailyCard.includes('🔻 PnL: -'));
  assert.ok(dailyCard.includes('Easy Earn: off'));
  assert.ok(!dailyCard.includes('Ср. вход:'));
  assert.ok(!dailyCard.includes('Следующая покупка'));

  // Off-day sends only the daily portfolio card (no new buy).
  await runScheduled(f, '2026-12-27T11:30:00Z');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM dca_lots').get().n, 4);
  assert.equal(f.state.sent.length, 2);
  await runScheduled(f, '2026-12-27T21:00:00Z');
  assert.equal(f.state.sent.length, 3);

  // Day 14 executes Cycle #2 automatically.
  await runScheduled(f, '2027-01-09T11:00:00Z');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM dca_lots').get().n, 8);
  assert.equal(f.state.sent.length, 4);
  assert.ok(f.state.sent[3].text.includes('BEST DCA: ПОКУПКА #2'));
});

test('BEST /stats shows live BEST portfolio while /v1stats keeps archived v1 stats', async () => {
  const f = fixture();
  await dca.executeDcaCycle(f.env, new Date('2026-12-26T11:30:00Z'));
  const statsRes = await index.default.fetch(new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': f.env.WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: 1, message: { chat: { id: 123, type: 'private' }, text: '/stats' } })
  }), f.env, {});
  assert.equal(statsRes.status, 200);
  assert.ok(f.state.sent[0].text.includes('ПОРТФЕЛЬ BEST (DCA)'));

  const v1Res = await index.default.fetch(new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': f.env.WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: 2, message: { chat: { id: 123, type: 'private' }, text: '/v1stats' } })
  }), f.env, {});
  assert.equal(v1Res.status, 200);
  assert.ok(f.state.sent[1].text.includes('АРХИВ v1'));
});

test('BEST migration is valid on an existing v1 database', () => {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(fs.readFileSync(path.join(__dirname, '../migrations/0003_best_dca.sql'), 'utf8'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('dca_lots','dca_reports')").get().n, 2);
});
