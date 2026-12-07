"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const KEY = "feedback-banner-dismissed";

// Runs before paint so a dismissed banner never flashes
export const feedbackBannerScript = `try{if(localStorage.getItem("${KEY}"))document.documentElement.classList.add("feedback-dismissed")}catch{}`;

export function FeedbackBannerContent() {
  const dismiss = () => {
    localStorage.setItem(KEY, "1");
    document.documentElement.classList.add("feedback-dismissed");
  };
  return (
    <div className="feedback-banner">
      <Link href="/contact">
        💬 TierBase is new. Love it, hate it, missing something? <strong>Tell me →</strong>
      </Link>
      <button type="button" onClick={dismiss} aria-label="Dismiss">
        ✕
      </button>
    </div>
  );
}

export default function FeedbackBanner() {
  return usePathname() === "/contact" ? null : <FeedbackBannerContent />;
}
