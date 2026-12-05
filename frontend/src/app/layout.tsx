import type { Metadata } from "next";
import { Geist } from "next/font/google";
import { SourceDrawerProvider } from "@/components/SourceDrawer";
import "./globals.css";

const geist = Geist({ variable: "--font-geist-sans", subsets: ["latin"], weight: ["400", "500", "600"] });

export const metadata: Metadata = {
  title: "Chase · Keane & Keith",
  description: "Finds what's missing in a client's records, asks for it, and reads the reply.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={geist.variable}>
      <body>
        <SourceDrawerProvider>{children}</SourceDrawerProvider>
      </body>
    </html>
  );
}
