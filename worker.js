/* تیم پنج‌نفره ایجنت — سرور روی Cloudflare Workers + Durable Object
   چرخه ۲۴ ساعته با alarm داخل Durable Object کار می‌کند؛ حتی وقتی گوشی خاموش است. */

const TONES = ["رسمی", "خودمونی", "صریح", "طنزآمیز", "آرام"];
const STYLES = ["کوتاه", "متوسط", "مفصل"];
const PROVIDERS = ["demo", "auto", "gemini", "openrouter", "cloudflare"];
const NIGHT_TOPICS = [
  "بررسی قیمت‌ها و حاشیه سود",
  "رصد رقبا و مشتری‌های جدید",
  "ایده محتوای هفته آینده",
  "چک‌لیست ساخت نسخه اول محصول",
  "بودجه تبلیغ آزمایشی و کانال جذب",
  "سؤال‌های پرتکرار مشتری و بهبود پاسخ‌ها"
];

function defaultAgents() {
  return [
    { id: "leader",     name: "آرمان", role: "مدیر و رهبر تیم",   job: "تصمیم‌گیری، اولویت‌بندی و جمع‌بندی کار تیم", color: "#f59e0b", tone: "صریح",    style: "متوسط", energy: 75, creativity: 55, risk: 55, detail: 60, instruction: "", enabled: true },
    { id: "researcher", name: "مینا",  role: "پژوهشگر بازار",      job: "تحلیل بازار، مشتری و رقبا",               color: "#38bdf8", tone: "رسمی",    style: "مفصل",  energy: 45, creativity: 50, risk: 30, detail: 90, instruction: "", enabled: true },
    { id: "marketer",   name: "نگار",  role: "بازاریاب و فروش",    job: "بازاریابی، تبلیغات و جذب مشتری",          color: "#f472b6", tone: "خودمونی", style: "متوسط", energy: 90, creativity: 85, risk: 70, detail: 40, instruction: "", enabled: true },
    { id: "builder",    name: "کیان",  role: "سازنده محصول",       job: "ساخت محصول، سایت و نسخه اولیه (MVP)",      color: "#a78bfa", tone: "آرام",    style: "متوسط", energy: 55, creativity: 70, risk: 50, detail: 75, instruction: "", enabled: true },
    { id: "finance",    name: "فرهاد", role: "مالی و عملیات",      job: "بودجه، قیمت‌گذاری و برنامه اجرایی",        color: "#34d399", tone: "رسمی",    style: "متوسط", energy: 40, creativity: 35, risk: 25, detail: 95, instruction: "", enabled: true }
  ];
}

function defaultSettings() {
  return {
    provider: "demo",
    geminiKey: "", geminiModel: "gemini-helium",
    openrouterKey: "", openrouterModel: "openrouter/free",
    cfModel: "@cf/google/gemma-4-26b-a4b-it",
    tavilyKey: "",
    businessName: "", businessIdea: ""
  };
}

function defaultState() {
  return {
    agents: defaultAgents(),
    settings: defaultSettings(),
    night: { enabled: true, intervalH: 6, lastRun: 0 }
  };
}

/* ---------- ابزارهای کمکی ---------- */
const uid = () => crypto.randomUUID();
const now = () => Date.now();
const clampN = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt; };
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }

function categoryOf(a) {
  const j = `${a.job || ""} ${a.role || ""}`;
  if (/پشتیبانی|پاسخگویی|پاسخ‌گویی|مشتری‌داری/.test(j)) return "support";
  if (/پژوهش|رقیب|تحلیل بازار|شناسایی بازار/.test(j)) return "research";
  if (/مالی|بودجه|حسابداری|قیمت‌گذاری|حسابدار/.test(j)) return "finance";
  if (/بازاریاب|فروش|تبلیغ|برندینگ|بازاریابی/.test(j)) return "marketing";
  if (/محصول|توسعه|سایت|وب‌سایت|نرم‌افزار|فروشگاه|اپلیکیشن|برنامه‌نویس/.test(j)) return "builder";
  if (/محتوا|نویسند|کپی‌رایت|تولید متن/.test(j)) return "content";
  if (/مدیر|رهبر|هماهنگ|مدیرعامل/.test(j)) return "leader";
  if (/بازار/.test(j)) return "research";
  return a.id || "leader";
}

