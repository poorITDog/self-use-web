import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  dateKey,
  parseKey,
  pad,
  startOfMonth,
  addMonths,
  defaultState,
  normalizeState,
  mergeSyncState,
  shouldPushAfterMerge,
  syncContentWeight,
  habitDueOn,
  isHabitDone,
  countdownNextAt,
  countdownDaysLeft,
  eventOccursOn,
  eventRepeatLabel,
  normalizeGoal,
  goalProgressPct,
  maybeFinishGoal,
  isGoalFinished,
  goalUnitLabel,
  goalTypeLabel,
  normalizeDayEntry,
  isDayHoliday,
  isHabitHoliday,
  streakForHabit,
  normalizeTask,
  openTasksSig,
  normalizeWalletRule,
  normalizeTransaction,
  ruleOccurrencesInMonth,
  walletMonthSummary,
  walletSavingsSummary,
  walletDailyAllowance,
  walletCategoryBreakdown,
  walletWealthSeries,
} from "../solara-core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function test(name, fn) {
  try {
    fn();
    console.log("✓ " + name);
    return true;
  } catch (e) {
    console.error("✗ " + name);
    console.error("  " + e.message);
    return false;
  }
}

let passed = 0;
let failed = 0;

function run(name, fn) {
  if (test(name, fn)) passed++;
  else failed++;
}

run("pad zero-pads", () => {
  assert.equal(pad(3), "03");
  assert.equal(pad(12), "12");
});

run("dateKey formats YYYY-MM-DD", () => {
  assert.equal(dateKey(new Date(2026, 7, 2)), "2026-08-02");
});

run("parseKey round-trips", () => {
  const d = parseKey("2026-08-02");
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 7);
  assert.equal(d.getDate(), 2);
});

run("startOfMonth", () => {
  const d = startOfMonth(new Date(2026, 7, 15));
  assert.equal(d.getDate(), 1);
  assert.equal(d.getMonth(), 7);
});

run("addMonths", () => {
  const d = addMonths(new Date(2026, 0, 1), 2);
  assert.equal(d.getMonth(), 2);
});

run("normalizeState fills defaults", () => {
  const s = normalizeState({ habits: [{ id: "h1" }] });
  assert.equal(s.version, 1);
  assert.equal(s.habits.length, 1);
  assert.equal(s.settings.theme, "sunshine");
  assert.deepEqual(s.checkins, []);
  assert.deepEqual(s.events, []);
  assert.equal(s.settings.focusSoundEnabled, true);
  assert.equal(s.syncBaseAt, 0);
});

run("mergeSyncState fast-forwards empty local to remote", () => {
  const local = defaultState();
  local.syncUpdatedAt = Date.now();
  const remote = defaultState();
  remote.habits = [{ id: "remote", updatedAt: 1 }];
  const { state, winner, action } = mergeSyncState(local, remote, 500);
  assert.equal(winner, "remote");
  assert.equal(action, "fast-forward");
  assert.equal(state.habits[0].id, "remote");
  assert.equal(shouldPushAfterMerge({ state, winner, action }, true), false);
});

run("mergeSyncState union-merges both sides like git merge", () => {
  const local = defaultState();
  local.syncUpdatedAt = 900;
  local.habits = [{ id: "local", name: "本地", updatedAt: 900 }];
  const remote = defaultState();
  remote.habits = [{ id: "remote", name: "雲端", updatedAt: 100 }];
  const { state, winner, action } = mergeSyncState(local, remote, 100);
  assert.equal(winner, "merged");
  assert.equal(action, "merge");
  const ids = state.habits.map((h) => h.id).sort();
  assert.deepEqual(ids, ["local", "remote"]);
  assert.equal(shouldPushAfterMerge({ state, winner, action }, true), true);
});

run("mergeSyncState prefers remote when local empty after reinstall", () => {
  const local = defaultState();
  local.syncUpdatedAt = Date.now();
  local.settings.googleConnected = true;
  local.settings.googleClientId = "new-client.apps.googleusercontent.com";
  const remote = defaultState();
  remote.syncUpdatedAt = 1_700_000_000_000;
  remote.habits = [{ id: "old-habit", name: "晨跑" }];
  remote.checkins = [{ id: "c1", habitId: "old-habit", date: "2026-08-01", value: 1 }];
  const { state, winner, action } = mergeSyncState(local, remote, 1_700_000_000_000);
  assert.equal(winner, "remote");
  assert.equal(action, "fast-forward");
  assert.equal(state.habits[0].id, "old-habit");
  assert.equal(state.checkins.length, 1);
});

