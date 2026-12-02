import "./globals.css";
import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Logo } from "@/components/ui";

export const metadata: Metadata = {
  title: "BazaarAI",
  description: "Urdu / Roman Urdu / English sales and support assistant for small online stores",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f4ef" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1318" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col">
        <header className="sticky top-0 z-20 border-b backdrop-blur-md" style={{ borderColor: "var(--line)", background: "color-mix(in srgb, var(--bg) 80%, transparent)" }}>
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
            <Link href="/" className="flex items-center gap-2.5">
              <Logo />
              <span className="text-lg font-bold tracking-tight">Bazaar<span style={{ color: "var(--brand)" }}>AI</span></span>
            </Link>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
        <footer className="border-t py-5 text-center text-xs muted" style={{ borderColor: "var(--line)" }}>
          BazaarAI · English · اردو · Roman Urdu · Stores marked “Synthetic” use generated demo data.
        </footer>
      </body>
    </html>
  );
}
