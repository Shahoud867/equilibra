import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Equilibra — Game-Theoretic Pricing & Promo War-Room",
  description:
    "AI-native game-theoretic pricing and promo war-room for D2C ecommerce brands and agency partners. Protect gross margin, detect competitor stockouts, and compute Nash Equilibrium pricing.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#060a13] text-slate-100 antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
