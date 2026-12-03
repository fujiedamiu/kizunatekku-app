import webpush from "web-push";
import { isLang, translator, type Lang } from "../i18n/core";
import {
  CLASS_NOTIFY_BEFORE_MIN,
  classReminderText,
  mergeSameTimeReminders,
  type DueClassReminder,
} from "../notifications";
import { expandTimetables } from "../timetable";
import { readData, updateData } from "./db";
import { listMyTimetables } from "./timetables";

/**
 * プッシュ通知 (アプリを閉じていても届く通知)。
 *
 * - ブラウザごとの「通知の届け先」(PushSubscription) を学籍番号ごとに保存する
 * - 定期実行 (/api/cron/class-reminders) から sendClassReminders を呼び、
 *   授業の 5 分前と開始時刻に通知を送る
 */

export type StoredSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** 通知の文言の言語 */
  lang: Lang;
  updatedAt: string;
};

type Subscriptions = Record<string, StoredSubscription[]>;
const SUBS = "push-subscriptions";
/** 送った通知の記録 (同じ通知を二度送らないため) */
const SENT = "push-sent";
const SENT_KEEP_MS = 2 * 24 * 60 * 60 * 1000;

/** 開始のお知らせを、開始から何分後まで送るか (定期実行が少し遅れても届くように) */
const START_GRACE_MIN = 10;
/** 「5分前」の判定に持たせる余裕 (定期実行のずれの分) */
const BEFORE_SLACK_MIN = 0.5;

const TIME_ZONE = "Asia/Tokyo";

export function pushConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY,
  );
}

let vapidReady = false;
function setupVapid() {
  if (vapidReady) return;
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || "https://kizunatekku-app-j5f2.vercel.app",
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!,
  );
  vapidReady = true;
}

/** 受け取った値が PushSubscription の形なら、保存用に整える */
export function parseSubscription(
  value: unknown,
  lang: unknown,
): StoredSubscription | null {
  const v = value as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  } | null;
  if (
    !v ||
    typeof v.endpoint !== "string" ||
    !v.endpoint.startsWith("https://") ||
    v.endpoint.length > 1000 ||
    typeof v.keys?.p256dh !== "string" ||
    typeof v.keys?.auth !== "string"
  )
    return null;
  return {
    endpoint: v.endpoint,
    keys: { p256dh: v.keys.p256dh, auth: v.keys.auth },
    lang: isLang(lang) ? lang : "ja",
    updatedAt: new Date().toISOString(),
  };
}

/** この端末への通知を、ログイン中の人として登録する (同じ端末の前の登録は置き換える) */
export function savePushSubscription(studentId: string, sub: StoredSubscription) {
  return updateData<Subscriptions, void>(SUBS, {}, (all) => {
    const value: Subscriptions = {};
    for (const [id, list] of Object.entries(all)) {
      const rest = list.filter((s) => s.endpoint !== sub.endpoint);
      if (rest.length > 0) value[id] = rest;
    }
    value[studentId] = [...(value[studentId] ?? []), sub].slice(-10);
    return { value, result: undefined };
  });
}

export function deletePushSubscription(endpoint: string) {
  return updateData<Subscriptions, void>(SUBS, {}, (all) => {
    const value: Subscriptions = {};
    for (const [id, list] of Object.entries(all)) {
      const rest = list.filter((s) => s.endpoint !== endpoint);
      if (rest.length > 0) value[id] = rest;
    }
    return { value, result: undefined };
  });
}

/**
 * 確認用：人ごとに、通知の届け先 (端末・ブラウザ) がいくつ登録されているか。
 * 学籍番号は下 2 桁だけ、届け先は通知サービスの種類 (Google / Apple / Microsoft など) だけを返す。
 */
export async function subscriptionSummary(): Promise<
  Record<string, { count: number; services: string[]; langs: string[]; updated: string[] }>
> {
  const subs = await readData<Subscriptions>(SUBS, {});
  const out: Record<string, { count: number; services: string[]; langs: string[]; updated: string[] }> = {};
  for (const [id, list] of Object.entries(subs)) {
    out[`…${id.slice(-2)}`] = {
      count: list.length,
      services: list.map((s) => {
        const host = new URL(s.endpoint).hostname;
        if (host.includes("googleapis")) return "Google (Chrome・Android)";
        if (host.includes("apple")) return "Apple (iPhone・Safari)";
        if (host.includes("windows") || host.includes("notify")) return "Microsoft (Edge)";
        if (host.includes("mozilla")) return "Mozilla (Firefox)";
        return host;
      }),
      langs: list.map((s) => s.lang),
      updated: list.map((s) => s.updatedAt),
    };
  }
  return out;
}

