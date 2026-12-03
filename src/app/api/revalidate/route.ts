import { timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { RATINGS_TAG } from "@/lib/data";

// Called by the seed on the VM once new scores are stored, so rankings don't wait hours for their cache to expire
export async function POST(request: Request) {
  const secret = process.env.REVALIDATE_SECRET;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return new Response(null, { status: 401 });
  }
  revalidateTag(RATINGS_TAG, "max");
  return new Response(null, { status: 204 });
}