run("mergeSyncState keeps local-only content for push when remote empty", () => {
  const local = defaultState();
  local.syncUpdatedAt = 900;
  local.habits = [{ id: "new-local" }];
  const remote = defaultState();
  const { state, winner, action } = mergeSyncState(local, remote, 0);
  assert.equal(winner, "local");
  assert.equal(action, "push");
  assert.equal(state.habits[0].id, "new-local");
  assert.equal(shouldPushAfterMerge({ state, winner, action }, false), true);
});

run("shouldPushAfterMerge never pushes empty state", () => {
  const empty = defaultState();
  assert.equal(syncContentWeight(empty), 0);
  assert.equal(
    shouldPushAfterMerge({ state: empty, winner: "local", action: "push" }, true),
    false
  );
});

run("mergeSyncState tombstone keeps hard delete from resurrecting", () => {
  const local = defaultState();
  local.syncUpdatedAt = Date.now();
  local.habits = [{ id: "keep", name: "保留", updatedAt: 2 }];
  local.tombstones = { gone: Date.now() };
  const remote = defaultState();
  remote.habits = [
    { id: "keep", name: "保留", updatedAt: 1 },
    { id: "gone", name: "應刪除", updatedAt: 1 },
  ];
  const { state, winner, action } = mergeSyncState(local, remote, 100);
  assert.equal(winner, "merged");
  assert.equal(action, "merge");
  assert.equal(state.habits.length, 1);
  assert.equal(state.habits[0].id, "keep");
  assert.ok(state.tombstones.gone);
});

run("mergeSyncState checkin undo tombstone blocks done from resurrecting", () => {
  // Phone undoes yes/no check; cloud still has the done checkin from earlier push.
  const local = defaultState();
  local.syncUpdatedAt = Date.now();
  local.habits = [{ id: "run", name: "晨跑", type: "yesno", updatedAt: 2 }];
  local.checkins = [];
  local.tombstones = { "c1": 2000, "run|2026-08-10": 2000 };
  const remote = defaultState();
  remote.habits = [{ id: "run", name: "晨跑", type: "yesno", updatedAt: 1 }];
  remote.checkins = [
    { id: "c1", habitId: "run", date: "2026-08-10", value: 1, updatedAt: 1000 },
  ];
  const { state } = mergeSyncState(local, remote, 1500);
  assert.equal(state.checkins.length, 0, "undone checkin must not resurrect as done");
  assert.ok(state.tombstones["run|2026-08-10"]);
});

run("mergeSyncState re-check after undo wins over older tombstone", () => {
  const local = defaultState();
  local.syncUpdatedAt = Date.now();
  local.habits = [{ id: "run", name: "晨跑", type: "yesno", updatedAt: 2 }];
  local.checkins = [
    { id: "c2", habitId: "run", date: "2026-08-10", value: 1, updatedAt: 3000 },
  ];
  local.tombstones = { "c1": 2000, "run|2026-08-10": 2000 };
  const remote = defaultState();
  remote.checkins = [
    { id: "c1", habitId: "run", date: "2026-08-10", value: 1, updatedAt: 1000 },
  ];
  const { state } = mergeSyncState(local, remote, 1500);
  assert.equal(state.checkins.length, 1);
  assert.equal(state.checkins[0].id, "c2");
  assert.equal(state.checkins[0].updatedAt, 3000);
});

run("shouldPushAfterMerge allows tombstone-only delete-last push", () => {
  const local = defaultState();
  local.tombstones = { h1: Date.now() };
  local.syncUpdatedAt = Date.now();
  const remote = defaultState();
  remote.habits = [{ id: "h1", name: "最後一個", updatedAt: 1 }];
  const result = mergeSyncState(local, remote, 100);
  assert.equal(result.state.habits.length, 0);
  assert.equal(shouldPushAfterMerge(result, true), true);
});

run("habitDueOn respects frequency", () => {
  const habit = { frequency: [1, 3, 5] };
  assert.equal(habitDueOn(habit, "2026-08-03"), true);
  assert.equal(habitDueOn(habit, "2026-08-04"), false);
});

run("habitDueOn ignores days before createdAt", () => {
  // Created on Aug 4; yesterday Aug 3 must not count even if frequency matches.
  const habit = {
    frequency: [0, 1, 2, 3, 4, 5, 6],
    createdAt: new Date(2026, 7, 4, 10, 0, 0).getTime(),
  };
  assert.equal(habitDueOn(habit, "2026-08-03"), false);
  assert.equal(habitDueOn(habit, "2026-08-04"), true);
});

run("habitDueOn ignores updatedAt so edits do not rewrite the past", () => {
  const habit = {
    frequency: [0, 1, 2, 3, 4, 5, 6],
    updatedAt: new Date(2026, 7, 4, 10, 0, 0).getTime(),
  };
  assert.equal(habitDueOn(habit, "2026-08-03"), true);
});

