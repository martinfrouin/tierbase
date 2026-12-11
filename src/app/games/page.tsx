import type { Metadata } from "next";
import HomeView, { type HomeParams } from "@/views/HomeView";

export const metadata: Metadata = { alternates: { canonical: "/games" } };

export default function GamesHome({ searchParams }: { searchParams: Promise<HomeParams> }) {
  return <HomeView universe="games" searchParams={searchParams} />;
}
