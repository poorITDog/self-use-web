/**
 * Pure helpers shared with Node tests (keep in sync with solara.js).
 */

export function pad(n) {
  return String(n).padStart(2, "0");
}

export function dateKey(d) {
  const x = d instanceof Date ? d : new Date(d);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

export function parseKey(k) {
  const p = k.split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2]);
}

export function startOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

export function addMonths(d, n) {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

export function defaultState() {
  return {
    version: 1,
    syncUpdatedAt: 0,
    // Last remote revision we successfully fetched/merged (git-like upstream tip).
    syncBaseAt: 0,
    settings: {
      theme: "sunshine",
      photoDataUrl: "",
      palette: [],
      cloudUrl: "",
      cloudToken: "",
      googleClientId: "",
      googleConnected: false,
      autoSync: true,
      focusMin: 25,
      breakMin: 5,
      currencyLabel: "HKD",
      walletBaseSavings: 0,
      walletSavingsMonth: "",
      calShowHabits: true,
      calShowCountdowns: true,
      habitsBoardMode: "month",
      notifyEnabled: false,
      notifyHabits: true,
      notifyEvents: true,
      focusSoundEnabled: true,
    },
    habits: [],
    checkins: [],
    blocks: [],
    countdowns: [],
    focusSessions: [],
    goals: [],
    events: [],
    dayEntries: [],
    tasks: [],
    walletRules: [],
    transactions: [],
    // id → deletedAt — keeps hard deletes from resurrecting on union merge
    tombstones: {},
  };
}

export function normalizeState(data) {
  const base = defaultState();
  if (!data || typeof data !== "object") return base;
  const out = { ...base, ...data };
  out.settings = { ...base.settings, ...(data.settings || {}) };
  if (out.settings.focusSoundEnabled === undefined) out.settings.focusSoundEnabled = true;
  if (out.settings.notifyEvents === undefined) out.settings.notifyEvents = true;
  for (const k of [
    "habits",
    "checkins",
    "blocks",
    "countdowns",
    "focusSessions",
    "goals",
    "events",
    "dayEntries",
    "tasks",
    "walletRules",
    "transactions",
  ]) {
    if (!Array.isArray(out[k])) out[k] = [];
  }
  out.settings.walletBaseSavings = roundMoney(Number(out.settings.walletBaseSavings) || 0);
  out.settings.walletSavingsMonth = /^\d{4}-\d{2}$/.test(String(out.settings.walletSavingsMonth || ""))
    ? String(out.settings.walletSavingsMonth)
    : "";
  out.dayEntries = out.dayEntries.map((d) => normalizeDayEntry(d));
  out.events = out.events.map((ev) =>
    Object.assign({ repeat: "none", until: "", note: "", allDay: false }, ev || {}, {
      repeat: (ev && ev.repeat) || "none",
      until: (ev && ev.until) || "",
    })
  );
  out.goals = out.goals.map((g) => normalizeGoal(g));
  out.tasks = (out.tasks || []).map(normalizeTask).filter((t) => t && t.id && t.title);
  out.walletRules = (out.walletRules || [])
    .map(normalizeWalletRule)
    .filter((r) => r && r.id && r.title);
  out.transactions = (out.transactions || [])
    .map(normalizeTransaction)
    .filter((tx) => tx && tx.id && tx.title);
  out.syncUpdatedAt = Number(out.syncUpdatedAt) || 0;
  out.syncBaseAt = Number(out.syncBaseAt) || 0;
  out.tombstones = data.tombstones && typeof data.tombstones === "object" ? data.tombstones : {};
  return out;
}

// Does a calendar appointment (not a habit) occur on YYYY-MM-DD?
export function eventOccursOn(ev, key) {
  if (!ev || !ev.date || !key) return false;
  const repeat = ev.repeat || "none";
  if (key < ev.date) return false;
  if (ev.until && key > ev.until) return false;
  if (repeat === "none") return ev.date === key;
  if (repeat === "daily") return true;
  const start = parseKey(ev.date);
  const cur = parseKey(key);
  if (repeat === "weekly") return start.getDay() === cur.getDay();
  if (repeat === "monthly") return start.getDate() === cur.getDate();
  if (repeat === "yearly") {
    return start.getMonth() === cur.getMonth() && start.getDate() === cur.getDate();
  }
  return ev.date === key;
}

export function eventRepeatLabel(repeat) {
  const map = {
    none: "",
    daily: "每日",
    weekly: "每週",
    monthly: "每月",
    yearly: "每年",
  };
  return map[repeat || "none"] || "";
}

/** Normalize one goal log point: { id, date, value, note, updatedAt }. */
export function normalizeGoalLog(raw) {
  const d = raw || {};
  const id = String(d.id || "").trim();
  const date = String(d.date || "").trim();
  const val = Number(d.value);
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(val)) return null;
  return {
    id,
    date,
    value: Math.round(val * 100) / 100,
    note: String(d.note || "").trim(),
    updatedAt: Number(d.updatedAt) || 0,
  };
}

