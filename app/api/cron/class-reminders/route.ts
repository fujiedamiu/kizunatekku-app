import { connection } from "next/server";
import { readData, updateData } from "@/lib/server/db";
import { pushConfigured, sendClassReminders } from "@/lib/server/push";

/** 定期実行が動いているか確かめるための記録 */
type CronStatus = {
  lastRunAt?: string;
  lastResult?: { notifications: number; delivered: number; failed: number };
  runs?: number;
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
  const result = await sendClassReminders(now, { dryRun });

  let status: CronStatus;
  if (dryRun) {
    status = await readData<CronStatus>(STATUS, {});
  } else {
    status = await updateData<CronStatus, CronStatus>(STATUS, {}, (s) => {
      const value: CronStatus = {
        lastRunAt: new Date().toISOString(),
        lastResult: {
          notifications: result.notifications,
          delivered: result.delivered,
          failed: result.failed,
        },
        runs: (s.runs ?? 0) + 1,
      };
      return { value, result: value };
    });
  }

  return Response.json(
    { now: now.toISOString(), dryRun, ...result, cron: status },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export const GET = handle;
export const POST = handle;
