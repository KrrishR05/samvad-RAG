import type { Metadata } from "next";
import Link from "next/link";
import FaqAccordion, { type FaqCategory } from "@/components/faq/FaqAccordion";
import { SamvadLogo, SamvadWordmark } from "@/components/ui/Icons";

export const metadata: Metadata = {
  title: "FAQ",
  description:
    "Frequently asked questions about SAMVAD — what it is, how to upload documents, Indic voice support, BYOK, hybrid RAG retrieval, privacy, and accounts.",
};

const FAQ_CATEGORIES: FaqCategory[] = [
  {
    title: "About SAMVAD",
    description: "What the platform does and who built it.",
    items: [
      {
        id: "what-is-samvad",
        question: "What is SAMVAD?",
        answer:
          "SAMVAD (संवाद) is a voice-first, multilingual Retrieval-Augmented Generation (RAG) research workspace. Upload your own documents, ask questions by typing or speaking, and get grounded answers backed by clickable source citations — so you can verify where every claim comes from.",
      },
      {
        id: "who-built-samvad",
        question: "Who built SAMVAD?",
        answer: (
          <>
            SAMVAD is independently built by{" "}
            <a
              href="https://x.com/KRaj_05"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--text-primary)] font-medium underline underline-offset-4 decoration-[var(--accent-border)] hover:decoration-[var(--accent)] hover:text-[var(--accent)] transition-colors"
            >
              Krrish Raj
            </a>
            . You can reach out directly or report bugs and suggestions on the{" "}
            <Link
              href="/contact"
              className="text-[var(--text-primary)] font-medium underline underline-offset-4 decoration-[var(--accent-border)] hover:decoration-[var(--accent)] hover:text-[var(--accent)] transition-colors"
            >
              Contact page
            </Link>
            .
          </>
        ),
      },
      {
        id: "is-samvad-free",
        question: "Is SAMVAD free to use?",
        answer:
          "Yes. During preview, all accounts are on the SAMVAD Free tier, which includes daily free-tier queries, Indic voice STT/TTS, hybrid retrieval with clickable citations, and unlimited usage when you plug in your own API key (BYOK). A paid SAMVAD Pro tier is planned for later, and joining its waitlist is completely free.",
      },
      {
        id: "meaning-of-name",
        question: "What does “SAMVAD | संवाद” mean?",
        answer:
          "“Samvad” (संवाद) means dialogue or meaningful conversation in Hindi and Sanskrit. It reflects the goal of turning dense documents into natural, evidence-backed conversations across English and Indian languages.",
      },
    ],
  },
  {
    title: "How to Use SAMVAD",
    description: "Uploading files, asking questions, voice mode, and custom models.",
    items: [
      {
        id: "how-to-start",
        question: "How do I get started?",
        answer:
          "Create an account (or continue without signing in for a quick local preview), open Knowledge Base in the sidebar, and upload a document — or load the sample dossier to test instantly. Then return to Workspace and ask a question by typing or tapping the microphone button.",
      },
      {
        id: "file-formats-and-limits",
        question: "What file formats and sizes can I upload?",
        answer:
          "SAMVAD supports PDF, DOCX, TXT, Markdown (MD), HTML, and JSON files up to 10 MB per file. Once uploaded, documents are parsed, split into searchable chunks, deduplicated automatically, and indexed for your private workspace.",
      },
      {
        id: "voice-languages",
        question: "Which voice languages does SAMVAD support?",
        answer:
          "Voice input (speech-to-text via Sarvam Saaras v3) and spoken playback (text-to-speech via Sarvam Bulbul v3) currently support 6 languages in the app: English, Hindi, Bengali, Tamil, Telugu, and Marathi.",
      },
      {
        id: "how-byok-works",
        question: "Can I use my own LLM or voice API key (BYOK)?",
        answer:
          "Yes. Open Settings → Backend & Models to select a provider, enter your own API key, and save. Keys are validated against the chosen provider so you don't accidentally paste a mismatched key, and the sidebar and Pipeline Explorer immediately reflect your active model.",
      },
      {
        id: "query-failed-retry",
        question: "What if a query or voice recording fails due to a network issue?",
        answer:
          "Failed text and voice queries include an inline Retry button right on the card so you can re-run the same turn once you're back online. For voice queries, you can also click Record Again to capture a fresh recording and replace the failed turn in place.",
      },
      {
        id: "keyboard-shortcuts",
        question: "Are there keyboard shortcuts for desktop users?",
        answer:
          "Yes. Press Ctrl+K (or Cmd+K on Mac) to open the command palette, or use navigation chords like G then W (Workspace), G then D (Knowledge Base), G then P (Pipeline Explorer), G then A (Analytics), and G then S (Settings).",
      },
    ],
  },
  {
    title: "How It Works Under the Hood",
    description: "Honest overview of retrieval, reranking, grounding, and storage.",
    items: [
      {
        id: "how-rag-pipeline-works",
        question: "How does SAMVAD answer questions from my documents?",
        answer:
          "When you submit a query, SAMVAD optionally transcribes speech, analyzes the query language, runs hybrid retrieval across your indexed document chunks, fuses and reranks the best candidates, builds a cited context window, checks evidence strength, and synthesizes a grounded answer using the active LLM.",
      },
      {
        id: "hybrid-rrf",
        question: "What is Hybrid Retrieval and RRF?",
        answer:
          "SAMVAD combines two complementary search methods: keyword-based BM25 lexical search (great for exact terms, acronyms, and numbers) and dense cosine similarity search over document embeddings (great for conceptual phrasing). Their ranked lists are combined using Reciprocal Rank Fusion (RRF), and you can inspect the exact pipeline stages in Pipeline Explorer.",
      },
      {
        id: "reranking-explained",
        question: "How does reranking work?",
        answer:
          "After hybrid retrieval gathers candidate chunks, SAMVAD applies a lexical-alignment reranker by default to promote passages that best match your query's terms and structure. An optional Gemini-powered reranking mode can also be configured on the backend.",
      },
      {
        id: "grounding-and-abstention",
        question: "How does SAMVAD reduce hallucinations?",
        answer:
          "Every answer includes inline numbered citations linked to the exact source chunk shown in the Evidence drawer. Before calling the LLM, SAMVAD can abstain if retrieved evidence is too weak. After generation, a grounding check evaluates whether the answer stays supported by the retrieved context and flags unsupported responses (`grounded=False`) instead of silently pretending they're verified.",
      },
      {
        id: "sha256-dedup",
        question: "What is SHA-256 deduplication?",
        answer:
          "SHA-256 generates a unique fingerprint of a file's contents. If you upload the exact same document twice inside your workspace, SAMVAD recognizes the matching fingerprint and avoids duplicating identical chunks in your index.",
      },
    ],
  },
  {
    title: "Accounts, Privacy & Security",
    description: "How your documents, passwords, API keys, and sessions are protected.",
    items: [
      {
        id: "where-data-is-stored",
        question: "Where are my account and documents stored?",
        answer:
          "User accounts, sessions, uploaded document records, parsed text chunks, and Pro waitlist entries are stored in PostgreSQL. In-memory vector/retrieval indexes are automatically rebuilt from PostgreSQL whenever the backend starts. Your sidebar chat sessions and UI preferences are saved per user in your browser's localStorage.",
      },
      {
        id: "workspace-isolation",
        question: "Can other users see my uploaded documents or chat sessions?",
        answer:
          "No. Documents, chunks, and queries are scoped to your authenticated user ID on the backend, and workspace sessions in your browser are isolated under your own account key so signing into a different account shows a separate workspace.",
      },
      {
        id: "byok-key-storage",
        question: "Do you save my BYOK API keys on your server?",
        answer:
          "No. API keys you add in Settings → Backend & Models stay in your browser and are sent only as request headers when you run a query or voice action. They are never saved to SAMVAD's database.",
      },
      {
        id: "password-and-deletion",
        question: "How are passwords protected, and how do I delete my account?",
        answer:
          "Passwords are stored using salted PBKDF2-HMAC-SHA256 hashes (never plaintext). Reset links are single-use, hashed in the database, and expire after 30 minutes. To permanently delete your account and associated documents, open Settings → Account & Profile → Danger Zone and confirm using your account password.",
      },
      {
        id: "verify-email-why",
        question: "Why didn't my verification or reset email show in Primary?",
        answer:
          "While SAMVAD is in pre-launch preview using Gmail SMTP, emails can occasionally land in Spam or All Mail. Check those folders and mark them as Not Spam — once SAMVAD moves to its custom domain with SPF, DKIM, and DMARC configured, emails will route cleanly to your Primary inbox.",
      },
    ],
  },
];

