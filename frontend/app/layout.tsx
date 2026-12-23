import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ThemeProvider } from "@/components/layout/ThemeProvider";
import { AuthProvider } from "@/context/AuthContext";
import { KnowledgeBaseProvider } from "@/context/KnowledgeBaseContext";
import { CookieConsentBanner } from "@/components/layout/CookieConsentBanner";

const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || "https://samvad.ai"
).replace(/\/+$/, "");

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0a0f0e" },
    { media: "(prefers-color-scheme: light)", color: "#f6f5f2" },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "SAMVAD | संवाद — Intelligence Through Evidence",
    template: "%s | SAMVAD",
  },
  description:
    "Voice-first multilingual RAG research platform with strict citation grounding, hybrid RRF search, Indic voice STT/TTS, and live pipeline telemetry.",
  keywords: [
    "SAMVAD",
    "multilingual RAG",
    "Indic voice AI",
    "citation-grounded AI",
    "Sarvam AI",
    "document research",
  ],
  openGraph: {
    type: "website",
    siteName: "SAMVAD | संवाद",
    title: "SAMVAD | संवाद — Intelligence Through Evidence",
    description:
      "Voice-first multilingual RAG research platform with strict citation grounding, hybrid RRF search, and real-time pipeline telemetry.",
    url: SITE_URL,
    images: [
      {
        url: "/samvad-og-image.png",
        width: 1200,
        height: 630,
        alt: "SAMVAD | संवाद — Intelligence Through Evidence",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "SAMVAD | संवाद — Intelligence Through Evidence",
    description:
      "Voice-first multilingual RAG research platform with strict citation grounding and hybrid RRF retrieval.",
    images: ["/samvad-og-image.png"],
  },
  icons: {
    icon: "/favicon.ico",
    shortcut: "/samvad-icon.png",
    apple: "/samvad-icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme="dark"
      suppressHydrationWarning
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("samvad_theme_v1");if(t==="light"||t==="dark"){document.documentElement.setAttribute("data-theme",t);}}catch(e){}})();`,
          }}
        />
      </head>
      <body className="min-h-screen antialiased selection:bg-[var(--accent-soft)] selection:text-[var(--text-primary)]">
        <ThemeProvider>
          <AuthProvider>
            <KnowledgeBaseProvider>
              {children}
              <CookieConsentBanner />
            </KnowledgeBaseProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
