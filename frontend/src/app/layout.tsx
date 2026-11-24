import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Call Intelligence | Durozen",
  description: "AI Call Intelligence Platform",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