/** 日本時間の今日の日付 (YYYY-MM-DD) と、0 時からの経過分 */
function tokyoNow(now: Date): { dateKey: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute) + Number(parts.second) / 60,
  };
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

type Planned = {
  studentId: string;
  reminder: DueClassReminder;
};

/** いま通知すべき授業を、通知を登録している人ごとに調べる */
async function plan(now: Date, subs: Subscriptions): Promise<Planned[]> {
  const { dateKey, minutes } = tokyoNow(now);
  const planned: Planned[] = [];
  for (const studentId of Object.keys(subs)) {
    const timetables = await listMyTimetables({ studentId, name: "" });
    const due: DueClassReminder[] = [];
    for (const cls of expandTimetables(timetables, dateKey, dateKey)) {
      const diff = toMinutes(cls.start) - minutes; // 開始までの分
      if (diff > 0 && diff <= CLASS_NOTIFY_BEFORE_MIN + BEFORE_SLACK_MIN) {
        due.push({
          key: `class|${cls.id}|${cls.start}|before`,
          cls,
          phase: "before",
          minutesLeft: Math.min(
            CLASS_NOTIFY_BEFORE_MIN,
            Math.max(1, Math.round(diff)),
          ),
        });
      } else if (diff <= 0 && diff > -START_GRACE_MIN) {
        due.push({
          key: `class|${cls.id}|${cls.start}|start`,
          cls,
          phase: "start",
          minutesLeft: 0,
        });
      }
    }
    // 時間割が重なって同じ時刻の授業が 2 つ以上あっても、通知は 1 つにまとめる
    for (const reminder of mergeSameTimeReminders(due)) {
      planned.push({ studentId, reminder });
    }
  }
  return planned;
}

// ---------------------------------------------------------------------------
// 時刻ちょうどの実行の予約 (QStash の「この時刻に呼んで」を使う)
//
// 5 分おきの定期実行だけだと、授業の時刻が 5 分きざみでないとき最大 5 分ずれる。
// そこで定期実行のたびに、少し先の「通知を送る時刻」(授業の 5 分前・開始時刻) を集め、
// その時刻ちょうどにこの API を呼んでもらうよう QStash に予約する。
// 予約は時刻ごとに 1 回なので、利用者が増えても回数はほとんど増えない。
// ---------------------------------------------------------------------------

/** 何分先までの通知時刻を予約するか */
const LOOKAHEAD_MIN = 30;
const SCHEDULED = "push-scheduled";

export function exactSchedulingConfigured(): boolean {
  return Boolean(process.env.QSTASH_TOKEN);
}

/** 日本時間の日付と HH:MM を、実際の時刻 (ミリ秒) にする */
function tokyoToEpoch(dateKey: string, hhmm: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const [h, min] = hhmm.split(":").map(Number);
  return Date.UTC(y, m - 1, d, h, min) - 9 * 60 * 60 * 1000;
}

/** これから LOOKAHEAD_MIN 分以内に通知を送る時刻 (重複なし、ミリ秒) */
async function upcomingSendTimes(
  now: Date,
  subs: Subscriptions,
): Promise<number[]> {
  const { dateKey } = tokyoNow(now);
  const t = now.getTime();
  const times = new Set<number>();
  for (const studentId of Object.keys(subs)) {
    const timetables = await listMyTimetables({ studentId, name: "" });
    for (const cls of expandTimetables(timetables, dateKey, dateKey)) {
      const start = tokyoToEpoch(dateKey, cls.start);
      for (const at of [start - CLASS_NOTIFY_BEFORE_MIN * 60_000, start]) {
        if (at > t && at <= t + LOOKAHEAD_MIN * 60_000) times.add(at);
      }
    }
  }
  return [...times].sort((a, b) => a - b);
}

export type ScheduleResult = {
  configured: boolean;
  /** 予約が必要な時刻 (ISO) */
  upcoming: string[];
  /** 今回新しく予約した時刻 (ISO) */
  booked: string[];
  failed: number;
};

/**
 * 少し先の通知時刻を、QStash に「その時刻ちょうどに呼んで」と予約する。
 * origin はこのサイトの URL (https://〜)。dryRun なら予約せずに時刻だけ返す。
 */