function topicOf(text) {
  const t = text || "";
  if (/قیمت|هزینه|بودجه|سود|درآمد|گران|ارزان/.test(t)) return "money";
  if (/فروش|مشتری جذب|تبلیغ|بازاریابی|اینستا|شبکه اجتماعی|کمپین/.test(t)) return "sales";
  if (/سایت|فروشگاه|اپ|محصول|ساخت|وب|پیج.*فروش|فروشگاه آنلاین/.test(t)) return "product";
  if (/رقیب|رقبا|بازار|تحقیق|پژوهش/.test(t)) return "market";
  if (/محتوا|کپشن|پست|استوری|رنگ|هویت/.test(t)) return "content";
  return "start";
}

/* ---------- مغز نمایشی (بدون کلید هم کار می‌کند) ---------- */
const CORE = {
  leader: [
    "اول باید تصویر دقیق بسازیم: {biz} دقیقاً برای چه کسی است و چه مسئله‌ای را حل می‌کند؟ تا این جمله روشن نباشد، نه تبلیغ معنا دارد، نه ساخت محصول.",
    "تقسیم کار روشن این است: پژوهش مشتری و رقبا را مشخص کند، بازاریابی اولین کانال جذب را پیشنهاد دهد، سازنده نسخه ساده را بچیند و مالی هزینه شروع را روی کاغذ بیاورد.",
    "من آخر کار خروجی‌ها را جمع می‌کنم و فقط سه اولویت نگه می‌داریم؛ بقیه می‌رود صف بعدی تا تمرکز تیم نریزد."
  ],
  research: [
    "برای {biz} اول مشتری واقعی پیدا کنیم، نه مشتری فرضی؛ با ده نفر از آدم‌هایی که همین مشکل را دارند حرف بزنیم و جمله‌های خودشان را یادداشت کنیم.",
    "سه رقیب نزدیک را کنار هم بگذاریم: چه می‌فروشند، قیمت‌شان چقدر است و مشتری از چه چیزشان ناراضی است؟ همان شکاف‌ها فرصت ما هستند.",
    "هر ادعا درباره بازار باید با یک عدد یا یک نقل‌قول واقعی پشتیبانی شود؛ حدس را از همان اول از واقعیت جدا می‌کنیم."
  ],
  marketing: [
    "اولین مشتری از یک کانال مشخص می‌آید، نه از همه‌جا هم‌زمان؛ یک کانال را انتخاب می‌کنیم، دو هفته روی آن تمرکز می‌کنیم و نتیجه را می‌سنجیم.",
    "برای {idea} باید یک پیشنهاد روشن بسازیم: برای چه کسی، چه نتیجه‌ای و تا کی؛ بعد محتوا را دور همان بچینیم، نه دور سلیقه خودمان.",
    "محتوای هفته اول را از حرف‌های واقعی مشتری درمی‌آوریم: یک درد مشخص، یک راه‌حل ساده و یک دعوت روشن به اقدام."
  ],
  builder: [
    "نسخه اول باید کوچک‌ترین چیزی باشد که یک آدم حاضر است برایش پول بدهد، نه کامل‌ترین نسخه. صفحه معرفی، راه تماس و پرداخت ساده، همین امروز قابل ساختن است.",
    "ساخت را با ابزارهای آماده شروع می‌کنیم تا پول و زمان نسوزد؛ وقتی مشتری واقعی آمد، همان نسخه را تمیزتر و سریع‌تر می‌کنیم.",
    "قبل از هر قابلیت اضافه می‌پرسیم: این کار امروز فروش را جلو می‌برد یا فقط خودمان خوشمان می‌آید؟"
  ],
  finance: [
    "هزینه شروع {biz} را به سه بخش تقسیم می‌کنیم: هزینه ثابت ماهانه، هزینه هر فروش، و بودجه تست تبلیغات. عددها باید روی کاغذ بیایند، نه در هوا بمانند.",
    "قیمت را از هزینه شروع نکن؛ از ارزشی شروع کن که مشتری حس می‌کند، بعد چک کن حاشیه سودت زنده می‌ماند یا نه.",
    "یک بودجه آزمایشی کوچک برای اولین فروش کنار می‌گذاریم؛ اگر جواب نداد همان‌جا متوقفش می‌کنیم و سراغ کانال بعدی می‌رویم."
  ],
  content: [
    "هر محتوا باید یک کار مشخص انجام دهد: مشتری را با ما آشنا کند، اعتماد بسازد یا به خرید برساند؛ محتوای «فقط برای پر کردن صفحه» نمی‌سازیم.",
    "سه ستون محتوا پیشنهاد می‌دهم: آموزش کوتاه، پشت صحنه کار واقعی ما، و اثبات نتیجه با نمونه واقعی مشتری.",
    "از سؤال‌های پرتکرار مشتری شروع کنیم؛ همان‌ها هم محتوا هستند، هم آماده‌سازی پاسخ برای فروش."
  ],
  support: [
    "اولین خریدارها مهم‌ترین معلم‌های ما هستند؛ هر سؤال و اعتراضشان را همان روز ثبت می‌کنیم و آخر هفته الگوها را با هم بررسی می‌کنیم.",
    "پاسخ سریع و محترمانه نصف نارضایتی را همان اول حل می‌کند؛ برای سؤال‌های پرتکرار متن آماده می‌سازیم تا چیزی از قلم نیفتد."
  ]
};
const CHECK = {
  leader: "چک‌لیست امروز من:\n• یک جمله روشن درباره مشتری و مسئله\n• سه اولویت، نه بیشتر\n• برای هر اولویت یک مالک مشخص",
  research: "قدم‌های بعدی پژوهش:\n• فهرست ۱۰ مشتری بالقوه برای گفت‌وگو\n• جدول مقایسه ۳ رقیب نزدیک\n• سه جمله واقعی از درد مشتری",
  marketing: "قدم‌های بعدی بازاریابی:\n• انتخاب یک کانال جذب اصلی\n• سه محتوای اول هفته\n• یک دعوت روشن به اقدام در هر محتوا",
  builder: "قدم‌های بعدی ساخت:\n• صفحه معرفی ساده محصول\n• راه تماس و سفارش مشخص\n• تست با اولین مشتری واقعی",
  finance: "قدم‌های بعدی مالی:\n• جدول هزینه‌های شروع و هزینه هر فروش\n• نقطه سربه‌سر تقریبی\n• سقف بودجه تست، قبل از خرج کردن",
  content: "تقویم محتوای اول:\n• یک آموزش کوتاه و کاربردی\n• یک پشت صحنه واقعی\n• یک نمونه نتیجه مشتری",
  support: "قدم‌های پشتیبانی:\n• دفتر ثبت سؤال و اعتراض مشتری\n• متن آماده برای پرتکرارها\n• پیگیری خریدارهای اول تا رضایت کامل"
};
const NEXTSTEP = {
  money: "قیمت سه رقیب و هزینه‌های خودمان را در یک جدول کنار هم بنویسیم.",
  sales: "یک کانال جذب انتخاب کنیم و سه محتوای اول را آماده کنیم.",
  product: "نسخه ساده صفحه فروش را بالا بیاوریم و با اولین مشتری تست کنیم.",
  market: "فهرست ۱۰ مشتری بالقوه و ۳ رقیب نزدیک را آماده کنیم.",
  content: "تقویم محتوای هفته اول را با سه ستون مشخص بنویسیم.",
  start: "سه اولویت این هفته را مشخص کنیم و برای هرکدام یک مالک تعیین کنیم."
};

