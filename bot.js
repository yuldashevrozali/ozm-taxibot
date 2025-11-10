// bot.js
require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const mongoose = require('mongoose');

const BOT_TOKEN = process.env.BOT_TOKEN || '8097439513:AAE8UfQlPhMdXMmor2Dv4ZdG2kfnGI0_xro';
const ADMIN_ID = parseInt(process.env.ADMIN_ID || '7341387002', 10);
const MONGO_URI = process.env.MONGO_URI || 'mongodb+srv://mingodbuchun_db_user:hJ5FSZaFLMz6uEuc@cluster0.5dqhrf9.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0';

if (BOT_TOKEN === 'REPLACE_BOT_TOKEN' || ADMIN_ID === 0 || MONGO_URI === 'REPLACE_MONGO_URI') {
  console.error('Iltimos .env faylga BOT_TOKEN, ADMIN_ID va MONGO_URI ni toʻldiring.');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// -------------------- Mongoose modellari --------------------
mongoose.connect(MONGO_URI, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(()=> console.log('MongoDB ga ulandi.'))
  .catch(err => { console.error('MongoDB xato:', err); process.exit(1); });

const Schema = mongoose.Schema;

// Counter for incremental request IDs
const CounterSchema = new Schema({
  name: { type: String, required: true, unique: true },
  seq: { type: Number, default: 1 }
});
const Counter = mongoose.model('Counter', CounterSchema);

async function getNextSequence(name) {
  const res = await Counter.findOneAndUpdate(
    { name },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return res.seq;
}

const DriverSchema = new Schema({
  tgId: { type: Number, required: true, unique: true },
  balance: { type: Number, default: 0 },
  active: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});
const Driver = mongoose.model('Driver', DriverSchema);

const RequestSchema = new Schema({
  reqId: { type: Number, required: true, unique: true },
  userId: Number,
  from: String,
  to: String,
  pax: Number,
  phone: String,
  status: { type: String, enum: ['pending','taken','cancelled'], default: 'pending' },
  takenBy: { type: Number, default: null }, // driver tgId
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
const Request = mongoose.model('Request', RequestSchema);

const EventSchema = new Schema({
  type: String,
  details: Schema.Types.Mixed,
  createdAt: { type: Date, default: Date.now }
});
const Event = mongoose.model('Event', EventSchema);

const UserSchema = new Schema({
  tgId: { type: Number, unique: true },
  createdAt: { type: Date, default: Date.now },
});
const User = mongoose.model('User', UserSchema);

// -------------------- Helpers --------------------
function fareForPax(pax) {
  return pax <= 2 ? 2500 : 5000;
}

async function logEvent(type, details) {
  const ev = new Event({ type, details });
  await ev.save();
  // adminni xabardor qilamiz
  const text = `📌 Hodisa: ${type}\n${JSON.stringify(details, null, 2)}`;
  try { await bot.telegram.sendMessage(ADMIN_ID, text); } catch (e) { console.error('Adminga xabar yuborilmadi', e.message); }
}

// Inline location buttons
const LOCS = ["Qo'qon","Farg'ona","Uchkoprik","Bag'dod"];
function locationKeyboard(prefix, exclude) {
  const opts = LOCS.filter(x => x !== exclude).map(x => Markup.button.callback(x, `${prefix}${x}`));
  return Markup.inlineKeyboard(opts, { columns: 2 });
}

// -------------------- Sessiyalar (ephemeral, foydalanuvchi uchun) --------------------
const SESSIONS = {}; // userId -> { from, to, pax }

// Admin multi-step states
const adminStates = {}; // adminId -> { expect: 'target'|'amount'|'add_driver_id'|'add_driver_amount', target, ... }

// -------------------- Bot handlers --------------------

// /start
bot.start(async (ctx) => {
  const u = ctx.from;
  await User.updateOne({ tgId: u.id }, { $setOnInsert: { tgId: u.id } }, { upsert: true });
  SESSIONS[u.id] = {};
  await ctx.reply('Assalomu alaykum! Qayerdan ketmoqchisiz?', locationKeyboard('from_'));
  await logEvent('user_started', { userId: u.id, name: u.username || u.first_name });
});

// Callback queries (location, pax, driver actions, admin buttons)
bot.on('callback_query', async (ctx) => {
  const q = ctx.callbackQuery;
  const data = q.data;
  const fromUser = q.from;
  try {
    // --- manba tanlash ---
    if (data.startsWith('from_')) {
      const fromLoc = data.slice(5);
      SESSIONS[fromUser.id] = { from: fromLoc };
      await ctx.editMessageText(`Siz: ${fromLoc}\nEndi qayerga borasiz?`, locationKeyboard('to_', fromLoc));
      await ctx.answerCbQuery();
      return;
    }

    // --- manzil tanlash ---
    if (data.startsWith('to_')) {
      const toLoc = data.slice(3);
      const sess = SESSIONS[fromUser.id] || {};
      if (!sess.from) {
        await ctx.answerCbQuery('Iltimos /start dan boshlang.');
        return;
      }
      sess.to = toLoc;
      SESSIONS[fromUser.id] = sess;
      // pax buttons
      const paxBtn = Markup.inlineKeyboard([
        Markup.button.callback('1', `pax_1`),
        Markup.button.callback('2', `pax_2`),
        Markup.button.callback('3', `pax_3`),
        Markup.button.callback('4', `pax_4`)
      ], { columns: 2 });
      await ctx.editMessageText(`Manba: ${sess.from}\nManzil: ${toLoc}\nNecha kishi?`, paxBtn);
      await ctx.answerCbQuery();
      return;
    }

    // --- pax tanlash ---
    if (data.startsWith('pax_')) {
      const pax = parseInt(data.split('_')[1], 10);
      const sess = SESSIONS[fromUser.id] || {};
      if (!sess.from || !sess.to) { await ctx.answerCbQuery('Iltimos /start dan boshlang.'); return; }
      sess.pax = pax;
      SESSIONS[fromUser.id] = sess;
      // request contact
      await ctx.editMessageText(`Siz ${pax} kishi uchun buyurtma bermoqchisiz.\nIltimos telefon raqamingizni yuboring (kontakt yuborish tugmasi bilan).`);
      await ctx.answerCbQuery();
      await ctx.reply('Kontakt yuboring:', Markup.keyboard([
        Markup.button.contactRequest('Kontakt yuborish'),
        'Bekor qilish'
      ]).oneTime().resize());
      return;
    }

    // --- driver qabul/rad param: accept_<reqId>_<driverTgId> ---
    if (data.startsWith('accept_') || data.startsWith('reject_')) {
      const parts = data.split('_');
      const action = parts[0]; // accept or reject
      const reqId = parseInt(parts[1], 10);
      const driverTgId = parseInt(parts[2], 10);

      const req = await Request.findOne({ reqId });
      if (!req) { await ctx.answerCbQuery('Bu buyurtma topilmadi yoki o‘chirib yuborilgan.'); return; }

      const driver = await Driver.findOne({ tgId: driverTgId });
      if (!driver || !driver.active) { await ctx.answerCbQuery('Siz ro‘yxatda yo‘qsiz yoki faol emassiz.'); return; }

      if (req.status === 'taken') {
        if (action === 'accept') {
          await ctx.answerCbQuery('Kechirasiz, bu buyurtma allaqachon olingan.');
        } else {
          await ctx.answerCbQuery('Siz bu buyurtmani rad etdiz.');
        }
        return;
      }

      if (action === 'reject') {
        // driver rejected: faqat javob beramiz va hodisa yozamiz
        await ctx.editMessageText('Siz bu buyurtmani rad etdiz.');
        await ctx.answerCbQuery('Rad etdingiz.');
        await logEvent('order_rejected_by_driver', { reqId, driverId: driverTgId });
        return;
      }

      // accept
      const fare = fareForPax(req.pax);
      // deduct fare
      driver.balance = (driver.balance || 0) - fare;
      await driver.save();

      // mark request as taken
      req.status = 'taken';
      req.takenBy = driverTgId;
      req.updatedAt = new Date();
      await req.save();

      // send phone only to this driver privately
      try {
        await bot.telegram.sendMessage(driverTgId,
          `✅ Siz buyurtmani qabul qildingiz!\n#${req.reqId}\nFrom: ${req.from}\nTo: ${req.to}\nYo'lovchilar: ${req.pax}\nTelefon: ${req.phone}\n${fare} UZS sizning hisobingizdan yechildi.\nJoriy balans: ${driver.balance} UZS`
        );
      } catch (e) {
        console.error('Driverga shaxsiy xabar yuborishda xato:', e.message);
      }

      // bildirish: boshqa barcha haydovchilarga buyurtma olinganligi haqida yuboramiz
      const otherDrivers = await Driver.find({ active: true, tgId: { $ne: driverTgId } });
      for (const d of otherDrivers) {
        try {
          await bot.telegram.sendMessage(d.tgId,
            `⚠️ Buyurtma #${req.reqId} (From: ${req.from} -> ${req.to}, ${req.pax} kishi) allaqachon ${driverTgId} tomonidan olindi.`
          );
        } catch (e) { /* ignore send errors */ }
      }

      // xabar: mijozga
      try {
        await bot.telegram.sendMessage(req.userId, `Sizning buyurtmangiz #${req.reqId} ni ${driverTgId} qabul qildi. Iltimos ular bilan bog'laning.`);
      } catch (e) {}

      // hodisalarni yozish
      await logEvent('order_taken', { reqId: req.reqId, driverId: driverTgId, fare, driverBalance: driver.balance });

      // agar driver qarzi -5000 dan past bo'lsa ro'yxatdan chiqarish
      if (driver.balance < -5000) {
        driver.active = false;
        await driver.save();
        await logEvent('driver_removed_for_debt', { driverId: driver.tgId, balance: driver.balance });
        try {
          await bot.telegram.sendMessage(driver.tgId, `⚠️ Sizning qarzingiz 5000 UZS dan oshgani uchun ro'yxatdan chiqarildingiz. Joriy balans: ${driver.balance} UZS`);
        } catch (e) {}
      }

      await ctx.answerCbQuery('Siz buyurtmani qabul qildingiz.');
      try { await ctx.editMessageText('Siz buyurtmani qabul qildingiz.'); } catch (e) {}
      return;
    }

    // --- admin inline: admin_add_balance, admin_list_drivers, admin_stats, admin_add_driver ---
    if (['admin_add_balance','admin_list_drivers','admin_stats','admin_add_driver'].includes(data)) {
      if (fromUser.id !== ADMIN_ID) { await ctx.answerCbQuery('Faqat admin.'); return; }

      // Taksilar ro'yxati - ko'rsatish va Tekshir tugmasi
      if (data === 'admin_list_drivers') {
        const drivers = await Driver.find({});
        if (drivers.length === 0) {
          await ctx.editMessageText('🚕 Taksilar ro\'yxati bo\'sh.');
          await ctx.answerCbQuery();
          return;
        }
        // Build text and inline buttons per driver
        let text = '🚕 Taksilar ro\'yxati:\n\n';
        const buttons = [];
        drivers.forEach(d => {
          text += `ID: ${d.tgId} — Balans: ${d.balance} — ${d.active ? 'active' : 'inactive'}\n`;
          buttons.push(Markup.button.callback(`Tekshir ${d.tgId}`, `driver_check_${d.tgId}`));
        });
        // add add-driver button
        buttons.push(Markup.button.callback('Taksi qo\'shish', 'admin_add_driver'));
        // chunk buttons into rows of 2
        await ctx.editMessageText(text, Markup.inlineKeyboard(buttons, { columns: 2 }));
        await ctx.answerCbQuery();
        return;
      }

      // Admin: yangi taksi qo'shish - boshlanish (so'raydi ID)
      if (data === 'admin_add_driver') {
        adminStates[ADMIN_ID] = { expect: 'add_driver_id' };
        await ctx.editMessageText('Taksi qo\'shish — avvalo haydovchining Telegram ID sini kiriting (raqam):');
        await ctx.answerCbQuery();
        return;
      }

      // Admin: top-up existing driver
      if (data === 'admin_add_balance') {
        adminStates[ADMIN_ID] = { expect: 'target' };
        await ctx.editMessageText('Qaysi driver (Telegram ID) ga pul qo\'shmoqchisiz? (raqam)');
        await ctx.answerCbQuery();
        return;
      }

      if (data === 'admin_stats') {
        const totalReq = await Request.countDocuments({});
        const pendingReq = await Request.countDocuments({ status: 'pending' });
        const takenReq = await Request.countDocuments({ status: 'taken' });
        const totalDrivers = await Driver.countDocuments({});
        const activeDrivers = await Driver.countDocuments({ active: true });
        const text = `📈 Statistika:\nUmumiy buyurtmalar: ${totalReq}\nPending: ${pendingReq}\nTaken: ${takenReq}\nTaksilar (jami): ${totalDrivers}\nAktiv taksilar: ${activeDrivers}`;
        await ctx.editMessageText(text);
        await ctx.answerCbQuery();
        return;
      }
    }

    // --- driver check and reactivate callbacks ---
    if (data.startsWith('driver_check_') || data.startsWith('driver_reactivate_')) {
      if (fromUser.id !== ADMIN_ID) { await ctx.answerCbQuery('Faqat admin.'); return; }

      if (data.startsWith('driver_check_')) {
        const idStr = data.split('_')[2];
        const tgId = parseInt(idStr, 10);
        const driver = await Driver.findOne({ tgId });
        if (!driver) {
          await ctx.editMessageText(`Taksi ID ${tgId} topilmadi.`);
          await ctx.answerCbQuery();
          return;
        }
        let text = `Taksi ID: ${driver.tgId}\nBalans: ${driver.balance} UZS\nHolat: ${driver.active ? 'active' : 'inactive'}`;
        // if inactive and debt > 5000 offer reactivate button
        const buttons = [];
        if (!driver.active && driver.balance < -5000) {
          buttons.push(Markup.button.callback('Qayta ochish (balans 0)', `driver_reactivate_${driver.tgId}`));
        }
        buttons.push(Markup.button.callback('Orqaga', 'admin_list_drivers'));
        await ctx.editMessageText(text, Markup.inlineKeyboard(buttons, { columns: 1 }));
        await ctx.answerCbQuery();
        return;
      }

      if (data.startsWith('driver_reactivate_')) {
        const idStr = data.split('_')[2];
        const tgId = parseInt(idStr, 10);
        const driver = await Driver.findOne({ tgId });
        if (!driver) {
          await ctx.answerCbQuery('Taksi topilmadi.');
          return;
        }
        // Qayta ochish: balansni 0 qilib, active true qilamiz
        driver.balance = 0;
        driver.active = true;
        await driver.save();
        await logEvent('driver_reactivated_by_admin', { adminId: fromUser.id, driverId: tgId });
        await ctx.editMessageText(`Taksi ID ${tgId} qayta ochildi. Balans: 0 UZS. Holat: active.`);
        await ctx.answerCbQuery('Taksi qayta ochirildi.');
        return;
      }
    }

    await ctx.answerCbQuery();
  } catch (err) {
    console.error('callback_query error:', err);
    await ctx.answerCbQuery('Xato yuz berdi.');
  }
});

// contact handler (user sends contact)
bot.on('contact', async (ctx) => {
  const userId = ctx.from.id;
  const sess = SESSIONS[userId];
  if (!sess || !sess.from || !sess.to || !sess.pax) {
    await ctx.reply('Iltimos /start dan buyurtma boshlang.');
    return;
  }
  const phone = ctx.message.contact.phone_number;
  await createAndBroadcastRequest(ctx, phone);
});

// message handler (text)
bot.on('message', async (ctx) => {
  const text = ctx.message.text;
  const userId = ctx.from.id;

  // Bekor qilish
  if (text && text.toLowerCase() === 'bekor qilish') {
    delete SESSIONS[userId];
    await ctx.reply('Buyurtma bekor qilindi.', Markup.removeKeyboard());
    return;
  }

  // Admin multi-step states handling
  if (userId === ADMIN_ID && adminStates[ADMIN_ID] && adminStates[ADMIN_ID].expect) {
    const st = adminStates[ADMIN_ID];

    // --- add driver flow: expect add_driver_id then add_driver_amount ---
    if (st.expect === 'add_driver_id') {
      const tgt = parseInt(text.trim(), 10);
      if (!tgt || isNaN(tgt)) { await ctx.reply('Iltimos to\'g\'ri Telegram ID sifatida raqam kiriting.'); return; }
      st.newDriverId = tgt;
      st.expect = 'add_driver_amount';
      await ctx.reply('Boshlang\'ich balansni kiriting (UZS, raqam):');
      return;
    }
    if (st.expect === 'add_driver_amount') {
      const amount = parseInt(text.trim(), 10);
      if (isNaN(amount)) { await ctx.reply('Iltimos raqam kiriting.'); return; }
      const tgId = st.newDriverId;
      // create or update driver
      let driver = await Driver.findOne({ tgId });
      if (!driver) {
        driver = new Driver({ tgId, balance: amount, active: true });
      } else {
        driver.balance = (driver.balance || 0) + amount;
        driver.active = true;
      }
      await driver.save();
      await ctx.reply(`Taksi qo'shildi / yangilandi: ID ${tgId}, balans: ${driver.balance} UZS, holat: ${driver.active ? 'active' : 'inactive'}`);
      await logEvent('admin_add_driver', { adminId: userId, driverId: tgId, amount });
      delete adminStates[ADMIN_ID];
      return;
    }

    // --- top-up existing driver (admin_add_balance flow) ---
    if (st.expect === 'target') {
      const tgt = parseInt(text.trim(), 10);
      if (!tgt || isNaN(tgt)) { await ctx.reply('Iltimos toʻgʻri ID kiriting.'); return; }
      st.target = tgt; st.expect = 'amount';
      await ctx.reply('Qancha summa qo\'shmoqchisiz? (raqam, UZS)');
      return;
    }
    if (st.expect === 'amount') {
      const amount = parseInt(text.trim(), 10);
      if (isNaN(amount)) { await ctx.reply('Iltimos raqam kiriting.'); return; }
      const targetId = st.target;
      let driver = await Driver.findOne({ tgId: targetId });
      if (!driver) {
        driver = new Driver({ tgId: targetId, balance: amount, active: true });
      } else {
        driver.balance = (driver.balance || 0) + amount;
        // if previously inactive and balance positive, re-activate
        if (!driver.active && driver.balance > -5000) driver.active = true;
      }
      await driver.save();
      await ctx.reply(`ID ${targetId} ga ${amount} UZS qo'shildi. Joriy balans: ${driver.balance} UZS`);
      await logEvent('admin_topup', { adminId: userId, target: targetId, amount });
      delete adminStates[ADMIN_ID];
      return;
    }
  }

  // If user is in session and sends plain phone text
  if (SESSIONS[userId] && SESSIONS[userId].from && SESSIONS[userId].to && SESSIONS[userId].pax && text) {
    const phoneCandidate = text.trim();
    if (/^[+\d][\d\s\-()]{5,20}$/.test(phoneCandidate)) {
      await createAndBroadcastRequest(ctx, phoneCandidate);
      return;
    }
  }

  // /admin text typed by admin
  if (text && text.startsWith('/admin')) {
    if (userId !== ADMIN_ID) { await ctx.reply('Bu buyruq faqat admin uchun.'); return; }
    await ctx.reply('Admin panel. Tanlang:', Markup.inlineKeyboard([
      Markup.button.callback('Pul qo\'shish', 'admin_add_balance'),
      Markup.button.callback('Taksilar ro\'yxati', 'admin_list_drivers'),
      Markup.button.callback('Statistika', 'admin_stats'),
      Markup.button.callback('Taksi qo\'shish', 'admin_add_driver'),
    ], { columns: 1 }));
    return;
  }

  // /taxi command for drivers
  if (text && text === '/taxi') {
    const driver = await Driver.findOne({ tgId: userId, active: true });
    if (!driver) {
      await ctx.reply('Siz ro\'yxatda yo\'qsiz yoki faol emassiz. Faqat ro\'yxatdagi taksilar uchun.');
      return;
    }

    // Get statistics for this driver
    const offeredRequests = await Event.countDocuments({ type: 'request_offered_to_driver', 'details.driverId': userId });
    const takenRequests = await Request.find({ takenBy: userId, status: 'taken' });
    const rejectedRequests = await Event.countDocuments({ type: 'order_rejected_by_driver', 'details.driverId': userId });

    // Calculate total earned (sum of fares for taken requests)
    let totalEarned = 0;
    for (const req of takenRequests) {
      totalEarned += fareForPax(req.pax);
    }

    // Build taken passengers list
    let takenList = '';
    if (takenRequests.length > 0) {
      takenList = takenRequests.map(req => `#${req.reqId} - ${req.from} → ${req.to}, ${req.pax} kishi`).join('\n');
    } else {
      takenList = 'Hech narsa yo\'q';
    }

    const statsText = `🚕 Sizning statistikangiz:\n\n` +
      `Taklif qilingan yolovchilar soni: ${offeredRequests}\n` +
      `Olingan yolovchilar ro'yxati:\n${takenList}\n\n` +
      `Rad etilgan yolovchilar soni: ${rejectedRequests}\n` +
      `Kiritgan pullari soni (jami): ${totalEarned} UZS\n` +
      `Balans: ${driver.balance} UZS`;

    await ctx.reply(statsText);
    return;
  }
});

// Create request and broadcast to drivers
async function createAndBroadcastRequest(ctx, phone) {
  const userId = ctx.from.id;
  const sess = SESSIONS[userId];
  if (!sess || !sess.from || !sess.to || !sess.pax) {
    await ctx.reply('Buyurtma ma\'lumotlari yetarli emas. /start dan boshlang.');
    return;
  }
  const nextId = await getNextSequence('requests'); // integer
  const req = new Request({
    reqId: nextId,
    userId,
    from: sess.from,
    to: sess.to,
    pax: sess.pax,
    phone,
    status: 'pending'
  });
  await req.save();

  // log event
  await logEvent('new_request', {
    reqId: req.reqId,
    userId,
    from: req.from,
    to: req.to,
    pax: req.pax
  });

  // reply to user
  try { await ctx.deleteMessage(); } catch (e) {}
  await ctx.reply(`Sizning zakazingiz qabul qilindi. Zakaz ID: ${req.reqId}. Taksilarga jo'natildi.`, Markup.removeKeyboard());
  delete SESSIONS[userId];

  // Broadcast to active drivers
  const drivers = await Driver.find({ active: true });
  if (!drivers || drivers.length === 0) {
    await ctx.reply('Hozircha mavjud taksilar topilmadi. Admin bilan bog\'laning.');
    await logEvent('broadcast_failed_no_drivers', { reqId: req.reqId });
    return;
  }

  for (const d of drivers) {
    const text = `🚨 Yangi buyurtma #${req.reqId}\nFrom: ${req.from}\nTo: ${req.to}\nYo'lovchilar: ${req.pax}\nTelefon faqat qabul qilgan haydovchiga ko'rsatiladi.`;
    const keyboard = Markup.inlineKeyboard([
      Markup.button.callback('Olish', `accept_${req.reqId}_${d.tgId}`),
      Markup.button.callback('Rad etish', `reject_${req.reqId}_${d.tgId}`)
    ], { columns: 2 });
    try {
      await bot.telegram.sendMessage(d.tgId, text, keyboard);
      // log that request was offered to this driver
      await logEvent('request_offered_to_driver', { reqId: req.reqId, driverId: d.tgId });
    } catch (e) {
      console.error(`Driver ${d.tgId} ga yuborishda xato:`, e.message);
      // agar yuborib bo'lmasa, hodisa yozamiz
      await logEvent('driver_message_failed', { driverId: d.tgId, reqId: req.reqId, err: e.message });
    }
  }
}

// Graceful stop
bot.catch((err, ctx) => {
  console.error('Bot xatosi:', err);
});
bot.launch().then(()=> console.log('Bot ishga tushdi')).catch(e => console.error(e));
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
