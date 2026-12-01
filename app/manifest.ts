import type { MetadataRoute } from "next";

/** ホーム画面に追加したとき、アプリのように開くための設定 (iPhone の通知にも必要) */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "キズナテック カレンダー",
    short_name: "キズナテック",
    description: "みんなの予定と授業を、1つのカレンダーで",
    start_url: "/",
    display: "standalone",
    background_color: "#fafafa",
    theme_color: "#C2410C",
    icons: [
      { src: "/icon-192x192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512x512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icon-512x512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