export default function FaqPage() {
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 group shrink-0">
            <SamvadLogo className="w-7 h-7 shrink-0" />
            <SamvadWordmark className="h-[14px] w-auto" />
          </Link>
          <div className="flex items-center gap-3 sm:gap-4 text-xs">
            <Link
              href="/contact"
              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Contact
            </Link>
            <Link
              href="/privacy"
              className="hidden sm:inline text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Privacy
            </Link>
            <Link
              href="/terms"
              className="hidden sm:inline text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Terms
            </Link>
            <Link
              href="/"
              className="px-3 py-1.5 rounded-lg font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors shrink-0"
            >
              Back to Workspace
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-10">
        <div className="space-y-3 border-b border-[var(--border-subtle)] pb-8">
          <h1 className="font-display font-bold text-3xl sm:text-5xl tracking-tight">
            Frequently Asked Questions
          </h1>
          <p className="text-sm sm:text-base text-[var(--text-secondary)] max-w-2xl leading-relaxed">
            Clear answers about what SAMVAD does, how to use voice and document search,
            how retrieval works under the hood, and how your data stays private.
          </p>
        </div>

        <FaqAccordion categories={FAQ_CATEGORIES} />

        {/* Still have questions callout */}
        <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-6 sm:p-7 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display font-semibold text-base sm:text-lg text-[var(--text-primary)]">
              Still have a question?
            </h2>
            <p className="text-sm text-[var(--text-secondary)]">
              Report an issue, suggest a feature, or say hi directly.
            </p>
          </div>
          <Link
            href="/contact"
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors shrink-0"
          >
            <span>Go to Contact</span>
            <span aria-hidden="true">&rarr;</span>
          </Link>
        </section>

        <footer className="pt-5 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-muted)] border-t border-[var(--border-subtle)]">
          <span className="text-[var(--accent)] font-medium">&copy; {new Date().getFullYear()} SAMVAD | संवाद</span>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/contact" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              Contact
            </Link>
            <Link href="/privacy" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              Privacy Policy
            </Link>
            <Link href="/terms" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              Terms &amp; Conditions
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
