import { connection } from "next/server";
import { readData, updateData } from "@/lib/server/db";
import {
  pushConfigured,
  scheduleExactRuns,
  sendClassReminders,
  subscriptionSummary,
} from "@/lib/server/push";

/** 定期実行が動いているか確かめるための記録 */
type CronStatus = {
  lastRunAt?: string;
  lastResult?: { notifications: number; delivered: number; failed: number };
  runs?: number;
  /** 時刻ちょうどの予約で呼ばれた最後の回 */
  lastExactRun?: {
    scheduledAt: string;
    ranAt: string;
    lateSeconds: number;
    notifications: number;
    delivered: number;
  };
};
const STATUS = "cron-status";

/**
 * 授業の通知を送る。外部の定期実行 (Upstash QStash など) から 5 分ごとに呼ぶ。
 * Authorization: Bearer <CRON_SECRET> が必要。
 *
 * 確認用: ?dryRun=1 で送らずに「送る予定」と、最後に定期実行された時刻を返す。
 * ?now=ISO日時 で時刻を指定できる。
 */
async function handle(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET;
  if (!secret || !pushConfigured()) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }
  // 「Bearer」のあとのスペースの数や前後の空白が違っても受け付ける
  const token = (request.headers.get("authorization") ?? "")
    .trim()
    .replace(/^Bearer\s+/i, "");
  if (token !== secret) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const url = new URL(request.url);
  const nowParam = url.searchParams.get("now");
  const now = nowParam ? new Date(nowParam) : new Date();
  if (Number.isNaN(now.getTime())) {
    return Response.json({ error: "invalid now" }, { status: 400 });
  }
  const dryRun = url.searchParams.get("dryRun") === "1";
  // 予約した時刻ちょうどの呼び出しなら、その予約時刻 (ミリ秒)
  const exactAt = Number(request.headers.get("x-exact-at")) || null;
  const result = await sendClassReminders(now, { dryRun });
  // 少し先の通知時刻を、時刻ちょうどに呼んでもらうよう予約する
  const schedule = await scheduleExactRuns(url.origin, now, { dryRun });

  let status: CronStatus;
  if (dryRun) {
    status = await readData<CronStatus>(STATUS, {});
  } else {
    status = await updateData<CronStatus, CronStatus>(STATUS, {}, (s) => {
      const value: CronStatus = {
        ...s,
        lastRunAt: new Date().toISOString(),
        lastResult: {
          notifications: result.notifications,
          delivered: result.delivered,
          failed: result.failed,
        },
        runs: (s.runs ?? 0) + 1,
      };
      if (exactAt) {
        value.lastExactRun = {
          scheduledAt: new Date(exactAt).toISOString(),
          ranAt: now.toISOString(),
          // 予約時刻からどれだけ遅れて呼ばれたか (秒)
          lateSeconds: Math.round((now.getTime() - exactAt) / 100) / 10,
          notifications: result.notifications,
          delivered: result.delivered,
        };
      }
      return { value, result: value };
    });
  }

  // 確認用 (dryRun のときだけ)：人ごとの通知の届け先の数
  const devices = dryRun ? await subscriptionSummary() : undefined;

  return Response.json(
    { now: now.toISOString(), dryRun, ...result, schedule, cron: status, devices },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export const GET = handle;
export const POST = handle;