/** Normalize one goal: hours/count units, cert/outcome types, direction, progress logs, achievements. */
export function normalizeGoal(g) {
  const raw = g || {};
  let unitMode = raw.unitMode || "";
  const unitRaw = String(raw.unit || "").trim();
  if (!unitMode) {
    if (unitRaw === "小時" || unitRaw === "hours" || unitRaw === "hr" || unitRaw === "小時數") {
      unitMode = "hours";
    } else if (!unitRaw || unitRaw === "次" || unitRaw === "count") {
      unitMode = "count";
    } else {
      unitMode = "custom";
    }
  }
  let unit = unitRaw;
  if (unitMode === "hours") unit = unit || "小時";
  if (unitMode === "count") unit = unit || "次";
  const direction = raw.direction === "down" ? "down" : "up";
  const finishedAt = raw.finishedAt ? Number(raw.finishedAt) || null : null;
  const createdAt = Number(raw.createdAt) || Number(raw.updatedAt) || null;
  const logs = Array.isArray(raw.logs)
    ? raw.logs.map(normalizeGoalLog).filter(Boolean).sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return (a.updatedAt || 0) - (b.updatedAt || 0);
      })
    : [];
  const rawStart = raw.startValue;
  const startValue = rawStart !== undefined && rawStart !== null && rawStart !== "" && Number.isFinite(Number(rawStart))
    ? Math.round(Number(rawStart) * 100) / 100
    : null;
  const targetVal = Number(raw.target);
  const target = direction === "down"
    ? (Number.isFinite(targetVal) ? Math.max(0, Math.round(targetVal * 100) / 100) : 0)
    : Math.max(1, Number.isFinite(targetVal) ? targetVal : 1);
  return Object.assign(
    {
      habitId: "",
      unit: "",
      unitMode: "count",
      direction: "up",
      startValue: null,
      logs: [],
      current: 0,
      target: 1,
      kind: "short",
      goalType: "general",
      outcome: "",
      finishedAt: null,
      createdAt: null,
      color: "",
      lastBumpKey: "",
      lastBumpAmount: 0,
    },
    raw,
    {
      habitId: raw.habitId || "",
      unitMode,
      unit,
      direction,
      startValue,
      logs,
      goalType: raw.goalType || "general",
      outcome: raw.outcome || "",
      finishedAt,
      createdAt,
      color: raw.color || "",
      lastBumpKey: raw.lastBumpKey || "",
      lastBumpAmount: Number(raw.lastBumpAmount) || 0,
      current: Number.isFinite(Number(raw.current)) ? Math.round(Number(raw.current) * 100) / 100 : 0,
      target,
    }
  );
}

export function goalProgressPct(g) {
  if (!g) return 0;
  const cur = Number(g.current) || 0;
  const tgt = Number(g.target) || 0;
  if (g.direction === "down") {
    if (cur <= tgt) return 100;
    const start = g.startValue != null
      ? Number(g.startValue)
      : (g.logs && g.logs.length ? Number(g.logs[0].value) : cur);
    if (!(start > tgt)) return 0;
    return Math.max(0, Math.min(100, Math.round(((start - cur) / (start - tgt)) * 100)));
  }
  return Math.max(0, Math.min(100, Math.round((cur / Math.max(1, tgt)) * 100)));
}

