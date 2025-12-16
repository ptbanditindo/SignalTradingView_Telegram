import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import dotenv from "dotenv";
import { Telegraf } from "telegraf";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 3000;

const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const TELEGRAM_TOPIC_ID = process.env.TELEGRAM_TOPIC_ID;

const STORAGE_FILE = path.join(__dirname, "..", "trades.json");
const activeTrades = new Map();

function loadTrades() {
  try {
    if (fs.existsSync(STORAGE_FILE)) {
      const data = fs.readFileSync(STORAGE_FILE, "utf8");
      const trades = JSON.parse(data);

      Object.entries(trades).forEach(([symbol, trade]) => {
        activeTrades.set(symbol, trade);
      });

      console.log(`✅ Loaded ${activeTrades.size} active trades from storage`);
    } else {
      console.log("📝 No existing trades file found, starting fresh");
    }
  } catch (error) {
    console.error("❌ Error loading trades from file:", error);
  }
}

function saveTrades() {
  try {
    const tradesObj = {};
    activeTrades.forEach((value, key) => {
      tradesObj[key] = value;
    });

    fs.writeFileSync(STORAGE_FILE, JSON.stringify(tradesObj, null, 2), "utf8");
    console.log(`💾 Saved ${activeTrades.size} trades to storage`);
  } catch (error) {
    console.error("❌ Error saving trades to file:", error);
  }
}

app.use(helmet());
app.use(express.json({ limit: "1mb" }));
app.use(morgan("combined"));

function formatPrice(price) {
  const num = parseFloat(price);
  if (num >= 1000) return num.toFixed(2);
  if (num >= 1) return num.toFixed(3);
  return num.toFixed(5);
}

function formatSide(side) {
  return side.toLowerCase() === "long" ? "▲ LONG" : "▼ SHORT";
}