run("normalizeState fills dayEntries", () => {
  const s = normalizeState({});
  assert.deepEqual(s.dayEntries, []);
});

run("habitDueOn respects holiday option", () => {
  const habit = { id: "h1", frequency: [0, 1, 2, 3, 4, 5, 6] };
  assert.equal(habitDueOn(habit, "2026-08-04"), true);
  assert.equal(habitDueOn(habit, "2026-08-04", { holiday: true }), false);
  assert.equal(
    habitDueOn(habit, "2026-08-04", {
      dayEntries: [{ date: "2026-08-04", holiday: true }],
    }),
    false
  );
});

run("habitDueOn respects per-habit holiday ids", () => {
  const gym = { id: "gym", frequency: [0, 1, 2, 3, 4, 5, 6] };
  const read = { id: "read", frequency: [0, 1, 2, 3, 4, 5, 6] };
  const entries = [
    {
      date: "2026-08-04",
      holiday: true,
      holidayHabitIds: ["gym"],
    },
  ];
  assert.equal(habitDueOn(gym, "2026-08-04", { dayEntries: entries }), false);
  assert.equal(habitDueOn(read, "2026-08-04", { dayEntries: entries }), true);
  assert.equal(isHabitHoliday(entries, "2026-08-04", "gym"), true);
  assert.equal(isHabitHoliday(entries, "2026-08-04", "read"), false);
  assert.equal(isDayHoliday(entries, "2026-08-04"), true);
});

run("legacy full-day holiday still excuses every habit", () => {
  const gym = { id: "gym", frequency: [0, 1, 2, 3, 4, 5, 6] };
  const entries = [{ date: "2026-08-04", holiday: true, holidayHabitIds: [] }];
  assert.equal(habitDueOn(gym, "2026-08-04", { dayEntries: entries }), false);
  assert.equal(isHabitHoliday(entries, "2026-08-04", "gym"), true);
});

run("streakForHabit skips excused days without breaking", () => {
  // Anchor "now" to 2026-08-05 so the walk is deterministic.
  const now = new Date(2026, 7, 5, 12, 0, 0).getTime();
  const habit = {
    id: "gym",
    type: "yesno",
    target: 1,
    frequency: [0, 1, 2, 3, 4, 5, 6],
    createdAt: new Date(2026, 7, 1).getTime(),
  };
  const checkins = [
    { habitId: "gym", date: "2026-08-05", value: 1 },
    { habitId: "gym", date: "2026-08-04", value: 1 },
    // 2026-08-03 excused — no checkin required
    { habitId: "gym", date: "2026-08-02", value: 1 },
  ];
  const dayEntries = [
    { date: "2026-08-03", holiday: true, holidayHabitIds: ["gym"] },
  ];
  assert.equal(streakForHabit(habit, checkins, dayEntries, now), 3);
});

run("streakForHabit counts done day that was later excused", () => {
  const now = new Date(2026, 7, 5, 12, 0, 0).getTime();
  const habit = {
    id: "gym",
    type: "yesno",
    target: 1,
    frequency: [0, 1, 2, 3, 4, 5, 6],
    createdAt: new Date(2026, 7, 1).getTime(),
  };
  const checkins = [
    { habitId: "gym", date: "2026-08-05", value: 1 },
    { habitId: "gym", date: "2026-08-04", value: 1 },
  ];
  const dayEntries = [
    { date: "2026-08-04", holiday: true, holidayHabitIds: ["gym"] },
  ];
  assert.equal(streakForHabit(habit, checkins, dayEntries, now), 2);
});

run("streakForHabit only excuses listed habit", () => {
  const now = new Date(2026, 7, 5, 12, 0, 0).getTime();
  const read = {
    id: "read",
    type: "yesno",
    target: 1,
    frequency: [0, 1, 2, 3, 4, 5, 6],
    createdAt: new Date(2026, 7, 1).getTime(),
  };
  // Gym excused on 08-04; read was due and missed → streak breaks.
  const checkins = [{ habitId: "read", date: "2026-08-05", value: 1 }];
  const dayEntries = [
    { date: "2026-08-04", holiday: true, holidayHabitIds: ["gym"] },
  ];
  assert.equal(streakForHabit(read, checkins, dayEntries, now), 1);
});

run("isDayHoliday reads dayEntries", () => {
  assert.equal(isDayHoliday([], "2026-08-04"), false);
  assert.equal(
    isDayHoliday([{ date: "2026-08-04", holiday: true }], "2026-08-04"),
    true
  );
});