export function isGoalFinished(g) {
  return !!(g && g.finishedAt);
}

export function isGoalOpen(g) {
  return !isGoalFinished(g);
}

export function goalUnitLabel(g) {
  if (!g) return "";
  if (g.unitMode === "hours") return "小時";
  if (g.unitMode === "count") return "次";
  return g.unit || "";
}

export function goalTypeLabel(t) {
  if (t === "cert") return "證書";
  if (t === "outcome") return "成果";
  return "一般";
}

/** Mark finished when progress reaches target; returns true if newly finished. */
export function maybeFinishGoal(g, nowMs) {
  if (!g || g.finishedAt) return false;
  if (g.direction === "down") {
    if (Number(g.current) > Number(g.target || 0)) return false;
    g.finishedAt = nowMs != null ? nowMs : Date.now();
    return true;
  }
  if (Number(g.current) < Number(g.target || 1)) return false;
  g.current = Math.max(Number(g.current) || 0, Number(g.target) || 1);
  g.finishedAt = nowMs != null ? nowMs : Date.now();
  return true;
}

export function normalizeTask(raw) {
  const d = raw || {};
  const id = String(d.id || "").trim();
  const title = String(d.title || "").trim();
  if (!id || !title) return null;
  const done = !!d.done;
  let due = String(d.due || "");
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) due = "";
  const createdAt = Number(d.createdAt) || Number(d.updatedAt) || 0;
  const updatedAt = Number(d.updatedAt) || createdAt;
  let finishedAt = d.finishedAt == null || d.finishedAt === "" ? null : Number(d.finishedAt);
  if (done && !finishedAt) finishedAt = updatedAt || createdAt || Date.now();
  if (!done) finishedAt = null;
  return {
    id,
    title,
    done,
    due,
    note: String(d.note || ""),
    createdAt,
    updatedAt,
    finishedAt,
  };
}

export function openTasksSig(s) {
  return ((s && s.tasks) || [])
    .filter((t) => t && !t.done)
    .map((t) => t.id)
    .sort()
    .join("|");
}