function demoReply(agent, userText, ctx) {
  const cat = categoryOf(agent);
  const biz = (ctx.settings.businessName || "").trim() || "کسب‌وکارتان";
  const idea = (ctx.settings.businessIdea || "").trim() || "محصولتان";
  const fill = (s) => s.replaceAll("{biz}", biz).replaceAll("{idea}", idea);
  const core = (CORE[cat] || CORE.leader).map(fill);
  const topic = topicOf(userText);
  const h = hash(agent.id + userText);

  let opener;
  if (ctx.prevName) {
    const opts = [
      `حرف ${ctx.prevName} را کامل می‌کنم:`,
      `با حرف ${ctx.prevName} موافقم؛ از زاویه من یک تکه دیگر هم هست:`,
      `ادامه حرف ${ctx.prevName}:`
    ];
    opener = opts[h % opts.length];
  } else if (agent.tone === "خودمونی") opener = "ببین، ساده‌اش اینه:";
  else if (agent.tone === "صریح") opener = "مستقیم می‌رم سر اصل مطلب:";
  else if (agent.tone === "طنزآمیز") opener = "خب، بدون حاشیه و بدون تشریفات:";
  else if (agent.tone === "آرام") opener = "به‌آرامی و قدم‌به‌قدم:";
  else opener = "در این باره:"; 

  const segments = [opener, ...core];
  const style = agent.style || "متوسط";
  let out;
  if (agent.id === "leader" && ctx.isLast) {
    out = `جمع‌بندی من:\n${core[0]}\nکار پیشنهادی: ${NEXTSTEP[topic]}`;
    if (style === "مفصل") out += `\n${CHECK.leader}`;
  } else if (style === "کوتاه") {
    out = segments.slice(0, 2).join(" ");
  } else if (style === "مفصل") {
    out = segments.join("\n") + "\n" + (CHECK[cat] || CHECK.leader);
  } else {
    out = segments.slice(0, 3).join(" ");
  }
  if (style !== "کوتاه" && Number(agent.risk) >= 70) out += "\nپیشنهاد جسورانه من: با یک تست کوچک و ارزان شروع کنیم؛ اگر جواب گرفت، سریع بزرگش می‌کنیم.";
  if (style !== "کوتاه" && Number(agent.detail) >= 75 && agent.id !== "leader") out += "\nمعیار سنجش: تا پایان هفته باید یک عدد واقعی داشته باشیم، نه فقط نظر و حدس.";
  if (agent.instruction && style === "مفصل") out += `\nدستور اختصاصی من: ${agent.instruction}`;
  return out;
}

