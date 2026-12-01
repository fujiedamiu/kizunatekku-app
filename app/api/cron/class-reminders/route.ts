import { connection } from "next/server";
import { pushConfigured, sendClassReminders } from "@/lib/server/push";

/**
 * 授業の通知を送る。外部の定期実行 (Upstash QStash など) から 5 分ごとに呼ぶ。
 * Authorization: Bearer <CRON_SECRET> が必要。
 *
 * 確認用: ?dryRun=1 で送らずに「送る予定」だけ返す。?now=ISO日時 で時刻を指定できる。
 */
async function handle(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET;
  if (!secret || !pushConfigured()) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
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
  return Response.json(
    { now: now.toISOString(), dryRun, ...result },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export const GET = handle;
export const POST = handle;