export function roundMoney(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

export function monthKeyOf(d) {
  if (typeof d === "string" && /^\d{4}-\d{2}/.test(d)) return d.slice(0, 7);
  const x = d instanceof Date ? d : new Date(d || Date.now());
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`;
}

export function daysInMonth(ymKey) {
  const [y, m] = String(ymKey || "").split("-").map(Number);
  if (!y || !m) return 30;
  return new Date(y, m, 0).getDate();
}

export function countWeekdayInMonth(ymKey, weekday) {
  const [y, m] = String(ymKey || "").split("-").map(Number);
  if (!y || !m) return 4;
  const target = ((Number(weekday) % 7) + 7) % 7;
  const total = new Date(y, m, 0).getDate();
  let count = 0;
  for (let day = 1; day <= total; day++) {
    if (new Date(y, m - 1, day).getDay() === target) count++;
  }
  return count;
}

export function normalizeWalletRule(raw) {
  const d = raw || {};
  const id = String(d.id || "").trim();
  const title = String(d.title || "").trim();
  if (!id || !title) return null;
  const kind = d.kind === "income" ? "income" : "expense";
  const freq = ["monthly", "weekly", "daily", "yearly"].includes(d.freq) ? d.freq : "monthly";
  const amount = Math.max(0, roundMoney(Number(d.amount) || 0));
  const createdAt = Number(d.createdAt) || Number(d.updatedAt) || 0;
  const updatedAt = Number(d.updatedAt) || createdAt;
  const weekdayNum = Number(d.weekday);
  const weekday = Number.isInteger(weekdayNum) && weekdayNum >= 0 && weekdayNum <= 6 ? weekdayNum : 1;
  const monthNum = Number(d.monthOfYear);
  const monthOfYear = Number.isInteger(monthNum) && monthNum >= 1 && monthNum <= 12 ? monthNum : 1;
  const startMonth = /^\d{4}-\d{2}$/.test(String(d.startMonth || "")) ? String(d.startMonth) : "";
  const endMonth = /^\d{4}-\d{2}$/.test(String(d.endMonth || "")) ? String(d.endMonth) : "";
  return {
    id,
    kind,
    title,
    amount,
    freq,
    weekday,
    monthOfYear,
    startMonth,
    endMonth,
    active: d.active !== false,
    category: String(d.category || "").trim(),
    note: String(d.note || ""),
    createdAt,
    updatedAt,
  };
}

export function normalizeTransaction(raw) {
  const d = raw || {};
  const id = String(d.id || "").trim();
  const title = String(d.title || "").trim();
  if (!id || !title) return null;
  const kind = d.kind === "income" ? "income" : "expense";
  const amount = Math.max(0, roundMoney(Number(d.amount) || 0));
  const createdAt = Number(d.createdAt) || Number(d.updatedAt) || 0;
  const updatedAt = Number(d.updatedAt) || createdAt;
  let date = String(d.date || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    date = createdAt ? dateKey(createdAt) : "";
  }
  return {
    id,
    kind,
    title,
    amount,
    date,
    category: String(d.category || "").trim(),
    note: String(d.note || ""),
    createdAt,
    updatedAt,
  };
}

export function walletSig(s) {
  const rules = ((s && s.walletRules) || []).map((r) => `${r.id}:${r.updatedAt || 0}`).sort().join("|");
  const txs = ((s && s.transactions) || []).map((t) => `${t.id}:${t.updatedAt || 0}`).sort().join("|");
  return `${rules}#${txs}`;
}

export function ruleOccurrencesInMonth(rule, ymKey) {
  if (!rule || rule.active === false || !/^\d{4}-\d{2}$/.test(String(ymKey || ""))) return 0;
  if (rule.startMonth && ymKey < rule.startMonth) return 0;
  if (rule.endMonth && ymKey > rule.endMonth) return 0;
  if (rule.freq === "monthly") return 1;
  if (rule.freq === "daily") return daysInMonth(ymKey);
  if (rule.freq === "weekly") return countWeekdayInMonth(ymKey, rule.weekday);
  if (rule.freq === "yearly") {
    const m = Number(ymKey.split("-")[1]);
    return (Number(rule.monthOfYear) || 1) === m ? 1 : 0;
  }
  return 1;
}

export function walletMonthSummary(s, ymKey) {
  const ym = /^\d{4}-\d{2}$/.test(String(ymKey || "")) ? String(ymKey) : monthKeyOf(new Date());
  let fixedIncome = 0;
  let fixedExpense = 0;
  const ruleBreakdown = [];
  for (const r of (s && s.walletRules) || []) {
    if (!r) continue;
    const occ = ruleOccurrencesInMonth(r, ym);
    const monthTotal = roundMoney((Number(r.amount) || 0) * occ);
    if (r.kind === "income") fixedIncome = roundMoney(fixedIncome + monthTotal);
    else fixedExpense = roundMoney(fixedExpense + monthTotal);
    ruleBreakdown.push({ rule: r, occurrences: occ, monthTotal });
  }
  let oneTimeIncome = 0;
  let oneTimeExpense = 0;
  const monthTransactions = [];
  for (const tx of (s && s.transactions) || []) {
    if (!tx || !tx.date || tx.date.slice(0, 7) !== ym) continue;
    monthTransactions.push(tx);
    if (tx.kind === "income") oneTimeIncome = roundMoney(oneTimeIncome + (Number(tx.amount) || 0));
    else oneTimeExpense = roundMoney(oneTimeExpense + (Number(tx.amount) || 0));
  }
  monthTransactions.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });
  const totalIncome = roundMoney(fixedIncome + oneTimeIncome);
  const totalSpent = roundMoney(fixedExpense + oneTimeExpense);
  const monthLeft = roundMoney(totalIncome - totalSpent);
  const monthSaved = monthLeft > 0 ? monthLeft : 0;
  const usedFromSavings = monthLeft < 0 ? roundMoney(-monthLeft) : 0;
  const spentPct = totalIncome > 0 ? Math.round((totalSpent / totalIncome) * 100) : (totalSpent > 0 ? 100 : 0);
  return {
    ym,
    fixedIncome,
    fixedExpense,
    oneTimeIncome,
    oneTimeExpense,
    totalIncome,
    totalSpent,
    monthLeft,
    monthSaved,
    usedFromSavings,
    spentPct,
    ruleBreakdown,
    monthTransactions,
  };
}