run("normalizeDayEntry keeps holidayHabitIds", () => {
  const e = normalizeDayEntry({
    date: "2026-08-04",
    mood: 9,
    holiday: 1,
    holidayHabitIds: ["gym", "", "read"],
    comment: "颱風",
  });
  assert.equal(e.mood, 5);
  assert.equal(e.holiday, true);
  assert.deepEqual(e.holidayHabitIds, ["gym", "read"]);
  assert.equal(e.comment, "颱風");
});

run("mergeSyncState unions dayEntries by date", () => {
  const local = defaultState();
  local.dayEntries = [
    { id: "a", date: "2026-08-03", mood: 3, comment: "local", updatedAt: 2 },
  ];
  const remote = defaultState();
  remote.dayEntries = [
    { id: "b", date: "2026-08-03", mood: 5, comment: "remote", updatedAt: 5 },
    {
      id: "c",
      date: "2026-08-04",
      mood: 4,
      comment: "typhoon",
      holiday: true,
      holidayHabitIds: ["gym"],
      updatedAt: 1,
    },
  ];
  const result = mergeSyncState(local, remote, 10);
  assert.equal(result.state.dayEntries.length, 2);
  const d3 = result.state.dayEntries.find((d) => d.date === "2026-08-03");
  assert.equal(d3.comment, "remote");
  assert.equal(d3.mood, 5);
  const d4 = result.state.dayEntries.find((d) => d.date === "2026-08-04");
  assert.equal(d4.holiday, true);
  assert.deepEqual(d4.holidayHabitIds, ["gym"]);
});

run("normalizeDayEntry clamps mood and flags holiday", () => {
  const e = normalizeDayEntry({ date: "2026-08-04", mood: 9, holiday: 1, comment: "颱風" });
  assert.equal(e.mood, 5);
  assert.equal(e.holiday, true);
  assert.deepEqual(e.holidayHabitIds, []);
  assert.equal(e.comment, "颱風");
});


run("isHabitDone yesno/count/duration", () => {
  assert.equal(isHabitDone({ type: "yesno", target: 1 }, { value: 1 }), true);
  assert.equal(isHabitDone({ type: "count", target: 5 }, { value: 3 }), false);
  assert.equal(isHabitDone({ type: "count", target: 5 }, { value: 5 }), true);
  assert.equal(isHabitDone({ type: "duration", target: 30 }, { minutes: 20 }), false);
  assert.equal(isHabitDone({ type: "duration", target: 30 }, { minutes: 30 }), true);
});

run("countdownDaysLeft yearly birthday", () => {
  const now = new Date(2026, 7, 2, 12, 0, 0).getTime();
  const item = {
    kind: "birthday",
    repeat: "yearly",
    targetAt: new Date(1990, 2, 15).getTime(),
  };
  const days = countdownDaysLeft(item, now);
  assert.ok(days > 0 && days < 400);
});

run("eventOccursOn none/weekly/monthly", () => {
  const once = { date: "2026-08-03", repeat: "none" };
  assert.equal(eventOccursOn(once, "2026-08-03"), true);
  assert.equal(eventOccursOn(once, "2026-08-10"), false);
  const weekly = { date: "2026-08-03", repeat: "weekly" }; // Monday
  assert.equal(eventOccursOn(weekly, "2026-08-10"), true);
  assert.equal(eventOccursOn(weekly, "2026-08-11"), false);
  const monthly = { date: "2026-08-15", repeat: "monthly", until: "2026-10-01" };
  assert.equal(eventOccursOn(monthly, "2026-09-15"), true);
  assert.equal(eventOccursOn(monthly, "2026-10-15"), false);
});

run("eventRepeatLabel", () => {
  assert.equal(eventRepeatLabel("weekly"), "每週");
  assert.equal(eventRepeatLabel("none"), "");
});

run("normalizeState fills event repeat and goal habitId", () => {
  const s = normalizeState({
    events: [{ id: "e1", date: "2026-08-02", title: "開會" }],
    goals: [{ id: "g1", title: "讀完書", target: 10, current: 1 }],
  });
  assert.equal(s.events[0].repeat, "none");
  assert.equal(s.goals[0].habitId, "");
  assert.equal(s.goals[0].goalType, "general");
  assert.equal(s.goals[0].unitMode, "count");
  assert.equal(s.settings.notifyEvents, true);
});

run("normalizeGoal maps hours and cert fields", () => {
  const g = normalizeGoal({ title: "AWS", unit: "小時", goalType: "cert", outcome: "SAA" });
  assert.equal(g.unitMode, "hours");
  assert.equal(goalUnitLabel(g), "小時");
  assert.equal(goalTypeLabel(g.goalType), "證書");
  assert.equal(g.outcome, "SAA");
});

