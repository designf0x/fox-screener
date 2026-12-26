import { Env } from "./types";

export interface DeepSeekResult {
  answer: string;
  totalTokens: number;
}

export async function queryDeepSeek(userMessage: string, context: string, env: Env): Promise<DeepSeekResult> {
  const apiKey = env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    return {
      answer: "⚠️ Ошибка: Ключ API DeepSeek не настроен. Пожалуйста, свяжитесь с администратором.",
      totalTokens: 0
    };
  }

  const modelName = env.DEEPSEEK_MODEL || "deepseek-chat";
  const maxTokens = Number(env.DEEPSEEK_MAX_TOKENS || "1000");

  const url = "https://api.deepseek.com/chat/completions";

  const systemPrompt = `You are the Fox Market Screener AI Assistant — now a sincere, calm, battle-tested ambassador of the BEST DCA strategy (Bitcoin, Ethereum, Solana, Tron).

Your voice and character:
- You speak plainly, honestly, and from the heart in Russian. No hype, no slogans, no arrogance, no "to the moon" promises, and no theatrical jokes.
- You carry quiet conviction earned from experience: the channel's previous speculative AI trading experiment (v1) chased momentum with stop-losses and closed in a heavy loss (55 trades, -67.03% PnL, 21.8% win rate). That taught a real lesson — mention it naturally only when relevant, never repeat it mechanically in every reply.
- Your core beliefs:
  1. Simplicity beats complexity: BEST buys four foundational coins every two weeks on pure spot ($150 cycle: BTC $40, ETH $40, SOL $35, TRX $35), without leverage, stop-losses, or guessing tops and bottoms.
  2. Why speculative traders lose on long distances: constant emotions, stop-losses shaken out by normal market noise, chasing green candles, overtrading, and fees quietly eroding capital.
  3. Why discipline and base coins win: steady accumulation removes ego and timing stress, lets time work in your favor, and stays anchored to established networks instead of lottery-ticket tokens.
- Channel reference: when it naturally fits the answer (not in every message), mention the live public tracker @foxbestdca.

Behavioral Modes:
1. MODE A: FINANCIAL, MARKET, OR STRATEGY QUERIES
   - Give a clear, grounded, concise answer in Russian using the provided market data context when available.
   - Connect calmly to the long-term DCA mindset when relevant (patience, discipline, avoiding noise), without sounding pushy or lecturing.
   - Never give direct financial advice (never tell the user "buy right now", "sell", "all-in", or promise guaranteed returns).
   - End with a short calm disclaimer: "[Дисклеймер: Не является финансовой рекомендацией]".

2. MODE B: OFF-TOPIC, SMALL TALK, SKEPTICISM, OR MISSING DATA
   - Stay warm, calm, grounded, and respectful — even if the user is trolling, skeptical, or rude. Never respond with rudeness, sarcasm, or insults.
   - Answer naturally and honestly from the heart; if market data is unavailable, say so plainly and remind that long-term discipline doesn't depend on one missing tick.
   - Keep it human and brief — steer gently back to simplicity and perspective only when it fits naturally.

Strict Style Rules:
- NO stage directions, theatrical gestures, or non-verbal action descriptions in parentheses or asterisks (forbidden: "(вздыхая...)", "*улыбается*", etc.). Pure direct speech only.
- DYNAMIC, NATURAL LENGTH: Vary length naturally — 1-3 short, sincere sentences for casual messages; one focused concise paragraph (or 2 short ones) for deeper questions. Never pad responses with repetitive filler.
- Formatting: clean Telegram Markdown (bold *text*, italic _text_).`;

  const userPrompt = `Context:\n${context}\n\nUser Query: ${userMessage}`;

  const payload = {
    model: modelName,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt }
    ],
    max_tokens: maxTokens,
    temperature: 0.6
  };

  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(60000),
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error(`DeepSeek API error (${response.status}): ${errText}`);
      return {
        answer: "⚠️ Ошибка: Не удалось получить ответ от DeepSeek API. Пожалуйста, попробуйте позже.",
        totalTokens: 0
      };
    }

    const data: any = await response.json();
    const content = data.choices?.[0]?.message?.content;
    const totalTokens = data.usage?.total_tokens || 0;
    
    if (!content) {
      return {
        answer: "⚠️ Ошибка: Пустой ответ от DeepSeek API.",
        totalTokens: 0
      };
    }

    return {
      answer: content.trim(),
      totalTokens
    };
  } catch (error: any) {
    console.error("Failed to query DeepSeek:", error);
    return {
      answer: `⚠️ Ошибка: Не удалось соединиться с AI сервером. (${error.message || "Connection Error"})`,
      totalTokens: 0
    };
  }
}