export function walletEarliestMonth(s, fallbackYm) {
  const cfgMonth = s && s.settings && s.settings.walletSavingsMonth;
  if (cfgMonth && /^\d{4}-\d{2}$/.test(cfgMonth)) return cfgMonth;
  let earliest = "";
  for (const r of (s && s.walletRules) || []) {
    if (r && r.startMonth && /^\d{4}-\d{2}$/.test(r.startMonth)) {
      if (!earliest || r.startMonth < earliest) earliest = r.startMonth;
    }
  }
  for (const tx of (s && s.transactions) || []) {
    if (tx && tx.date && /^\d{4}-\d{2}/.test(tx.date)) {
      const m = tx.date.slice(0, 7);
      if (!earliest || m < earliest) earliest = m;
    }
  }
  return earliest || fallbackYm;
}

export function walletSavingsSummary(s, ymKey) {
  const ym = /^\d{4}-\d{2}$/.test(String(ymKey || "")) ? String(ymKey) : monthKeyOf(new Date());
  const baseSavings = roundMoney(Number(s && s.settings && s.settings.walletBaseSavings) || 0);
  const startYm = walletEarliestMonth(s, ym);
  if (ym < startYm) {
    return { baseSavings, startYm, cumulativeNet: 0, totalSavings: baseSavings };
  }
  let [y, m] = startYm.split("-").map(Number);
  const [endY, endM] = ym.split("-").map(Number);
  let cumulativeNet = 0;
  let guard = 0;
  while ((y < endY || (y === endY && m <= endM)) && guard < 240) {
    const cur = `${y}-${pad(m)}`;
    cumulativeNet = roundMoney(cumulativeNet + walletMonthSummary(s, cur).monthLeft);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    guard++;
  }
  return {
    baseSavings,
    startYm,
    cumulativeNet,
    totalSavings: roundMoney(baseSavings + cumulativeNet),
  };
}

export function walletDailyAllowance(monthLeft, ymKey, nowDate) {
  const now = nowDate instanceof Date ? nowDate : new Date();
  if (ymKey !== monthKeyOf(now)) return null;
  const daysLeft = Math.max(1, daysInMonth(ymKey) - now.getDate() + 1);
  const perDay = monthLeft > 0 ? roundMoney(monthLeft / daysLeft) : 0;
  return { daysLeft, perDay };
}

export function walletCategoryBreakdown(sum) {
  if (!sum || !(sum.totalSpent > 0)) return [];
  const map = new Map();
  for (const item of sum.ruleBreakdown || []) {
    if (!item || !item.rule || item.rule.kind === "income" || !(item.monthTotal > 0)) continue;
    const cat = item.rule.category || "固定開支";
    map.set(cat, roundMoney((map.get(cat) || 0) + item.monthTotal));
  }
  for (const tx of sum.monthTransactions || []) {
    if (!tx || tx.kind === "income" || !(tx.amount > 0)) continue;
    const cat = tx.category || "其他";
    map.set(cat, roundMoney((map.get(cat) || 0) + tx.amount));
  }
  const rows = Array.from(map.entries())
    .map(([label, amount]) => ({ label, amount }))
    .sort((a, b) => b.amount - a.amount);
  const grouped = rows.length <= 4
    ? rows
    : rows.slice(0, 4).concat([{
        label: "其他",
        amount: roundMoney(rows.slice(4).reduce((acc, r) => acc + r.amount, 0)),
      }]);
  return grouped.map((r) => ({
    label: r.label,
    amount: r.amount,
    pct: Math.max(1, Math.round((r.amount / sum.totalSpent) * 100)),
  }));
}