/* ---------- پرامپت و فراخوانی مدل واقعی ---------- */
function buildSystemPrompt(agent, settings) {
  const toneGuide = {
    "رسمی": "لحن رسمی، مؤدب و حرفه‌ای داشته باش.",
    "خودمونی": "لحن خودمانی، گرم و ساده داشته باش؛ مثل یک همکار صمیمی حرف بزن.",
    "صریح": "لحن صریح و مستقیم داشته باش؛ بدون حاشیه، شفاف بگو چه کار باید کرد.",
    "طنزآمیز": "لحن شوخ و سرزنده داشته باش، اما محتوا جدی و کاربردی بماند.",
    "آرام": "لحن آرام، دقیق و گام‌به‌گام داشته باش."
  }[agent.tone] || "";
  const words = agent.style === "کوتاه" ? 70 : agent.style === "مفصل" ? 230 : 130;
  const traits = [];
  if (agent.energy >= 70) traits.push("پرانرژی و مشتاق");
  else if (agent.energy <= 35) traits.push("کم‌حرف و متمرکز");
  if (agent.creativity >= 70) traits.push("خلاق و ایده‌پرداز");
  if (agent.risk >= 65) traits.push("ریسک‌پذیر و آماده تست‌های جسورانه");
  else if (agent.risk <= 30) traits.push("محتاط و واقع‌بین");
  if (agent.detail >= 75) traits.push("دقیق و عدد‌محور");
  return [
    `تو «${agent.name}» هستی، ${agent.role} یک شرکت نوپا. کار تخصصی تو: ${agent.job}.`,
    toneGuide,
    traits.length ? `ویژگی‌های شخصیتی‌ات: ${traits.join("، ")}.` : "",
    agent.instruction ? `دستور اختصاصی کارفرما برای تو: ${agent.instruction}` : "",
    `فقط به فارسی روان پاسخ بده (اصطلاح‌های تخصصی انگلیسی در صورت نیاز اشکالی ندارد). حداکثر حدود ${words} کلمه.`,
    "فقط از زاویه تخصص خودت حرف بزن و اگر لازم شد با اسم، به حرف همکارت که قبل از تو صحبت کرده اشاره کن.",
    "عدد یا آمار جعلی نساز؛ اگر داده واقعی نداری بگو باید بررسی شود.",
    "در پایان، اگر قدم عملی مشخصی هست، یک خط با پیشوند «کار پیشنهادی:» بنویس."
  ].filter(Boolean).join("\n");
}

async function fetchTimeout(url, opts, ms = 30000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  finally { clearTimeout(t); }
}

