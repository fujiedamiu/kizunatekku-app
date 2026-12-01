"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  COLORS,
  compareEvents,
  formatNotifyBefore,
  monthGrid,
  parseDateKey,
  toDateKey,
  type CalendarEvent,
  type EventColor,
} from "@/lib/calendar";
import {
  setCalendarKind,
  useCalendarKind,
  useEvents,
  useToday,
  type CalendarKind,
} from "@/lib/events-store";
import { logout } from "@/lib/auth-store";
import { getClassNotify } from "@/lib/notifications";
import { syncPush } from "@/lib/push-client";
import { useI18n, type Translate } from "@/lib/i18n";
import { expandTimetables, type ClassOccurrence } from "@/lib/timetable";
import { useMyTimetables } from "@/lib/timetable-store";
import type { User } from "@/lib/user";
import EventDialog from "./EventDialog";
import TodayDialog from "./TodayDialog";
import AppMenu from "./AppMenu";
import SearchBox from "./SearchBox";
import TimetableManager from "./TimetableManager";
import TimetableView from "./TimetableView";
import ReminderWatcher from "./ReminderWatcher";

const MAX_CHIPS = 3;

type Editing = { event: CalendarEvent; isNew: boolean };

/** 1 日分に表示する項目 (予定 または 時間割の授業) */
type DayItem =
  | { type: "event"; key: string; start?: string; event: CalendarEvent }
  | { type: "class"; key: string; start?: string; cls: ClassOccurrence };

const itemTitle = (i: DayItem) =>
  i.type === "event" ? i.event.title : i.cls.subject;
const itemColor = (i: DayItem): EventColor =>
  i.type === "event" ? i.event.color : i.cls.color;

/** 終日の予定 → 時刻順 (予定と授業を混ぜて並べる) */
function sortItems(items: DayItem[]) {
  return items.sort((a, b) => {
    if (a.type === "event" && b.type === "event")
      return compareEvents(a.event, b.event);
    const allDayA = a.type === "event" && a.event.allDay;
    const allDayB = b.type === "event" && b.event.allDay;
    if (allDayA !== allDayB) return allDayA ? -1 : 1;
    return (a.start ?? "").localeCompare(b.start ?? "");
  });
}

/**
 * user が null (未ログイン) のときは、共通カレンダーを見るだけの表示にする。
 * 予定の追加・編集、個人カレンダー、時間割はログインしてから使える。
 */