export function shiftMonthKey(ymKey, delta) {
  const [y, m] = String(ymKey || "").split("-").map(Number);
  if (!y || !m) return monthKeyOf(new Date());
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** 6-month wealth & savings series: 3 prior months + selected month + 2 projected months. */
export function walletWealthSeries(s, ymKey) {
  const ym = /^\d{4}-\d{2}$/.test(String(ymKey || "")) ? String(ymKey) : monthKeyOf(new Date());
  const points = [];
  for (let offset = -3; offset <= 2; offset++) {
    const cur = shiftMonthKey(ym, offset);
    const mNum = Number(cur.split("-")[1]);
    const ms = walletMonthSummary(s, cur);
    const sav = walletSavingsSummary(s, cur);
    points.push({
      ym: cur,
      label: `${mNum}月`,
      monthLeft: ms.monthLeft,
      totalSavings: sav.totalSavings,
      isCurrent: offset === 0,
      isFuture: offset > 0,
    });
  }
  return points;
}

export function syncContentWeight(s) {
  const n = s && s.habits ? s : normalizeState(s);
  return (n.habits.length || 0) + (n.checkins.length || 0) +
    (n.events.length || 0) + (n.countdowns.length || 0) +
    (n.goals.length || 0) + (n.blocks.length || 0) +
    (n.focusSessions.length || 0) + ((n.dayEntries && n.dayEntries.length) || 0) +
    ((n.walletRules && n.walletRules.length) || 0) +
    ((n.transactions && n.transactions.length) || 0) +
    (Number(n.settings && n.settings.walletBaseSavings) > 0 ? 1 : 0) +
    ((n.tasks && n.tasks.length) || 0);
}

export function mergeTombstones(a, b) {
  const out = Object.assign({}, a || {});
  Object.keys(b || {}).forEach((k) => {
    out[k] = Math.max(Number(out[k]) || 0, Number(b[k]) || 0);
  });
  return out;
}

export function applyTombstones(list, tombstones) {
  const stones = tombstones || {};
  return (list || []).filter((item) => {
    if (!item) return false;
    const key = item.id;
    let alt = "";
    if (item.habitId && item.date) alt = `${item.habitId}|${item.date}`;
    else if (item.date && !item.habitId) alt = `day|${item.date}`;
    const delAt = Math.max(Number(stones[key]) || 0, Number(stones[alt]) || 0);
    if (!delAt) return true;
    return (Number(item.updatedAt) || 0) > delAt;
  });
}

// Union merge one collection by key; higher updatedAt wins on conflict (git-like).
export function mergeEntityLists(localList, remoteList, keyFn) {
  const map = new Map();
  function put(item) {
    if (!item) return;
    const key = keyFn(item);
    if (key == null || key === "") return;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, item);
      return;
    }
    const pt = Number(prev.updatedAt) || 0;
    const it = Number(item.updatedAt) || 0;
    map.set(key, it >= pt ? item : prev);
  }
  (remoteList || []).forEach(put);
  (localList || []).forEach(put);
  return Array.from(map.values());
}

/**
 * Git-like sync merge:
 * - empty local + remote content → fast-forward to remote
 * - local content + empty remote → keep local (caller will push)
 * - both have content → union-merge collections by id (+ tombstones)
 */
