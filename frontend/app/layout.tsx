import type { Metadata, Viewport } from "next";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";
import { ThemeProvider } from "@/components/layout/ThemeProvider";
import { AuthProvider } from "@/context/AuthContext";
import { KnowledgeBaseProvider } from "@/context/KnowledgeBaseContext";

const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || "https://samvadai.app"
).replace(/\/+$/, "");

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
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
            __html: `(function(){try{var t=localStorage.getItem("samvad_theme_v1");if(t==="light"||t==="dark"){document.documentElement.setAttribute("data-theme",t);}if(localStorage.getItem("samvad_explicit_logout")!=="true"){var tk=localStorage.getItem("samvad_auth_token");var u=localStorage.getItem("samvad_auth_user");if(tk&&u){var p=JSON.parse(u);if(p&&typeof p.name==="string"&&p.name.trim()){var nm=p.name.replace(/[\\u0000-\\u001f\\u007f]/g,"").trim();var pts=nm.split(/\\s+/).filter(Boolean);var ini=pts.length>1?(pts[0][0]+pts[pts.length-1][0]).toUpperCase():(pts[0]?pts[0][0].toUpperCase():"?");document.documentElement.setAttribute("data-auth","in");document.documentElement.style.setProperty("--samvad-user-name",JSON.stringify(nm));document.documentElement.style.setProperty("--samvad-user-initials",JSON.stringify(ini));}}}}catch(e){}})();`,
          }}
        />
      </head>
      <body className="min-h-screen antialiased selection:bg-[var(--accent-soft)] selection:text-[var(--text-primary)]">
        <ThemeProvider>
          <AuthProvider>
            <KnowledgeBaseProvider>
              {children}
            </KnowledgeBaseProvider>
          </AuthProvider>
        </ThemeProvider>
        <Analytics />
      </body>
    </html>
  );
}