async function aiChat(env, settings, messages, maxTokens = 650) {
  const provider = settings.provider || "demo";
  const tryCF = async () => {
    if (!env.AI) throw new Error("Workers AI روی این استقرار فعال نیست");
    const res = await env.AI.run(settings.cfModel || "@cf/google/gemma-4-26b-a4b-it", { messages, max_tokens: maxTokens });
    const text = typeof res === "string" ? res : (res?.response || res?.choices?.[0]?.message?.content || "");
    if (!text) throw new Error("پاسخ خالی از Workers AI");
    return text;
  };
  const tryGemini = async () => {
    if (!settings.geminiKey) throw new Error("کلید Gemini ثبت نشده");
    const r = await fetchTimeout("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${settings.geminiKey}` },
      body: JSON.stringify({ model: settings.geminiModel || "gemini-helium", messages, max_tokens: maxTokens })
    });
    if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const d = await r.json();
    const text = d?.choices?.[0]?.message?.content || "";
    if (!text) throw new Error("پاسخ خالی از Gemini");
    return text;
  };
  const tryOR = async () => {
    if (!settings.openrouterKey) throw new Error("کلید OpenRouter ثبت نشده");
    const r = await fetchTimeout("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${settings.openrouterKey}`, "x-title": "Agent Team 5" },
      body: JSON.stringify({ model: settings.openrouterModel || "openrouter/free", messages, max_tokens: maxTokens })
    });
    if (!r.ok) throw new Error(`OpenRouter ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const d = await r.json();
    const text = d?.choices?.[0]?.message?.content || "";
    if (!text) throw new Error("پاسخ خالی از OpenRouter");
    return text;
  };
  if (provider === "cloudflare") return tryCF();
  if (provider === "gemini") return tryGemini();
  if (provider === "openrouter") return tryOR();
  if (provider === "auto") {
    const tries = [];
    if (env.AI) tries.push(tryCF);
    if (settings.geminiKey) tries.push(tryGemini);
    if (settings.openrouterKey) tries.push(tryOR);
    let lastErr;
    for (const fn of tries) { try { return await fn(); } catch (e) { lastErr = e; } }
    throw lastErr || new Error("هیچ مدلی تنظیم نشده");
  }
  throw new Error("حالت نمایشی");
}

async function tavilyContext(settings, query) {
  if (!settings.tavilyKey) return "";
  try {
    const r = await fetchTimeout("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${settings.tavilyKey}` },
      body: JSON.stringify({ query: `${query} ${settings.businessIdea || ""}`.trim(), max_results: 4, search_depth: "basic", include_answer: true })
    }, 20000);
    if (!r.ok) return "";
    const d = await r.json();
    const parts = [];
    if (d.answer) parts.push(`خلاصه جست‌وجو: ${String(d.answer).slice(0, 400)}`);
    for (const x of (d.results || []).slice(0, 4)) parts.push(`• ${x.title} — ${String(x.content || "").slice(0, 220)} (${x.url || ""})`);
    return parts.join("\n");
  } catch { return ""; }
}

