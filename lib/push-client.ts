/**
 * ブラウザ側のプッシュ通知の登録 (アプリを閉じていても授業の通知が届くようにする)。
 * サーバーには「この端末への通知の届け先」だけを送る。
 */
import type { Lang } from "./i18n/core";

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";
const SW_URL = "/sw.js";

/**
 * この端末でサーバーからのプッシュ通知を受け取る状態か。
 * true の間は、画面側からは授業の通知を出さない (同じ通知が重なって届かないように)。
 */
let pushActive = false;
export const isPushActive = () => pushActive;

/**
 * 授業の通知をサーバー (プッシュ通知) に任せてよいか。
 * プッシュ通知が使えて通知が許可されているブラウザなら true。
 * 起動直後でまだ登録の確認が終わっていなくても、すぐ判断できるようにしている
 * (起動直後に画面からも通知を出して、同じ通知が重なるのを防ぐ)。
 */
export function pushHandlesClassNotifications(): boolean {
  if (pushActive) return true;
  return (
    pushSupported() &&
    Boolean(VAPID_PUBLIC_KEY) &&
    Notification.permission === "granted"
  );
}

export type PushStatus =
  | "on"
  /** このブラウザはプッシュ通知に対応していない */
  | "unsupported"
  /** iPhone / iPad で、ホーム画面に追加していない */
  | "needsInstall"
  /** 通知が許可されていない */
  | "denied"
  /** サーバー側の準備ができていない・登録に失敗した */
  | "failed";

function isIos(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = window.atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration() {
  await navigator.serviceWorker.register(SW_URL, {
    scope: "/",
    updateViaCache: "none",
  });
  return navigator.serviceWorker.ready;
}

/**
 * プッシュ通知を有効にする。ボタンを押した操作の中で呼ぶ (通知の許可を求めるため)。
 */
export async function enablePush(lang: Lang): Promise<PushStatus> {
  if (!pushSupported()) return isIos() && !isStandalone() ? "needsInstall" : "unsupported";
  if (!VAPID_PUBLIC_KEY) return "failed";
  const permission =
    Notification.permission === "default"
      ? await Notification.requestPermission()
      : Notification.permission;
  if (permission !== "granted") return "denied";
  try {
    const reg = await registration();
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      }));
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: sub.toJSON(), lang }),
    });
    pushActive = res.ok;
    return res.ok ? "on" : "failed";
  } catch {
    pushActive = false;
    return "failed";
  }
}

/**
 * すでに通知を許可している端末で、登録をサーバーと合わせる (起動時・言語を変えたとき)。
 * 許可を求めることはしない。
 */
export async function syncPush(lang: Lang): Promise<void> {
  if (!pushSupported() || !VAPID_PUBLIC_KEY) return;
  if (Notification.permission !== "granted") return;
  await enablePush(lang).catch(() => {});
}

/** この端末へのプッシュ通知をやめる */
export async function disablePush(): Promise<void> {
  pushActive = false;
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration(SW_URL);
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await fetch("/api/push/subscribe", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => {});
    await sub.unsubscribe();
  } catch {
    // 通知の解除に失敗しても、ほかの操作は続ける
  }
}
