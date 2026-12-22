import type { Metadata } from "next";
import { Geist_Mono, Outfit } from "next/font/google";
import "./globals.css";

const outfit = Outfit({
  variable: "--font-outfit",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Kydos CRM",
  description: "Customer relationships, messaging and automation for Kydos Digital",
};

// Applies the saved theme and sidebar colour before first paint so there is no flash. Light is the default.
const themeScript = `try{if(localStorage.getItem("kydos-theme")==="dark")document.documentElement.dataset.theme="dark";if(localStorage.getItem("kydos-side")==="light")document.documentElement.dataset.side="light"}catch(e){}`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en-GB"
      suppressHydrationWarning
      className={`${outfit.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