export function mergeSyncState(local, remote, remoteUpdatedAt) {
  const localNorm = normalizeState(local);
  const remoteNorm = normalizeState(remote);
  const localTs = Number(localNorm.syncUpdatedAt) || 0;
  const remoteTs = Number(remoteUpdatedAt) || Number(remoteNorm.syncUpdatedAt) || 0;
  const localWeight = syncContentWeight(localNorm);
  const remoteWeight = syncContentWeight(remoteNorm);
  const localHasTombs = Object.keys(localNorm.tombstones || {}).length > 0;

  // Reinstall / empty local: take cloud. Tombstones alone still need merge path.
  if (remoteWeight > 0 && localWeight === 0 && !localHasTombs) {
    remoteNorm.syncUpdatedAt = Math.max(remoteTs, localTs);
    remoteNorm.syncBaseAt = remoteTs;
    return { state: remoteNorm, winner: "remote", action: "fast-forward" };
  }
  if (localWeight > 0 && remoteWeight === 0) {
    localNorm.syncBaseAt = remoteTs || localNorm.syncBaseAt || 0;
    return { state: localNorm, winner: "local", action: "push" };
  }
  if (localWeight === 0 && remoteWeight === 0 && !localHasTombs) {
    return { state: localNorm, winner: "local", action: "noop" };
  }

  const merged = normalizeState({
    version: Math.max(localNorm.version || 1, remoteNorm.version || 1),
    settings: remoteTs > localTs
      ? { ...localNorm.settings, ...remoteNorm.settings }
      : { ...remoteNorm.settings, ...localNorm.settings },
  });
  merged.tombstones = mergeTombstones(localNorm.tombstones, remoteNorm.tombstones);
  merged.habits = applyTombstones(
    mergeEntityLists(localNorm.habits, remoteNorm.habits, (x) => x.id),
    merged.tombstones
  );
  merged.checkins = applyTombstones(
    mergeEntityLists(
      localNorm.checkins,
      remoteNorm.checkins,
      (x) => `${x.habitId}|${x.date}`
    ),
    merged.tombstones
  );
  merged.blocks = applyTombstones(
    mergeEntityLists(localNorm.blocks, remoteNorm.blocks, (x) => x.id),
    merged.tombstones
  );
  merged.countdowns = applyTombstones(
    mergeEntityLists(localNorm.countdowns, remoteNorm.countdowns, (x) => x.id),
    merged.tombstones
  );
  merged.focusSessions = applyTombstones(
    mergeEntityLists(localNorm.focusSessions, remoteNorm.focusSessions, (x) => x.id),
    merged.tombstones
  );
  merged.goals = applyTombstones(
    mergeEntityLists(localNorm.goals, remoteNorm.goals, (x) => x.id),
    merged.tombstones
  );
  merged.events = applyTombstones(
    mergeEntityLists(localNorm.events, remoteNorm.events, (x) => x.id),
    merged.tombstones
  );
  merged.dayEntries = applyTombstones(
    mergeEntityLists(localNorm.dayEntries || [], remoteNorm.dayEntries || [], (x) => x.date || x.id),
    merged.tombstones
  );
  merged.tasks = applyTombstones(
    mergeEntityLists(localNorm.tasks || [], remoteNorm.tasks || [], (x) => x.id),
    merged.tombstones
  );
  merged.walletRules = applyTombstones(
    mergeEntityLists(localNorm.walletRules || [], remoteNorm.walletRules || [], (x) => x.id),
    merged.tombstones
  );
  merged.transactions = applyTombstones(
    mergeEntityLists(localNorm.transactions || [], remoteNorm.transactions || [], (x) => x.id),
    merged.tombstones
  );
  merged.syncUpdatedAt = Math.max(localTs, remoteTs, Date.now());
  merged.syncBaseAt = remoteTs;
  return { state: merged, winner: "merged", action: "merge" };
}

// After fetch+merge, decide whether to push (never push empty; skip pure fast-forward).
export function shouldPushAfterMerge(result, hasRemoteFile) {
  const weight = syncContentWeight(result.state);
  const tombs = Object.keys((result.state && result.state.tombstones) || {}).length;
  // Allow tombstone-only pushes so "delete last item" reaches Drive.
  if (weight <= 0 && tombs === 0) return false;
  if (!hasRemoteFile) return weight > 0 || tombs > 0;
  if (result.action === "fast-forward" || result.action === "noop") return false;
  return result.action === "push" || result.action === "merge" || result.winner === "local";
}

/** Normalize one day journal/holiday entry. */
export function normalizeDayEntry(raw) {
  const d = raw || {};
  const ids = Array.isArray(d.holidayHabitIds)
    ? d.holidayHabitIds.map(String).filter(Boolean)
    : [];
  // holiday true with empty ids = legacy full-day holiday
  const holiday = ids.length > 0 ? true : !!d.holiday;
  return Object.assign(
    {
      id: "",
      date: "",
      mood: 0,
      comment: "",
      holiday: false,
      holidayHabitIds: [],
      holidayReason: "",
      updatedAt: 0,
    },
    d,
    {
      mood: Math.max(0, Math.min(5, Number(d.mood) || 0)),
      comment: String(d.comment || ""),
      holiday,
      holidayHabitIds: ids,
      holidayReason: String(d.holidayReason || ""),
      date: String(d.date || ""),
    }
  );
}

export function isDayHoliday(dayEntries, key) {
  const e = (dayEntries || []).find((d) => d && d.date === key);
  if (!e) return false;
  if (e.holidayHabitIds && e.holidayHabitIds.length) return true;
  return !!e.holiday;
}

