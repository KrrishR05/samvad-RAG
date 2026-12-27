"use client";

import { useState, type ReactNode } from "react";

export interface FaqItem {
  id: string;
  question: string;
  answer: ReactNode;
}

export interface FaqCategory {
  title: string;
  description: string;
  items: FaqItem[];
}

export default function FaqAccordion({ categories }: { categories: FaqCategory[] }) {
  const [openId, setOpenId] = useState<string | null>(categories[0]?.items[0]?.id ?? null);

  const toggle = (id: string) => {
    setOpenId((prev) => (prev === id ? null : id));
  };

  return (
    <div className="space-y-9">
      {categories.map((category) => (
        <section key={category.title} className="space-y-3.5">
          <div className="space-y-1">
            <h2 className="font-display font-semibold text-lg sm:text-xl text-[var(--text-primary)] tracking-tight">
              {category.title}
            </h2>
            <p className="text-xs sm:text-sm text-[var(--text-muted)]">
              {category.description}
            </p>
          </div>

          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] overflow-hidden divide-y divide-[var(--border-subtle)]">
            {category.items.map((item) => {
              const isOpen = openId === item.id;
              const panelId = `faq-panel-${item.id}`;
              const buttonId = `faq-button-${item.id}`;

              return (
                <div
                  key={item.id}
                  className={`transition-colors ${
                    isOpen ? "bg-[var(--bg-surface)]/55" : "hover:bg-[var(--bg-surface)]/30"
                  }`}
                >
                  <button
                    id={buttonId}
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggle(item.id)}
                    className="w-full px-5 sm:px-6 py-4 sm:py-4.5 flex items-center justify-between gap-4 text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                  >
                    <span className="font-medium text-sm sm:text-[15px] text-[var(--text-primary)] leading-snug">
                      {item.question}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`shrink-0 w-7 h-7 rounded-full border flex items-center justify-center transition-all duration-200 ${
                        isOpen
                          ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] rotate-180"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)]/60 text-[var(--text-muted)]"
                      }`}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="w-3.5 h-3.5"
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </span>
                  </button>

                  {isOpen && (
                    <div
                      id={panelId}
                      role="region"
                      aria-labelledby={buttonId}
                      className="px-5 sm:px-6 pb-5 pt-0.5 text-sm text-[var(--text-secondary)] leading-relaxed max-w-3xl"
                    >
                      {item.answer}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