export default function Calendar({
  user,
  onLogin,
}: {
  user: User | null;
  onLogin?: () => void;
}) {
  const { t, lang, longDate, monthTitle, weekdayShort } = useI18n();
  const guest = !user;

  // 授業の通知をオンにしている端末は、起動時 (と言語を変えたとき) に
  // 閉じていても届く通知の登録をサーバーと合わせる
  useEffect(() => {
    if (!guest && getClassNotify()) void syncPush(lang);
  }, [guest, lang]);
  const storedKind = useCalendarKind();
  const kind: CalendarKind = guest ? "shared" : storedKind;
  const { events, error } = useEvents(kind);
  const { timetables } = useMyTimetables(!guest);
  const today = useToday();

  // null の間は「今日」を基準にする
  const [view, setView] = useState<{ year: number; month: number } | null>(
    null,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const closeDialog = useCallback(() => setEditing(null), []);
  // 起動時に「本日の予定」を表示する
  const [showToday, setShowToday] = useState(true);
  const closeToday = useCallback(() => setShowToday(false), []);
  const [showTimetables, setShowTimetables] = useState(false);
  const closeTimetables = useCallback(() => setShowTimetables(false), []);
  // 「時間割」タブ (週の時間割表を表示) を開いているか
  const [timetableTabOpen, setTimetableTab] = useState(false);
  const timetableTab = !guest && timetableTabOpen;
  const selectKind = useCallback((k: CalendarKind) => {
    setTimetableTab(false);
    setCalendarKind(k);
  }, []);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const e of events ?? []) {
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    }
    return map;
  }, [events]);

  const goToday = useCallback(() => {
    setView(null);
    setSelected(null);
  }, []);

  /** 検索結果などから、指定カレンダーの指定日へ移動する */
  const jumpTo = useCallback((k: CalendarKind, date: string) => {
    const d = parseDateKey(date);
    setTimetableTab(false);
    setCalendarKind(k);
    setView({ year: d.getFullYear(), month: d.getMonth() });
    setSelected(date);
  }, []);

  const header = (
    <header className="border-b border-zinc-200 bg-white px-4 py-2 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="mx-auto flex max-w-6xl items-center gap-2">
        <AppMenu
          user={user}
          kind={kind}
          timetableTab={timetableTab}
          onSelectKind={selectKind}
          onShowTimetableTab={() => setTimetableTab(true)}
          onShowToday={() => setShowToday(true)}
          onGoToday={goToday}
          onOpenTimetables={() => setShowTimetables(true)}
          onLogout={() => void logout()}
          onLogin={onLogin}
        />
        <h1 className="hidden shrink-0 text-lg font-bold sm:block">
          {t("app.title")}
        </h1>
        <div className="flex flex-1 justify-end">
          <SearchBox onJump={jumpTo} sharedOnly={guest} />
        </div>
        {guest && (
          <button
            onClick={onLogin}
            className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            {t("login.tabLogin")}
          </button>
        )}
      </div>
    </header>
  );

  if (!today) {
    return (
      <>
        {header}
        <div className="flex flex-1 items-center justify-center text-zinc-500">
          {t("common.loading")}
        </div>
      </>
    );
  }

  const todayDate = parseDateKey(today);
  const { year, month } = view ?? {
    year: todayDate.getFullYear(),
    month: todayDate.getMonth(),
  };
  const selectedKey = selected ?? today;
  const days = monthGrid(year, month);

  // 時間割の授業はカレンダーには並べず (見づらくなるため)、「時間割」タブで見る。
  // 今日の授業だけは「本日の予定」に出す
  const todayClasses = expandTimetables(timetables ?? [], today, today);

  const itemsFor = (key: string): DayItem[] =>
    sortItems(
      (eventsByDate.get(key) ?? []).map(
        (event): DayItem => ({
          type: "event",
          key: event.id,
          start: event.start,
          event,
        }),
      ),
    );

  const selectedItems = itemsFor(selectedKey);

  const moveMonth = (delta: number) => {
    const d = new Date(year, month + delta, 1);
    setView({ year: d.getFullYear(), month: d.getMonth() });
  };

  const openNew = (date: string) =>
    setEditing({
      isNew: true,
      event: {
        id: crypto.randomUUID(),
        title: "",
        date,
        allDay: false,
        start: "09:00",
        end: "10:00",
        color: "blue",
      },
    });

  return (
    <>
      {header}
      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4">
        {/* カレンダーの切り替え */}
        {guest ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-800 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200">
            <span className="font-semibold">{t("calendar.shared")}</span>
            <span className="flex-1">{t("guest.notice")}</span>
            <button
              onClick={onLogin}
              className="font-medium text-blue-700 underline dark:text-blue-300"
            >
              {t("login.tabLogin")}
            </button>
          </div>
        ) : (
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="tablist"
            aria-label={t("calendar.switcherLabel")}
            className="inline-flex rounded-xl border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-950"
          >
            {(["shared", "personal", "timetable"] as const).map((k) => {
              const active =
                k === "timetable" ? timetableTab : !timetableTab && kind === k;
              return (
                <button
                  key={k}
                  role="tab"
                  aria-selected={active}
                  onClick={() =>
                    k === "timetable" ? setTimetableTab(true) : selectKind(k)
                  }
                  className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-colors ${
                    active
                      ? "bg-blue-600 text-white"
                      : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  }`}
                >
                  {t(
                    k === "shared"
                      ? "calendar.shared"
                      : k === "personal"
                        ? "calendar.personal"
                        : "today.timetable",
                  )}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-zinc-500">
            {timetableTab
              ? t("calendar.timetableDesc")
              : kind === "shared"
                ? t("calendar.sharedDesc")
                : t("calendar.personalDesc")}
          </p>
        </div>
        )}

        {timetableTab ? (
          <TimetableView
            timetables={timetables}
            today={today}
            onManage={() => setShowTimetables(true)}
          />
        ) : (
        <>
        {error && (
          <p
            role="alert"
            className="rounded-xl bg-rose-50 px-4 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
          >
            {error}
          </p>
        )}

        <div className="flex flex-1 flex-col gap-4 lg:flex-row">
          {/* 月表示 */}
          <section className="flex flex-1 flex-col rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
            <header className="flex items-center gap-2 border-b border-zinc-200 p-3 dark:border-zinc-800">
              <h2 className="mr-auto text-xl font-semibold tabular-nums">
                {monthTitle(year, month)}
                {!events && (
                  <span className="ml-2 text-sm font-normal text-zinc-500">
                    {t("common.loading")}
                  </span>
                )}
              </h2>
              <button
                onClick={goToday}
                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
              >
                {t("common.today")}
              </button>
              <button
                onClick={() => moveMonth(-1)}
                aria-label={t("calendar.prevMonth")}
                className="rounded-lg px-2.5 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                ‹
              </button>
              <button
                onClick={() => moveMonth(1)}
                aria-label={t("calendar.nextMonth")}
                className="rounded-lg px-2.5 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                ›
              </button>
            </header>

            <div className="grid grid-cols-7 border-b border-zinc-200 text-center text-xs font-medium dark:border-zinc-800">
              {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                <div
                  key={i}
                  className={`py-2 ${
                    i === 0
                      ? "text-rose-600"
                      : i === 6
                        ? "text-blue-600"
                        : "text-zinc-500"
                  }`}
                >
                  {weekdayShort(i)}
                </div>
              ))}
            </div>

            <div className="grid flex-1 grid-cols-7 grid-rows-6">
              {days.map((d) => {
                const key = toDateKey(d);
                const inMonth = d.getMonth() === month;
                const isToday = key === today;
                const isSelected = key === selectedKey;
                const items = itemsFor(key);
                const dow = d.getDay();

                return (
                  <button
                    key={key}
                    onClick={() => setSelected(key)}
                    onDoubleClick={() => !guest && events && openNew(key)}
                    aria-label={t("calendar.dayAria", {
                      date: longDate(key),
                      n: items.length,
                    })}
                    aria-pressed={isSelected}
                    className={`flex min-h-20 flex-col items-stretch gap-1 border-r border-b border-zinc-100 p-1 text-left transition-colors sm:min-h-24 dark:border-zinc-900 ${
                      isSelected
                        ? "bg-blue-50 dark:bg-blue-500/10"
                        : "hover:bg-zinc-50 dark:hover:bg-zinc-900"
                    } ${inMonth ? "" : "opacity-40"}`}
                  >
                    <span
                      className={`flex size-6 items-center justify-center self-start rounded-full text-xs tabular-nums ${
                        isToday
                          ? "bg-blue-600 font-semibold text-white"
                          : dow === 0
                            ? "text-rose-600"
                            : dow === 6
                              ? "text-blue-600"
                              : ""
                      }`}
                    >
                      {d.getDate()}
                    </span>
                    {items.slice(0, MAX_CHIPS).map((item) => (
                      <span
                        key={item.key}
                        className={`truncate rounded px-1 text-[11px] leading-5 ${COLORS[itemColor(item)].chip} ${
                          item.type === "class"
                            ? "border-l-2 border-current/40"
                            : ""
                        }`}
                      >
                        <span className="hidden sm:inline">
                          {item.start &&
                          !(item.type === "event" && item.event.allDay)
                            ? `${item.start} `
                            : ""}
                        </span>
                        {itemTitle(item)}
                      </span>
                    ))}
                    {items.length > MAX_CHIPS && (
                      <span className="px-1 text-[11px] text-zinc-500">
                        {t("calendar.more", { n: items.length - MAX_CHIPS })}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* 選択日の予定 */}
          <aside className="flex w-full flex-col gap-3 rounded-2xl border border-zinc-200 bg-white p-4 lg:w-80 dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs text-zinc-500">
                  {t(kind === "shared" ? "calendar.shared" : "calendar.personal")}
                </p>
                <h3 className="font-semibold">{longDate(selectedKey)}</h3>
              </div>
              {!guest && (
                <button
                  onClick={() => openNew(selectedKey)}
                  disabled={!events}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {t("common.add")}
                </button>
              )}
            </div>

            {selectedItems.length === 0 ? (
              <p className="py-6 text-center text-sm text-zinc-500">
                {t("common.noEvents")}
              </p>
            ) : (
              <ul className="space-y-2">
                {selectedItems.map((item) =>
                  item.type === "event" && guest ? (
                    <li
                      key={item.key}
                      className="flex w-full items-start gap-3 rounded-xl p-2"
                    >
                      <EventSummary event={item.event} t={t} />
                    </li>
                  ) : item.type === "event" ? (
                    <li key={item.key}>
                      <button
                        onClick={() =>
                          setEditing({ event: item.event, isNew: false })
                        }
                        className="flex w-full items-start gap-3 rounded-xl p-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900"
                      >
                        <EventSummary event={item.event} t={t} />
                      </button>
                    </li>
                  ) : (
                    <li key={item.key}>
                      <button
                        onClick={() => setShowTimetables(true)}
                        className="flex w-full items-start gap-3 rounded-xl p-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900"
                      >
                        <ClassSummary cls={item.cls} t={t} />
                      </button>
                    </li>
                  ),
                )}
              </ul>
            )}

            {!guest && (
              <p className="mt-auto text-xs text-zinc-400">
                {t("calendar.hintDoubleClick")}
              </p>
            )}
          </aside>
        </div>
        </>
        )}

        {showToday && (
          <TodayDialog
            today={today}
            classes={timetables ? todayClasses : null}
            sharedOnly={guest}
            onClose={closeToday}
          />
        )}

        {showTimetables && !guest && (
          <TimetableManager today={today} onClose={closeTimetables} />
        )}

        <ReminderWatcher timetables={guest ? null : timetables} />

        {editing && (
          <EventDialog
            key={`${kind}:${editing.event.id}`}
            kind={kind}
            event={editing.event}
            isNew={editing.isNew}
            onClose={closeDialog}
          />
        )}
      </div>
    </>
  );
}

function EventSummary({
  event: e,
  t,
}: {
  event: CalendarEvent;
  t: Translate;
}) {
  return (
    <>
      <span
        className={`mt-1.5 size-2.5 shrink-0 rounded-full ${COLORS[e.color].dot}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{e.title}</span>
        <span className="block text-xs text-zinc-500 tabular-nums">
          {e.allDay ? t("common.allDay") : `${e.start ?? ""}${e.end ? ` 〜 ${e.end}` : ""}`}
          {e.notifyBefore !== undefined && (
            <span className="ml-2" title={t("calendar.notifyOn")}>
              🔔 {formatNotifyBefore(e.notifyBefore, t)}
            </span>
          )}
        </span>
        {e.memo && (
          <span className="mt-1 block text-xs whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">
            {e.memo}
          </span>
        )}
      </span>
    </>
  );
}

export function ClassSummary({
  cls: c,
  t,
}: {
  cls: ClassOccurrence;
  t: Translate;
}) {
  return (
    <>
      <span
        className={`mt-1.5 size-2.5 shrink-0 rounded-sm ${COLORS[c.color].dot}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{c.subject}</span>
        <span className="block text-xs text-zinc-500 tabular-nums">
          {c.start} 〜 {c.end}
          {c.room ? ` · ${c.room}` : ""}
        </span>
        <span className="block truncate text-xs text-zinc-400">
          {t("calendar.timetableLabel", { title: c.timetableTitle })}
        </span>
        {c.memo && (
          <span className="mt-1 block text-xs whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">
            {c.memo}
          </span>
        )}
      </span>
    </>
  );
}