run("normalizeGoal keeps createdAt or falls back to updatedAt", () => {
  const withCreated = normalizeGoal({ title: "A", createdAt: 100, updatedAt: 200 });
  assert.equal(withCreated.createdAt, 100);
  const legacy = normalizeGoal({ title: "B", updatedAt: 300 });
  assert.equal(legacy.createdAt, 300);
});

run("maybeFinishGoal marks achievement when target reached", () => {
  const g = normalizeGoal({ title: "Pro", current: 9, target: 10, goalType: "outcome" });
  assert.equal(maybeFinishGoal(g, 1_700_000_000_000), false);
  g.current = 10;
  assert.equal(maybeFinishGoal(g, 1_700_000_000_000), true);
  assert.equal(isGoalFinished(g), true);
  assert.equal(g.finishedAt, 1_700_000_000_000);
});

run("hours goal same-day delta math accumulates", () => {
  // Mirrors bumpLinkedGoals hours path: replace previous same-day amount.
  const g = normalizeGoal({
    title: "練琴",
    unitMode: "hours",
    current: 0,
    target: 2,
    lastBumpKey: "",
    lastBumpAmount: 0,
  });
  const apply = (mins, key) => {
    const hoursNow = Math.round((mins / 60) * 100) / 100;
    const prev = g.lastBumpKey === key ? (Number(g.lastBumpAmount) || 0) : 0;
    g.current = Math.round((Number(g.current) - prev + hoursNow) * 100) / 100;
    g.lastBumpKey = key;
    g.lastBumpAmount = hoursNow;
  };
  apply(30, "2026-08-03");
  assert.equal(g.current, 0.5);
  apply(90, "2026-08-03");
  assert.equal(g.current, 1.5);
  apply(30, "2026-08-04");
  assert.equal(g.current, 2);
  assert.equal(maybeFinishGoal(g, 123), true);
});

run("count goal +1 once per day even on extra (off-schedule) day", () => {
  // Mirrors bumpLinkedGoals count path used for scheduled + extra check-ins.
  const g = normalizeGoal({
    title: "閱讀",
    unitMode: "count",
    current: 2,
    target: 10,
    habitId: "h-read",
    lastBumpKey: "",
  });
  const bump = (key) => {
    if (g.lastBumpKey === key) return false;
    g.current = Math.round((Number(g.current) + 1) * 100) / 100;
    g.lastBumpKey = key;
    g.lastBumpAmount = 1;
    return true;
  };
  // Saturday extra for a Friday-only habit still counts once.
  assert.equal(bump("2026-08-08"), true);
  assert.equal(g.current, 3);
  assert.equal(bump("2026-08-08"), false);
  assert.equal(g.current, 3);
});

run("normalizeTask drops null id / empty title; coerces due + finishedAt", () => {
  assert.equal(normalizeTask(null), null);
  assert.equal(normalizeTask({ id: "", title: "x" }), null);
  assert.equal(normalizeTask({ id: "t1", title: "  " }), null);
  assert.equal(normalizeTask({ id: "  ", title: "a" }), null);
  const badDue = normalizeTask({ id: "t1", title: "買菜", due: "soon", done: false });
  assert.equal(badDue.due, "");
  assert.equal(badDue.finishedAt, null);
  const doneNoFin = normalizeTask({
    id: "t2",
    title: "寄信",
    done: true,
    updatedAt: 100,
    createdAt: 50,
  });
  assert.equal(doneNoFin.finishedAt, 100);
  const undone = normalizeTask({
    id: "t3",
    title: "洗車",
    done: false,
    finishedAt: 999,
    createdAt: 1,
  });
  assert.equal(undone.finishedAt, null);
  const ok = normalizeTask({ id: "t4", title: " 任務 ", due: "2026-08-12", note: "n" });
  assert.equal(ok.title, "任務");
  assert.equal(ok.due, "2026-08-12");
  assert.equal(ok.note, "n");
});

run("normalizeState filters invalid tasks", () => {
  const s = normalizeState({
    tasks: [
      { id: "ok", title: "有效" },
      { id: "", title: "無 id" },
      { id: "x", title: "" },
      null,
    ],
  });
  assert.equal(s.tasks.length, 1);
  assert.equal(s.tasks[0].id, "ok");
});

