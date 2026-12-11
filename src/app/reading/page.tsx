import type { Metadata } from "next";
import HomeView, { type HomeParams } from "@/views/HomeView";

export const metadata: Metadata = { alternates: { canonical: "/reading" } };

export default function Home({ searchParams }: { searchParams: Promise<HomeParams> }) {
  return <HomeView universe="reading" searchParams={searchParams} />;
}
