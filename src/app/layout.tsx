import type { Metadata, Viewport } from "next";
import { DM_Mono, Jost } from "next/font/google";
import "./globals.css";

/*
  Jost is a Futura revival — the geometric sans the Bauhaus printshop was
  reaching for. DM Mono is its monospaced counterpart: same circle-and-line
  construction, used only where digits must line up.
*/
const jost = Jost({
  variable: "--font-jost",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const mono = DM_Mono({
  variable: "--font-mono-grid",
  subsets: ["latin"],
  weight: ["400", "500"],
});

export const metadata: Metadata = {
  title: "Distance Games — two players, one board, any distance",
  description:
    "Play Connect Four, Dots & Boxes, and Battleship with someone anywhere in the world. Share a link, play in real time.",
};

/**
 * `viewportFit: "cover"` so the masthead bar reaches the edge on a notched
 * phone, and zoom is left enabled — a game you can't pinch is a game somebody
 * can't read, and the double-tap problem it would solve is already handled by
 * `touch-action: none` on the canvases and the pads.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f0ebdf",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${jost.variable} ${mono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        {/*
          The masthead bar. Three primaries in unequal measure — the Bauhaus
          never divided a plane into equal thirds — sitting on a black rule.
          It appears on every page and is the whole of the branding.
        */}
        <div aria-hidden className="flex h-2.5 w-full shrink-0 border-b-2 border-[var(--ink)]">
          <span className="flex-[5] bg-[var(--p0)]" />
          <span className="flex-[2] bg-[var(--accent)]" />
          <span className="flex-[3] bg-[var(--p1)]" />
        </div>
        {children}
      </body>
    </html>
  );
}