/** True if this habit is excused on key (per-habit or legacy full-day). */
export function isHabitHoliday(dayEntries, key, habitId) {
  const e = (dayEntries || []).find((d) => d && d.date === key);
  if (!e || !habitId) return false;
  if (e.holidayHabitIds && e.holidayHabitIds.length) {
    return e.holidayHabitIds.map(String).includes(String(habitId));
  }
  return !!e.holiday;
}

export function habitDueOn(habit, key, opts) {
  if (opts && opts.holiday) return false;
  if (opts && opts.dayEntries && habit && isHabitHoliday(opts.dayEntries, key, habit.id)) {
    return false;
  }
  const d = parseKey(key).getDay();
  const freq = (habit.frequency || [0, 1, 2, 3, 4, 5, 6]).map(Number);
  if (!freq.includes(d)) return false;
  // Only createdAt gates history. Never use updatedAt — edits must not rewrite the past.
  const startMs = Number(habit.createdAt) || 0;
  if (startMs && key < dateKey(startMs)) return false;
  return true;
}

export function isHabitDone(habit, checkin) {
  if (!checkin) return false;
  if (habit.type === "yesno") return !!checkin.value;
  if (habit.type === "count") return Number(checkin.value) >= Number(habit.target || 1);
  if (habit.type === "duration") {
    return Number(checkin.minutes || checkin.value || 0) >= Number(habit.target || 1);
  }
  return !!checkin.value;
}

// Current streak ending at fromMs. Excused days skip without break;
// completed days that were later excused still count.
export function streakForHabit(habit, checkins, dayEntries, fromMs) {
  let n = 0;
  const d = new Date(fromMs != null ? fromMs : Date.now());
  const opts = { dayEntries: dayEntries || [] };
  for (let i = 0; i < 400; i++) {
    const key = dateKey(d);
    const due = habitDueOn(habit, key, opts);
    const cin = (checkins || []).find((c) => c.habitId === habit.id && c.date === key);
    const done = isHabitDone(habit, cin);
    if (!due) {
      if (isHabitHoliday(opts.dayEntries, key, habit.id) && done) n++;
      d.setDate(d.getDate() - 1);
      continue;
    }
    if (done) {
      n++;
      d.setDate(d.getDate() - 1);
    } else {
      break;
    }
  }
  return n;
}

/** Next occurrence timestamp for recurring countdowns. */
export function countdownNextAt(item, nowMs) {
  const c = item || {};
  const now = nowMs != null ? new Date(nowMs) : new Date();
  const target = new Date(c.targetAt || 0);
  const repeat = c.repeat || (c.kind === "birthday" ? "yearly" : "none");
  if (!c.targetAt || repeat === "none") return c.targetAt || 0;
  if (repeat === "yearly") {
    const next = new Date(
      now.getFullYear(),
      target.getMonth(),
      target.getDate(),
      target.getHours(),
      target.getMinutes(),
      0,
      0
    );
    if (next.getTime() <= now.getTime()) next.setFullYear(next.getFullYear() + 1);
    return next.getTime();
  }
  if (repeat === "monthly") {
    const next = new Date(
      now.getFullYear(),
      now.getMonth(),
      target.getDate(),
      target.getHours(),
      target.getMinutes(),
      0,
      0
    );
    if (next.getTime() <= now.getTime()) next.setMonth(next.getMonth() + 1);
    return next.getTime();
  }
  if (repeat === "weekly") {
    const targetDow = target.getDay();
    const next = new Date(now);
    next.setHours(target.getHours(), target.getMinutes(), 0, 0);
    let diff = (targetDow - now.getDay() + 7) % 7;
    if (diff === 0 && next.getTime() <= now.getTime()) diff = 7;
    next.setDate(next.getDate() + diff);
    return next.getTime();
  }
  return c.targetAt;
}

export function countdownDaysLeft(item, nowMs) {
  const next = countdownNextAt(item, nowMs);
  const diff = next - (nowMs != null ? nowMs : Date.now());
  if (diff <= 0) return 0;
  return Math.ceil(diff / 86400000);
}
