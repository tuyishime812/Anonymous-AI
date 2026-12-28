import "./globals.css";

export const metadata = {
  title: "Anonymous AI",
  description:
    "Anonymous AI is a focused video clipping workspace for creating clean, share-ready clips from long-form videos.",
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
