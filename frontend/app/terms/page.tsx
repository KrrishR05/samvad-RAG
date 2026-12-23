import type { Metadata } from "next";
import Link from "next/link";
import { SamvadLogo, SamvadWordmark } from "@/components/ui/Icons";

export const metadata: Metadata = {
  title: "Terms & Conditions | SAMVAD",
  description:
    "Terms of Use governing access to SAMVAD's multilingual retrieval-augmented workspace, voice features, BYOK integrations, and accounts.",
};

const SECTIONS = [
  {
    title: "1. Acceptance of Terms",
    items: [
      "By accessing or using SAMVAD ('the Service'), you agree to these Terms & Conditions and our Privacy Policy. If you do not agree, please discontinue use of the Service.",
    ],
  },
  {
    title: "2. Account Responsibilities",
    items: [
      "You are responsible for maintaining the confidentiality of your account credentials and for all activity performed under your account.",
      "Provide accurate account details when registering and use a strong password of at least 8 characters. Password confirmation is required to delete your account.",
      "You may not share session tokens, attempt unauthorized access to another user's workspace or data, or abuse rate limits.",
    ],
  },
  {
    title: "3. Uploaded Content & Acceptable Use",
    items: [
      "You retain ownership of documents and queries you submit to SAMVAD. You confirm you have the right to upload and process any files you add to your Knowledge Base.",
      "Do not upload malware, unlawful material, or content that violates third-party intellectual property, privacy, or applicable laws.",
      "Upload size and per-user document limits apply on the Free tier to maintain platform stability.",
    ],
  },
  {
    title: "4. AI-Generated Output Disclaimer",
    items: [
      "SAMVAD grounds responses in retrieved source passages and surfaces bracketed citations to help you verify claims. However, AI-generated summaries may still contain errors or omissions.",
      "Always verify critical, legal, medical, financial, or academic decisions directly against original cited documents.",
    ],
  },
  {
    title: "5. Free Tier, BYOK & Upcoming Pro Plan",
    items: [
      "The Free tier is provided with fair-use limits that may be adjusted as traffic grows. Users may connect their own API keys (BYOK) at zero platform markup — usage under BYOK is governed by your respective provider's terms and billing.",
      "Joining the SAMVAD Pro waitlist expresses interest only and does not create a paid subscription or charge.",
    ],
  },
  {
    title: "6. Service Availability & Suspension",
    items: [
      "We strive for reliable uptime but do not guarantee uninterrupted availability, especially during beta/preview updates or third-party AI provider outages.",
      "We reserve the right to suspend or terminate accounts that violate these terms, abuse automated endpoints, or compromise platform security.",
    ],
  },
  {
    title: "7. Limitation of Liability",
    items: [
      "To the maximum extent permitted by law, SAMVAD is provided 'as is' without warranties of any kind. We are not liable for indirect, incidental, or consequential damages arising from use of the Service or reliance on AI-generated outputs.",
    ],
  },
];

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 group">
            <SamvadLogo className="w-7 h-7 shrink-0" />
            <SamvadWordmark className="h-[14px] w-auto" />
          </Link>
          <div className="flex items-center gap-3 text-xs">
            <Link
              href="/privacy"
              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Privacy
            </Link>
            <Link
              href="/"
              className="px-3 py-1.5 rounded-lg font-semibold bg-[var(--accent)] text-[#0C1412] hover:bg-[var(--accent-hover)] transition-colors"
            >
              Back to Workspace
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-8">
        <div className="space-y-3 border-b border-[var(--border-subtle)] pb-7">
          <p className="text-[11px] font-mono-tech uppercase tracking-widest text-[var(--accent)]">
            Legal &amp; Trust
          </p>
          <h1 className="font-display font-bold text-3xl sm:text-4xl tracking-tight">
            Terms &amp; Conditions
          </h1>
          <p className="text-sm text-[var(--text-secondary)] max-w-2xl leading-relaxed">
            These terms outline the rules for using SAMVAD, protecting your account,
            handling uploaded documents, and working responsibly with AI-generated answers.
          </p>
          <p className="text-xs font-mono-tech text-[var(--text-muted)]">
            Last updated: December 24, 2026
          </p>
        </div>

        <div className="space-y-6">
          {SECTIONS.map((sec) => (
            <section
              key={sec.title}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 sm:p-6 space-y-3"
            >
              <h2 className="font-display font-semibold text-base sm:text-lg text-[var(--text-primary)]">
                {sec.title}
              </h2>
              <ul className="space-y-2 text-sm text-[var(--text-secondary)] leading-relaxed list-disc pl-5">
                {sec.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <footer className="pt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-muted)] border-t border-[var(--border-subtle)]">
          <span>&copy; {new Date().getFullYear()} SAMVAD | संवाद</span>
          <div className="flex items-center gap-4">
            <Link href="/privacy" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              Privacy Policy
            </Link>
            <Link href="/" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              Open Workspace
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
