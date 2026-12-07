"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function FeedbackBannerContent() {
  return (
    <div className="feedback-banner">
      <Link href="/contact">
        💬 TierBase is new. Love it, hate it, missing something? <strong>Tell me</strong>
      </Link>
    </div>
  );
}

export default function FeedbackBanner() {
  return usePathname() === "/contact" ? null : <FeedbackBannerContent />;
}