function createEntryMessage(data) {
  const { symbol, side, entry, tp1, tp2, tp3, sl } = data;
  const sideText = formatSide(side);
  const timestamp = new Date().toLocaleString("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  return `
━━━━━━━━━━━━━━━━━━━━━
<b>⚡ TRADE SIGNAL</b>
━━━━━━━━━━━━━━━━━━━━━

<b>${symbol}</b> | ${sideText}

<b>Entry:</b> <code>${formatPrice(entry)}</code>

<b>Targets:</b>
  • TP1: <code>${formatPrice(tp1)}</code>
  • TP2: <code>${formatPrice(tp2)}</code>
  • TP3: <code>${formatPrice(tp3)}</code>

<b>Stop Loss:</b> <code>${formatPrice(sl)}</code>

<i>${timestamp}</i>
  `.trim();
}

function createUpdatedMessage(tradeData, isExpired = false) {
  const {
    symbol,
    side,
    entry,
    tp1,
    tp2,
    tp3,
    sl,
    tp1Hit,
    tp2Hit,
    tp3Hit,
    slHit,
  } = tradeData;
  const sideText = formatSide(side);
  const isLong = side.toLowerCase() === "long";

  const calculatePips = (target, entryPrice) => {
    const pips = isLong ? target - entryPrice : entryPrice - target;
    return Math.abs(pips).toFixed(2);
  };

  const tp1Pips = tp1Hit ? calculatePips(tp1, entry) : null;
  const tp2Pips = tp2Hit ? calculatePips(tp2, entry) : null;
  const tp3Pips = tp3Hit ? calculatePips(tp3, entry) : null;

  const tp1Status = tp1Hit ? "✓" : "○";
  const tp2Status = tp2Hit ? "✓" : "○";
  const tp3Status = tp3Hit ? "✓" : "○";

  const timestamp = new Date(tradeData.timestamp).toLocaleString("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  let statusText = "";
  let statusBadge = "";

  if (isExpired) {
    statusText = "\n\n<b>Status:</b> ⏱ EXPIRED (New entry created)";
    statusBadge = " [EXPIRED]";
  } else if (slHit) {
    statusText = "\n\n<b>Status:</b> ❌ STOPPED OUT";
    statusBadge = " [CLOSED]";
  } else if (tp3Hit) {
    statusText = "\n\n<b>Status:</b> ✓ ALL TARGETS HIT";
    statusBadge = " [CLOSED]";
  } else if (tp2Hit) {
    statusText = "\n\n<b>Status:</b> Running to TP3...";
  } else if (tp1Hit) {
    statusText = "\n\n<b>Status:</b> Running to TP2...";
  }

  return `
━━━━━━━━━━━━━━━━━━━━━
<b>⚡ TRADE SIGNAL${statusBadge}</b>
━━━━━━━━━━━━━━━━━━━━━

<b>${symbol}</b> | ${sideText}

<b>Entry:</b> <code>${formatPrice(entry)}</code>

<b>Targets:</b>
  ${tp1Status} TP1: <code>${formatPrice(tp1)}</code>${
    tp1Hit ? ` <b>✓</b> (+${tp1Pips} pips)` : ""
  }
  ${tp2Status} TP2: <code>${formatPrice(tp2)}</code>${
    tp2Hit ? ` <b>✓</b> (+${tp2Pips} pips)` : ""
  }
  ${tp3Status} TP3: <code>${formatPrice(tp3)}</code>${
    tp3Hit ? ` <b>✓</b> (+${tp3Pips} pips)` : ""
  }

<b>Stop Loss:</b> <code>${formatPrice(sl)}</code>${slHit ? " <b>❌</b>" : ""}
${statusText}

<i>${timestamp}</i>
  `.trim();
}

async function sendTelegramMessage(text) {
  try {
    const message = await bot.telegram.sendMessage(TELEGRAM_CHAT_ID, text, {
      parse_mode: "HTML",
      message_thread_id: TELEGRAM_TOPIC_ID
        ? parseInt(TELEGRAM_TOPIC_ID)
        : undefined,
    });
    return message.message_id;
  } catch (error) {
    console.error("Error sending Telegram message:", error);
    throw error;
  }
}

async function updateTelegramMessage(messageId, text) {
  try {
    await bot.telegram.editMessageText(
      TELEGRAM_CHAT_ID,
      messageId,
      undefined,
      text,
      {
        parse_mode: "HTML",
        message_thread_id: TELEGRAM_TOPIC_ID
          ? parseInt(TELEGRAM_TOPIC_ID)
          : undefined,
      }
    );
  } catch (error) {
    if (
      error.response?.error_code === 400 &&
      error.response?.description?.includes("message is not modified")
    ) {
      console.log(
        `ℹ️  Message ${messageId} already up to date, skipping update`
      );
      return;
    }
    console.error("Error updating Telegram message:", error);
    throw error;
  }
}

async function processWebhook(payload) {
  const { symbol, event, side, entry, tp1, tp2, tp3, sl } = payload;

  console.log(`📥 Processing ${event} event for ${symbol} (${side})`);

  if (event === "entry") {
    const existingTrade = activeTrades.get(symbol);

    if (existingTrade && !existingTrade.slHit && !existingTrade.tp3Hit) {
      const isDuplicate =
        existingTrade.entry === entry &&
        existingTrade.tp1 === tp1 &&
        existingTrade.tp2 === tp2 &&
        existingTrade.tp3 === tp3 &&
        existingTrade.sl === sl;

      if (isDuplicate) {
        console.log(
          `⚠️  Duplicate entry for ${symbol} with same values - Message ID ${existingTrade.messageId}`
        );
        console.log(`ℹ️  Skipping duplicate entry.`);
        return;
      }

      console.log(`🔄 New entry detected for ${symbol} with different values`);
      console.log(`   Marking previous trade as EXPIRED...`);

      try {
        const expiredMessage = createUpdatedMessage(existingTrade, true);
        await updateTelegramMessage(existingTrade.messageId, expiredMessage);
        console.log(
          `✅ Previous trade message ${existingTrade.messageId} marked as EXPIRED`
        );
      } catch (error) {
        console.error(`⚠️  Failed to update expired message:`, error.message);
      }

      activeTrades.delete(symbol);
    }

    console.log(`✨ New trade detected for ${symbol} - Sending message...`);
    const message = createEntryMessage(payload);
    const messageId = await sendTelegramMessage(message);

    const tradeData = {
      messageId,
      symbol,
      side,
      entry,
      tp1,
      tp2,
      tp3,
      sl,
      tp1Hit: false,
      tp2Hit: false,
      tp3Hit: false,
      slHit: false,
      timestamp: Date.now(),
    };

    activeTrades.set(symbol, tradeData);
    saveTrades();

    console.log(
      `✅ New entry for ${symbol} - Message ID: ${messageId} (saved to storage)`
    );
  } else if (["tp1", "tp2", "tp3", "sl"].includes(event)) {
    const trade = activeTrades.get(symbol);

    if (!trade) {
      console.warn(`⚠️  No active trade found for ${symbol}`);
      console.warn(
        `ℹ️  Make sure an 'entry' event was sent first for this symbol`
      );
      return;
    }

    console.log(
      `🎯 ${event.toUpperCase()} detected for ${symbol} - Updating message ${
        trade.messageId
      }...`
    );

    const alreadyHit =
      (event === "tp1" && trade.tp1Hit) ||
      (event === "tp2" && trade.tp2Hit) ||
      (event === "tp3" && trade.tp3Hit) ||
      (event === "sl" && trade.slHit);

    if (alreadyHit) {
      console.log(
        `⚠️  ${event.toUpperCase()} already hit for ${symbol}, skipping duplicate`
      );
      return;
    }

    if (event === "tp1") trade.tp1Hit = true;
    if (event === "tp2") trade.tp2Hit = true;
    if (event === "tp3") trade.tp3Hit = true;
    if (event === "sl") trade.slHit = true;

    const updatedMessage = createUpdatedMessage(trade);
    await updateTelegramMessage(trade.messageId, updatedMessage);

    console.log(
      `✅ ${event.toUpperCase()} hit for ${symbol} - Message ${
        trade.messageId
      } updated`
    );

    if (event === "tp3" || event === "sl") {
      activeTrades.delete(symbol);
      console.log(
        `🏁 Trade ${symbol} completed and removed from active trades`
      );
    }

    saveTrades();
  }
}

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    uptime: process.uptime(),
    activeTrades: activeTrades.size,
  });
});

app.post("/webhook", async (req, res) => {
  try {
    const payload = req.body || {};

    console.log("Received webhook:", JSON.stringify(payload));

    if (!payload.symbol || !payload.event || !payload.side) {
      return res.status(400).json({
        error: "Missing required fields: symbol, event, side",
      });
    }

    processWebhook(payload).catch((err) => {
      console.error("Error processing webhook:", err);
    });

    return res
      .status(200)
      .json({ ok: true, receivedAt: new Date().toISOString() });
  } catch (err) {
    console.error("Webhook handler error", err);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

app.get("/trades", (_req, res) => {
  const trades = Array.from(activeTrades.values());
  res.status(200).json({
    count: trades.length,
    trades,
    storageFile: STORAGE_FILE,
  });
});

app.post("/trades/clear", (_req, res) => {
  const count = activeTrades.size;
  activeTrades.clear();
  saveTrades();
  res.status(200).json({
    message: "All trades cleared",
    clearedCount: count,
  });
});

app.use((req, res) => {
  res.status(404).json({ error: "Not Found" });
});

loadTrades();

app.listen(port, () => {
  console.log(`\n${"=".repeat(60)}`);
  console.log(`🚀 Webhook listener running on port ${port}`);
  console.log(`${"=".repeat(60)}`);
  console.log(`📱 Telegram bot configured: ${bot.token ? "✅ Yes" : "❌ No"}`);
  console.log(`💬 Telegram chat ID: ${TELEGRAM_CHAT_ID || "❌ Not set"}`);
  console.log(
    `📋 Telegram topic ID: ${TELEGRAM_TOPIC_ID || "ℹ️  Not set (main chat)"}`
  );
  console.log(`💾 Storage file: ${STORAGE_FILE}`);
  console.log(`📊 Active trades loaded: ${activeTrades.size}`);
  console.log(`${"=".repeat(60)}\n`);
  console.log(`📖 How it works:`);
  console.log(`   1. New entry → Automatically sends new message to Telegram`);
  console.log(`   2. TP/SL hit → Automatically edits existing message`);
  console.log(`   3. Message ID stored → Persists across server restarts`);
  console.log(`${"=".repeat(60)}\n`);
});
