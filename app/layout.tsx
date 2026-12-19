import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TaskFlow · CSM Task Tracker",
  description: "Team tasks, updates, and management review.",
  icons: {
    icon: "/taskflow.svg",
    shortcut: "/taskflow.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