run("openTasksSig tracks open task ids only", () => {
  const base = {
    tasks: [
      { id: "a", title: "A", done: false },
      { id: "b", title: "B", done: true },
      { id: "c", title: "C", done: false },
    ],
  };
  assert.equal(openTasksSig(base), "a|c");
  const renamed = {
    tasks: [
      { id: "a", title: "A2", done: false },
      { id: "b", title: "B", done: true },
      { id: "c", title: "C", done: false },
    ],
  };
  assert.equal(openTasksSig(renamed), openTasksSig(base), "rename-only does not change sig");
  const completed = {
    tasks: [
      { id: "a", title: "A", done: true },
      { id: "b", title: "B", done: true },
      { id: "c", title: "C", done: false },
    ],
  };
  assert.equal(openTasksSig(completed), "c");
  const deleted = { tasks: [{ id: "c", title: "C", done: false }] };
  assert.equal(openTasksSig(deleted), "c");
  const added = {
    tasks: [
      { id: "a", title: "A", done: false },
      { id: "c", title: "C", done: false },
      { id: "d", title: "D", done: false },
    ],
  };
  assert.notEqual(openTasksSig(added), openTasksSig(base));
});

run("mergeSyncState unions tasks and respects tombstones", () => {
  const local = defaultState();
  local.syncUpdatedAt = 900;
  local.tasks = [
    { id: "keep", title: "本地", updatedAt: 900, done: false },
    { id: "gone", title: "刪", updatedAt: 500, done: false },
  ];
  local.tombstones = { gone: 800 };
  local.tasks = local.tasks.filter((t) => t.id !== "gone");
  const remote = defaultState();
  remote.tasks = [
    { id: "keep", title: "雲端舊", updatedAt: 100, done: false },
    { id: "gone", title: "應刪", updatedAt: 100, done: false },
    { id: "remote", title: "遠端", updatedAt: 200, done: false },
  ];
  const { state, winner, action } = mergeSyncState(local, remote, 200);
  assert.equal(winner, "merged");
  assert.equal(action, "merge");
  const ids = state.tasks.map((t) => t.id).sort();
  assert.deepEqual(ids, ["keep", "remote"]);
  assert.equal(state.tasks.find((t) => t.id === "keep").title, "本地");
});

run("tasks-only weight pushes to empty remote; delete-last + tomb pushes", () => {
  const local = defaultState();
  local.syncUpdatedAt = 50;
  local.tasks = [{ id: "t1", title: "唯一", updatedAt: 50, done: false }];
  assert.ok(syncContentWeight(local) > 0);
  const emptyRemote = defaultState();
  const pushResult = mergeSyncState(local, emptyRemote, 0);
  assert.equal(pushResult.action, "push");
  assert.equal(shouldPushAfterMerge(pushResult, false), true);

  const afterDel = defaultState();
  afterDel.syncUpdatedAt = 90;
  afterDel.tasks = [];
  afterDel.tombstones = { t1: 90 };
  const remoteStillHas = defaultState();
  remoteStillHas.tasks = [{ id: "t1", title: "唯一", updatedAt: 50, done: false }];
  const delMerge = mergeSyncState(afterDel, remoteStillHas, 50);
  assert.equal(delMerge.action, "merge");
  assert.equal(delMerge.state.tasks.length, 0);
  assert.equal(shouldPushAfterMerge(delMerge, true), true);
});

run("task rename LWW + toggle does not wipe habits", () => {
  const local = defaultState();
  local.syncUpdatedAt = 200;
  local.habits = [{ id: "h1", name: "晨跑", updatedAt: 10 }];
  local.checkins = [{ id: "c1", habitId: "h1", date: "2026-08-10", value: 1, updatedAt: 10 }];
  local.goals = [{ id: "g1", title: "目標", updatedAt: 10 }];
  local.tasks = [{ id: "t1", title: "本地名", done: true, finishedAt: 150, updatedAt: 200 }];
  const remote = defaultState();
  remote.habits = [{ id: "h1", name: "晨跑", updatedAt: 10 }];
  remote.checkins = [{ id: "c1", habitId: "h1", date: "2026-08-10", value: 1, updatedAt: 10 }];
  remote.goals = [{ id: "g1", title: "目標", updatedAt: 10 }];
  remote.tasks = [{ id: "t1", title: "遠端名", done: false, finishedAt: null, updatedAt: 100 }];
  const { state } = mergeSyncState(local, remote, 100);
  assert.equal(state.tasks[0].title, "本地名");
  assert.equal(state.tasks[0].done, true);
  assert.equal(state.habits.length, 1);
  assert.equal(state.habits[0].id, "h1");
  assert.equal(state.checkins.length, 1);
  assert.equal(state.goals.length, 1);
});

run("newer post-tombstone recreate wins when updatedAt > tomb", () => {
  const local = defaultState();
  local.syncUpdatedAt = 300;
  local.tombstones = { t1: 200 };
  local.tasks = [];
  const remote = defaultState();
  remote.tasks = [{ id: "t1", title: "重生", updatedAt: 250, done: false }];
  const { state } = mergeSyncState(local, remote, 250);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].title, "重生");
});

