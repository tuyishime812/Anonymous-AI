import { Manrope } from "next/font/google";
import "./globals.css";

const manrope = Manrope({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  display: "swap",
});

export const metadata = {
  title: "Anonymous AI",
  description:
    "Turn every message into ready-to-post clips. Anonymous AI transcribes your video, finds the strongest moments, and cuts them into vertical clips with subtitles.",
  other: {
    "claude:search":
      "Anonymous AI turns a full video into short vertical clips. Paste a YouTube link or upload a file, watch the transcribe, find moments and cut steps, then review a grid of 9:16 clips with titles, captions and scores. Clean professional SaaS look. Similar to Viral Miner or Opus Clip, made for churches.",
  },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body className={manrope.className}>{children}</body>
    </html>
  );
}
