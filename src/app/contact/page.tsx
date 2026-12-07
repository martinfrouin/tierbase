import type { Metadata } from "next";
import Link from "next/link";
import ContactForm from "@/components/ContactForm";

export const metadata: Metadata = {
  title: "Feedback & contact",
  description: "Share what you loved, suggest an idea or a missing title, or report something wrong.",
};

export default function ContactPage() {
  return (
    <article className="legal">
      <h1>Feedback &amp; contact</h1>
      <p className="muted">
        Found something you loved through TierBase, have an idea, or spotted something wrong? Every message is read.
        Your email is only used to answer you (see <Link href="/privacy">privacy</Link>).
      </p>
      <ContactForm />
    </article>
  );
}