run("solara.js ships same tasks normalize/merge/toast contracts", () => {
  const src = fs.readFileSync(path.join(repoRoot, "solara.js"), "utf8");
  assert.match(src, /if\s*\(\s*!id\s*\|\|\s*!title\s*\)\s*return\s*null/);
  assert.match(src, /out\.tasks\s*=\s*out\.tasks\.map\(normalizeTask\)\.filter/);
  assert.match(src, /merged\.tasks\s*=\s*applyTombstones\s*\(/);
  assert.match(src, /openTasksSig\(prev\)\s*!==\s*openTasksSig\(state\)/);
  assert.match(src, /已從另一部裝置更新今日打卡/);
  assert.match(src, /已從另一部裝置更新待辦/);
  assert.match(src, /toastQueue/);
  assert.match(src, /restoredFromEmpty/);
  assert.match(src, /function deleteTaskById[\s\S]*?markTombstone\(id\)/);
  assert.match(src, /function toggleTaskDone[\s\S]*?touch\(task\)/);
  assert.ok(!/function toggleTaskDone[\s\S]*?markTombstone/.test(
    src.slice(src.indexOf("function toggleTaskDone"), src.indexOf("function deleteTaskById"))
  ), "toggle must not tombstone");
});

run("normalizeWalletRule & normalizeTransaction validate and normalize fields", () => {
  assert.equal(normalizeWalletRule(null), null);
  assert.equal(normalizeWalletRule({ id: "", title: "x" }), null);
  assert.equal(normalizeTransaction({ id: "t1", title: " " }), null);
  const r = normalizeWalletRule({
    id: "r1",
    kind: "income",
    title: " 月薪 ",
    amount: "25000.5",
    freq: "monthly",
    startMonth: "2026-11",
  });
  assert.equal(r.kind, "income");
  assert.equal(r.title, "月薪");
  assert.equal(r.amount, 25000.5);
  assert.equal(r.active, true);
  const tx = normalizeTransaction({
    id: "tx1",
    title: "午餐",
    amount: 65,
    date: "2026-11-26",
    category: "飲食",
  });
  assert.equal(tx.kind, "expense");
  assert.equal(tx.amount, 65);
  assert.equal(tx.date, "2026-11-26");
});

run("walletMonthSummary calculates monthly/weekly/daily rules, one-time spend, and negative savings draw", () => {
  const s = defaultState();
  s.settings.walletBaseSavings = 10000;
  s.settings.walletSavingsMonth = "2026-11";
  // Nov 2026 has 30 days, and 4 Thursdays (5, 12, 19, 26)
  s.walletRules = [
    normalizeWalletRule({ id: "inc1", kind: "income", title: "月薪", amount: 20000, freq: "monthly", startMonth: "2026-11" }),
    normalizeWalletRule({ id: "expM", kind: "expense", title: "租金", amount: 12000, freq: "monthly", startMonth: "2026-11" }),
    normalizeWalletRule({ id: "expD", kind: "expense", title: "飯錢", amount: 100, freq: "daily", startMonth: "2026-11" }),
    normalizeWalletRule({ id: "expW", kind: "expense", title: "買餸", amount: 500, freq: "weekly", weekday: 4, startMonth: "2026-11" }),
  ];
  assert.equal(ruleOccurrencesInMonth(s.walletRules[2], "2026-11"), 30);
  assert.equal(ruleOccurrencesInMonth(s.walletRules[3], "2026-11"), 4);

  s.transactions = [
    normalizeTransaction({ id: "t1", kind: "expense", title: "新波鞋", amount: 4500, date: "2026-11-26" }),
    normalizeTransaction({ id: "t2", kind: "income", title: "退稅", amount: 500, date: "2026-11-10" }),
  ];

  // Income: 20000 + 500 = 20500
  // Spent: 12000 + 3000 + 2000 + 4500 = 21500
  // Left: -1000 -> usedFromSavings: 1000
  const sum = walletMonthSummary(s, "2026-11");
  assert.equal(sum.totalIncome, 20500);
  assert.equal(sum.fixedExpense, 17000);
  assert.equal(sum.oneTimeExpense, 4500);
  assert.equal(sum.totalSpent, 21500);
  assert.equal(sum.monthLeft, -1000);
  assert.equal(sum.monthSaved, 0);
  assert.equal(sum.usedFromSavings, 1000);

  const savNov = walletSavingsSummary(s, "2026-11");
  assert.equal(savNov.totalSavings, 9000);

  // Dec 2026 has 31 days and 5 Thursdays (3, 10, 17, 24, 31)
  // Income: 20000; Spent: 12000 + 3100 + 2500 = 17600 -> +2400 saved
  // Cumulative savings: 9000 + 2400 = 11400
  const savDec = walletSavingsSummary(s, "2026-12");
  assert.equal(savDec.totalSavings, 11400);
});

run("mergeSyncState unions walletRules and transactions and respects tombstones", () => {
  const local = defaultState();
  local.syncUpdatedAt = 500;
  local.walletRules = [
    normalizeWalletRule({ id: "r1", kind: "income", title: "月薪", amount: 25000, freq: "monthly", updatedAt: 500 }),
  ];
  local.tombstones = { txDel: 400 };
  const remote = defaultState();
  remote.transactions = [
    normalizeTransaction({ id: "txDel", title: "已刪消費", amount: 100, date: "2026-11-20", updatedAt: 200 }),
    normalizeTransaction({ id: "txKeep", title: "咖啡", amount: 40, date: "2026-11-21", updatedAt: 200 }),
  ];
  assert.ok(syncContentWeight(local) > 0);
  const { state } = mergeSyncState(local, remote, 200);
  assert.equal(state.walletRules.length, 1);
  assert.equal(state.transactions.map((x) => x.id).join(","), "txKeep");
});

run("walletDailyAllowance and walletCategoryBreakdown compute daily budget and category share", () => {
  const now = new Date(2026, 11, 2); // 2026-12-02 (30 days left inclusive of Dec 2..31)
  const d = walletDailyAllowance(3000, "2026-12", now);
  assert.deepEqual(d, { daysLeft: 30, perDay: 100 });
  assert.equal(walletDailyAllowance(3000, "2026-11", now), null);

  const s = defaultState();
  s.walletRules = [
    normalizeWalletRule({ id: "r1", kind: "expense", title: "租金", amount: 6000, freq: "monthly", category: "住屋" }),
  ];
  s.transactions = [
    normalizeTransaction({ id: "t1", title: "午餐", amount: 2500, date: "2026-12-02", category: "飲食" }),
    normalizeTransaction({ id: "t2", title: "波鞋", amount: 1500, date: "2026-12-02", category: "購物" }),
  ];
  const sum = walletMonthSummary(s, "2026-12");
  const cats = walletCategoryBreakdown(sum);
  assert.equal(cats.length, 3);
  assert.equal(cats[0].label, "住屋");
  assert.equal(cats[0].pct, 60);
  assert.equal(cats[1].label, "飲食");
  assert.equal(cats[1].pct, 25);
  assert.equal(cats[2].label, "購物");
  assert.equal(cats[2].pct, 15);
});

run("downward goal (e.g. body fat 22% -> 15%) and logs calculate progress and finish accurately", () => {
  const g = normalizeGoal({
    id: "bf1",
    title: "體脂降到 15%",
    direction: "down",
    startValue: 22,
    current: 18.5,
    target: 15,
    unitMode: "custom",
    unit: "%",
    logs: [
      { id: "l2", date: "2026-12-02", value: 18.5, note: "第4週", updatedAt: 2 },
      { id: "l1", date: "2026-11-01", value: 22, note: "開始", updatedAt: 1 },
    ],
  });
  assert.equal(g.direction, "down");
  assert.equal(g.logs.length, 2);
  assert.equal(g.logs[0].date, "2026-11-01", "logs sorted chronologically");
  assert.equal(goalProgressPct(g), 50);
  assert.equal(maybeFinishGoal(g, 999), false);
  g.current = 15;
  assert.equal(goalProgressPct(g), 100);
  assert.equal(maybeFinishGoal(g, 999), true);
  assert.equal(g.finishedAt, 999);
});

run("walletWealthSeries computes 6-month cumulative wealth with 2-month projection", () => {
  const s = defaultState();
  s.settings.walletBaseSavings = 10000;
  s.settings.walletSavingsMonth = "2026-12";
  s.walletRules = [
    normalizeWalletRule({ id: "i1", kind: "income", title: "月薪", amount: 20000, freq: "monthly", startMonth: "2026-12" }),
    normalizeWalletRule({ id: "e1", kind: "expense", title: "租金", amount: 12000, freq: "monthly", startMonth: "2026-12" }),
  ];
  const pts = walletWealthSeries(s, "2026-12");
  assert.equal(pts.length, 6);
  assert.equal(pts[3].ym, "2026-12");
  assert.equal(pts[3].isCurrent, true);
  assert.equal(pts[3].totalSavings, 18000);
  assert.equal(pts[4].ym, "2027-01");
  assert.equal(pts[4].isFuture, true);
  assert.equal(pts[4].totalSavings, 26000);
  assert.equal(pts[5].totalSavings, 34000);
});

console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed > 0 ? 1 : 0);
