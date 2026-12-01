import { currentUser, unauthorized } from "@/lib/server/auth";
import { apiError } from "@/lib/server/http";
import {
  deletePushSubscription,
  parseSubscription,
  pushConfigured,
  savePushSubscription,
} from "@/lib/server/push";

/** この端末に、授業の通知を届けるよう登録する */
export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return unauthorized();
  if (!pushConfigured()) return apiError("server", 503);
  const body = (await request.json().catch(() => null)) as {
    subscription?: unknown;
    lang?: unknown;
  } | null;
  const sub = parseSubscription(body?.subscription, body?.lang);
  if (!sub) return apiError("invalid", 400);
  await savePushSubscription(user.studentId, sub);
  return Response.json({ ok: true });
}

/** この端末への通知をやめる (ログアウト時・通知をオフにしたとき) */
export async function DELETE(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    endpoint?: unknown;
  } | null;
  if (typeof body?.endpoint !== "string") return apiError("invalid", 400);
  await deletePushSubscription(body.endpoint);
  return Response.json({ ok: true });
}