export async function scheduleExactRuns(
  origin: string,
  now = new Date(),
  { dryRun = false } = {},
): Promise<ScheduleResult> {
  const subs = await readData<Subscriptions>(SUBS, {});
  const upcoming = await upcomingSendTimes(now, subs);
  const result: ScheduleResult = {
    configured: exactSchedulingConfigured(),
    upcoming: upcoming.map((t) => new Date(t).toISOString()),
    booked: [],
    failed: 0,
  };
  if (dryRun || !result.configured || upcoming.length === 0) return result;

  // まだ予約していない時刻だけを選んで、予約済みにしておく
  const toBook = await updateData<Record<string, number>, number[]>(
    SCHEDULED,
    {},
    (rec) => {
      const value: Record<string, number> = {};
      for (const [k, at] of Object.entries(rec)) {
        if (Number(k) > now.getTime() - 24 * 60 * 60 * 1000) value[k] = at;
      }
      const fresh = upcoming.filter((t) => !value[String(t)]);
      for (const t of fresh) value[String(t)] = now.getTime();
      return { value, result: fresh };
    },
  );

  const base = (process.env.QSTASH_URL || "https://qstash.upstash.io").replace(/\/$/, "");
  const failedTimes: number[] = [];
  for (const at of toBook) {
    try {
      const res = await fetch(
        `${base}/v2/publish/${origin}/api/cron/class-reminders`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${process.env.QSTASH_TOKEN}`,
            "Upstash-Not-Before": String(Math.floor(at / 1000)),
            "Upstash-Forward-Authorization": `Bearer ${process.env.CRON_SECRET}`,
            // 予約した時刻 (呼ばれたときの遅れを記録するため)
            "Upstash-Forward-X-Exact-At": String(at),
            "Upstash-Deduplication-Id": `kz-class-run-${at}`,
            "Upstash-Retries": "2",
          },
        },
      );
      if (res.ok) result.booked.push(new Date(at).toISOString());
      else failedTimes.push(at);
    } catch {
      failedTimes.push(at);
    }
  }
  // 予約に失敗した時刻は、次の定期実行でもう一度予約する
  if (failedTimes.length > 0) {
    result.failed = failedTimes.length;
    await updateData<Record<string, number>, void>(SCHEDULED, {}, (rec) => {
      const value = { ...rec };
      for (const t of failedTimes) delete value[String(t)];
      return { value, result: undefined };
    });
  }
  return result;
}

export type SendResult = {
  checkedUsers: number;
  notifications: number;
  delivered: number;
  removed: number;
  failed: number;
  /** 何を送ったか (確認用) */
  items: { studentId: string; key: string; title: string }[];
};

/** 定期実行から呼ぶ：授業の 5 分前・開始時刻の通知を送る */
export async function sendClassReminders(
  now = new Date(),
  { dryRun = false } = {},
): Promise<SendResult> {
  const subs = await readData<Subscriptions>(SUBS, {});
  const planned = await plan(now, subs);

  // まだ送っていないものだけを選び、送ったことにして記録する (二重送信を防ぐ)
  const toSend = dryRun
    ? planned
    : await updateData<Record<string, number>, Planned[]>(SENT, {}, (sent) => {
        const t = now.getTime();
        const value: Record<string, number> = {};
        for (const [k, at] of Object.entries(sent)) {
          if (t - at < SENT_KEEP_MS) value[k] = at;
        }
        const fresh: Planned[] = [];
        for (const p of planned) {
          const k = `${p.studentId}|${p.reminder.key}`;
          if (value[k]) continue;
          value[k] = t;
          fresh.push(p);
        }
        return { value, result: fresh };
      });

  const result: SendResult = {
    checkedUsers: Object.keys(subs).length,
    notifications: toSend.length,
    delivered: 0,
    removed: 0,
    failed: 0,
    items: [],
  };
  if (toSend.length === 0) return result;
  if (!dryRun) setupVapid();

  const gone = new Set<string>();
  for (const { studentId, reminder } of toSend) {
    for (const sub of subs[studentId] ?? []) {
      const { title, body } = classReminderText(reminder, translator(sub.lang));
      if (sub === subs[studentId][0])
        result.items.push({ studentId, key: reminder.key, title });
      if (dryRun) continue;
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: sub.keys },
          JSON.stringify({ title, body, tag: reminder.key, url: "/" }),
          { TTL: 60 * 10, urgency: "high" },
        );
        result.delivered++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // 届け先がもう無効 (アプリを消した・通知をやめた等)
        if (status === 404 || status === 410) gone.add(sub.endpoint);
        else result.failed++;
      }
    }
  }
  for (const endpoint of gone) await deletePushSubscription(endpoint);
  result.removed = gone.size;
  return result;
}