/* ---------- Durable Object: اتاق تیم ---------- */
export class TeamRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this._state = null;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, ts INTEGER, agent TEXT, kind TEXT, text TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, ts INTEGER, owner TEXT, title TEXT, status TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS logs (id TEXT PRIMARY KEY, ts INTEGER, text TEXT)`);
  }

  q(sql, ...params) {
    const cur = this.sql.exec(sql, ...params);
    return cur.toArray ? cur.toArray() : Array.from(cur);
  }

  getState() {
    if (this._state) return this._state;
    const rows = this.q(`SELECT v FROM kv WHERE k = 'state'`);
    if (rows.length && rows[0].v) {
      try { this._state = { ...defaultState(), ...JSON.parse(rows[0].v) }; return this._state; } catch { /* ignore */ }
    }
    this._state = defaultState();
    this.saveState();
    return this._state;
  }

  saveState() {
    this.sql.exec(`INSERT OR REPLACE INTO kv (k, v) VALUES ('state', ?)`, JSON.stringify(this._state));
  }

  async ensureAlarm() {
    try {
      const cur = await this.ctx.storage.getAlarm();
      if (!cur) await this.ctx.storage.setAlarm(now() + 60_000);
    } catch { /* ignore */ }
  }

  log(text) {
    this.sql.exec(`INSERT OR REPLACE INTO logs (id, ts, text) VALUES (?, ?, ?)`, uid(), now(), String(text).slice(0, 300));
    this.sql.exec(`DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY ts DESC LIMIT 200)`);
  }

  addMessage(agentId, kind, text) {
    const m = { id: uid(), ts: now(), agent: agentId, kind, text: String(text).slice(0, 6000) };
    this.sql.exec(`INSERT OR REPLACE INTO messages (id, ts, agent, kind, text) VALUES (?, ?, ?, ?, ?)`, m.id, m.ts, m.agent, m.kind, m.text);
    return m;
  }

  lastMessages(n = 40) {
    const rows = this.q(`SELECT * FROM messages ORDER BY ts DESC LIMIT ?`, [n]);
    return rows.reverse();
  }

  allTasks() {
    return this.q(`SELECT * FROM tasks ORDER BY status = 'done', ts ASC`).map(r => ({ id: r.id, ts: r.ts, owner: r.owner, title: r.title, status: r.status }));
  }

  addTask(owner, title) {
    const t = { id: uid(), ts: now(), owner: owner || "leader", title: String(title).trim().slice(0, 240), status: "todo" };
    if (!t.title) return null;
    this.sql.exec(`INSERT OR REPLACE INTO tasks (id, ts, owner, title, status) VALUES (?, ?, ?, ?, ?)`, t.id, t.ts, t.owner, t.title, t.status);
    return t;
  }

  publicSettings(s) {
    return {
      provider: s.provider,
      geminiModel: s.geminiModel, hasGeminiKey: !!s.geminiKey,
      openrouterModel: s.openrouterModel, hasOpenrouterKey: !!s.openrouterKey,
      cfModel: s.cfModel, hasTavilyKey: !!s.tavilyKey,
      businessName: s.businessName || "", businessIdea: s.businessIdea || ""
    };
  }

  publicState() {
    const st = this.getState();
    return {
      agents: st.agents,
      messages: this.lastMessages(150),
      tasks: this.allTasks(),
      logs: this.q(`SELECT * FROM logs ORDER BY ts DESC LIMIT 30`).reverse(),
      night: st.night,
      settings: this.publicSettings(st.settings),
      serverTime: now()
    };
  }

  pickSpeakers(text, target, mode, agents) {
    const byId = (id) => agents.find(a => a.id === id && a.enabled !== false);
    if (mode === "night") return [byId("researcher"), byId("leader")].filter(Boolean);
    if (mode === "meeting") return ["researcher", "marketer", "builder", "finance", "leader"].map(byId).filter(Boolean);
    if (target && target !== "team") { const a = byId(target); if (a) return [a]; }
    const defs = [
      ["researcher", /بازار|رقیب|مشتری|تحقیق|پژوهش|آمار|روند/],
      ["marketer", /فروش|تبلیغ|محتوا|اینستا|شبکه|برند|کمپین|جذب/],
      ["builder", /سایت|فروشگاه|اپ|محصول|وب|ساخت|توسعه|پیج/],
      ["finance", /قیمت|هزینه|بودجه|سود|پول|درآمد|مالی|سرمایه/]
    ];
    const scored = defs.map(([id, re]) => ({ id, score: re.test(text) ? 2 : 0.4 })).sort((a, b) => b.score - a.score);
    const chosen = scored.slice(0, 2).map(x => byId(x.id)).filter(Boolean);
    const leader = byId("leader");
    const out = [...chosen];
    if (leader && !out.includes(leader)) out.push(leader);
    return out.length ? out : [leader || agents[0]].filter(Boolean);
  }

  async generateReplies(text, target, mode) {
    const st = this.getState();
    const settings = st.settings;
    const speakers = this.pickSpeakers(text, target, mode, st.agents);
    const nameOf = (id) => id === "user" ? "کارفرما" : (st.agents.find(a => a.id === id)?.name || id);
    const history = this.lastMessages(10).map(m => `${nameOf(m.agent)}: ${m.text}`).join("\n").slice(-3500);
    const searchCtx = speakers.some(a => a.id === "researcher") ? await tavilyContext(settings, text) : "";
    const bizLine = `نام کسب‌وکار: ${settings.businessName || "مشخص نشده"}\nایده کسب‌وکار: ${settings.businessIdea || "مشخص نشده"}`;

    const created = [];
    const newTasks = [];
    for (let i = 0; i < speakers.length; i++) {
      const agent = speakers[i];
      const prev = created[created.length - 1];
      const isLast = i === speakers.length - 1;
      let reply = "";
      if ((settings.provider || "demo") !== "demo") {
        const round = created.map(c => `${nameOf(c.agent)}: ${c.text}`).join("\n");
        const messages = [
          { role: "system", content: buildSystemPrompt(agent, settings) },
          { role: "user", content: `${bizLine}\n\nگفت‌وگوی قبلی:\n${history}${round ? "\n" + round : ""}\n\nپیام کارفرما: ${text}\n\nحالا نوبت توست (${agent.name}). فقط در نقش خودت جواب بده${searchCtx && agent.id === "researcher" ? ".\n\nنتایج جست‌وجوی امروز که می‌توانی به آن‌ها استناد کنی:\n" + searchCtx : "."}` }
        ];
        try {
          reply = await aiChat(this.env, settings, messages, agent.style === "کوتاه" ? 320 : agent.style === "مفصل" ? 900 : 600);
        } catch (e) {
          this.log(`خطای مدل برای ${agent.name}: ${String(e.message || e).slice(0, 140)}`);
          reply = "";
        }
      }
      if (!reply.trim()) {
        reply = demoReply(agent, text, { settings, prevName: prev ? nameOf(prev.agent) : null, isLast });
      }
      const msg = { agentId: agent.id, kind: mode === "night" ? "auto" : mode === "meeting" ? "meeting" : "chat", text: reply.trim().slice(0, 4000) };
      created.push(msg);
      const taskLines = [...msg.text.matchAll(/کار پیشنهادی:\s*(.+)/g)].slice(0, 2);
      for (const m of taskLines) {
        const t = this.addTask(agent.id, m[1].trim());
        if (t) newTasks.push(t);
      }
    }
    for (const c of created) this.addMessage(c.agentId, c.kind, c.text);
    if (created.length) this.log(`گفت‌وگو اجرا شد (${mode || "chat"}) با ${created.length} پیام از تیم.`);
    return { replies: created, tasks: newTasks };
  }

  async autonomousStep() {
    const st = this.getState();
    const dayIdx = Math.floor(now() / 86400000);
    const topic = NIGHT_TOPICS[dayIdx % NIGHT_TOPICS.length];
    const text = `گزارش خودکار شبانه: امروز روی «${topic}» تمرکز کن، یک مشاهده مشخص بده و یک قدم عملی پیشنهاد بده.`;
    await this.generateReplies(text, "team", "night");
    st.night.lastRun = now();
    this.saveState();
    this.log(`نوبت خودکار شبانه انجام شد: ${topic}`);
  }

  async alarm() {
    const st = this.getState();
    try {
      if (st.night.enabled) await this.autonomousStep();
    } catch (e) {
      this.log(`خطا در نوبت خودکار: ${String(e.message || e).slice(0, 160)}`);
    } finally {
      const st2 = this.getState();
      if (st2.night.enabled) {
        const delay = Math.max(60_000, (Number(st2.night.intervalH) || 6) * 3600_000);
        try { await this.ctx.storage.setAlarm(now() + delay); } catch { /* ignore */ }
      }
    }
  }

  mergeSettings(patch) {
    const st = this.getState();
    const s = st.settings;
    const keyFields = ["geminiKey", "openrouterKey", "tavilyKey"];
    for (const k of keyFields) {
      const v = patch[k];
      if (typeof v === "string" && v.trim() && !/^[•*]+$/.test(v.trim())) s[k] = v.trim().slice(0, 300);
    }
    if (PROVIDERS.includes(patch.provider)) s.provider = patch.provider;
    if (typeof patch.geminiModel === "string" && patch.geminiModel.trim()) s.geminiModel = patch.geminiModel.trim().slice(0, 120);
    if (typeof patch.openrouterModel === "string" && patch.openrouterModel.trim()) s.openrouterModel = patch.openrouterModel.trim().slice(0, 160);
    if (typeof patch.cfModel === "string" && patch.cfModel.trim()) s.cfModel = patch.cfModel.trim().slice(0, 160);
    if (typeof patch.businessName === "string") s.businessName = patch.businessName.trim().slice(0, 120);
    if (typeof patch.businessIdea === "string") s.businessIdea = patch.businessIdea.trim().slice(0, 300);
    if (patch.night && typeof patch.night === "object") {
      st.night.enabled = !!patch.night.enabled;
      const h = Number(patch.night.intervalH);
      if ([1, 3, 6, 12, 24].includes(h)) st.night.intervalH = h;
    }
    this.saveState();
    return s;
  }

  async handle(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    const st = this.getState();

    if (path === "/wakeup") {
      await this.ensureAlarm();
      return json({ ok: true });
    }
    if (req.method === "GET" && path === "/state") return json({ ok: true, state: this.publicState() });

    if (req.method === "POST") {
      let body = {};
      try { body = await req.json(); } catch { body = {}; }

      if (path === "/chat") {
        const mode = ["chat", "meeting", "night"].includes(body.mode) ? body.mode : "chat";
        let text = str(body.text, 2000);
        if (mode === "meeting" && !text) text = "برای راه‌اندازی کسب‌وکار من، یک برنامه عملی ۷ روزه بچینید و وظیفه هر نفر را مشخص کنید.";
        if (mode === "night" && !text) text = "یک گزارش کوتاه از وضعیت و قدم بعدی بده.";
        if (!text) return json({ ok: false, error: "متن خالی است" }, 400);
        if (mode !== "night") this.addMessage("user", mode, text);
        const { replies, tasks } = await this.generateReplies(text, str(body.target, 40) || "team", mode);
        if (mode === "night") { st.night.lastRun = now(); this.saveState(); }
        return json({ ok: true, replies, tasks, state: this.publicState() });
      }

      if (path === "/agent") {
        const a = body.agent || {};
        const idx = st.agents.findIndex(x => x.id === a.id);
        if (idx < 0) return json({ ok: false, error: "ایجنت پیدا نشد" }, 400);
        const cur = st.agents[idx];
        const next = { ...cur };
        if (a.name) next.name = str(a.name, 30) || cur.name;
        if (a.role) next.role = str(a.role, 60) || cur.role;
        if (a.job) next.job = str(a.job, 140) || cur.job;
        if (TONES.includes(a.tone)) next.tone = a.tone;
        if (STYLES.includes(a.style)) next.style = a.style;
        next.energy = clampN(a.energy, 0, 100, cur.energy);
        next.creativity = clampN(a.creativity, 0, 100, cur.creativity);
        next.risk = clampN(a.risk, 0, 100, cur.risk);
        next.detail = clampN(a.detail, 0, 100, cur.detail);
        if (typeof a.instruction === "string") next.instruction = a.instruction.trim().slice(0, 500);
        if (typeof a.color === "string" && /^#[0-9a-fA-F]{6}$/.test(a.color)) next.color = a.color;
        if (typeof a.enabled === "boolean") next.enabled = a.enabled;
        st.agents[idx] = next;
        this.saveState();
        this.log(`شخصیت ${next.name} به‌روز شد.`);
        return json({ ok: true, state: this.publicState() });
      }

      if (path === "/settings") {
        this.mergeSettings(body.settings || {});
        const st2 = this.getState();
        if (st2.night.enabled) await this.ensureAlarm();
        return json({ ok: true, state: this.publicState() });
      }

      if (path === "/task") {
        const owner = st.agents.some(a => a.id === body.ownerId) ? body.ownerId : "leader";
        const t = this.addTask(owner, str(body.title, 240));
        return json({ ok: !!t, task: t, state: this.publicState() });
      }
      if (path === "/task/update") {
        const status = ["todo", "doing", "done"].includes(body.status) ? body.status : "todo";
        this.sql.exec(`UPDATE tasks SET status = ? WHERE id = ?`, status, str(body.id, 80));
        return json({ ok: true, state: this.publicState() });
      }
      if (path === "/task/delete") {
        this.sql.exec(`DELETE FROM tasks WHERE id = ?`, str(body.id, 80));
        return json({ ok: true, state: this.publicState() });
      }
      if (path === "/reset") {
        this.sql.exec(`DELETE FROM messages`);
        this.sql.exec(`DELETE FROM tasks`);
        this.sql.exec(`DELETE FROM logs`);
        this._state = defaultState();
        this.saveState();
        this.log("تیم ریست شد و به حالت پیش‌فرض برگشت.");
        return json({ ok: true, state: this.publicState() });
      }
    }
    return json({ ok: false, error: "مسیر پیدا نشد: " + path }, 404);
  }

  async fetch(req) {
    try { return await this.handle(req); }
    catch (e) { return json({ ok: false, error: String(e?.message || e).slice(0, 300) }, 500); }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (!env.TEAM) return json({ ok: false, error: "Durable Object binding تنظیم نشده" }, 500);
      const stub = env.TEAM.get(env.TEAM.idFromName("main"));
      const doUrl = "https://do" + url.pathname.slice(4) + url.search;
      const init = { method: request.method, headers: request.headers };
      if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
      return stub.fetch(new Request(doUrl, init));
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Assets binding missing", { status: 500 });
  },
  async scheduled(event, env) {
    try {
      const stub = env.TEAM.get(env.TEAM.idFromName("main"));
      await stub.fetch("https://do/wakeup");
    } catch { /* ignore */ }
  }
};
