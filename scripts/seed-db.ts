import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import postgres from "postgres";
import { cleanDescription } from "./lib/description.ts";
import { deriveGenres, type IgdbTags } from "./lib/game-genres.ts";
import { TitleMatcher, normalize } from "./lib/matcher.ts";
import { universeOf, type Universe } from "./lib/subreddits.ts";
import { isRecommendationThread } from "./lib/threads.ts";

interface CatalogEntry {
  id: number;
  name: string;
  romaji: string | null;
  native?: string | null;
  description?: string | null;
  synonyms: string[];
  origin: string;
  format: string;
  status: string | null;
  genres: string[];
  popularity: number;
  url: string;
  cover: string;
  universe?: Universe;
  igdb?: IgdbTags;
  released?: number | null;
}

interface Thread {
  post: { id: string; title: string; author: string; subreddit: string; created_utc: number; permalink: string; link_flair_text: string | null };
  comments: { id: string; author: string; body: string; score: number }[];
}

const ROOT = join(import.meta.dirname, "..");
const IGNORED_AUTHORS = new Set(["AutoModerator", "[deleted]"]);
const PLOT_QUESTION =
  /what (the )?(hell |heck |tf )?happen|\bwth happen|spoil|why (does|did|is)|is it just me|still ongoing|is it (still|over|finished)|has it (started|ended)/i;
const LATIN = /^[\p{Script=Latin}\d\s\p{P}\p{S}]+$/u;

const sql = postgres(process.env.DATABASE_URL!, { onnotice: () => {} });
const CHUNK = 1000;

const readJson = <T>(path: string): T => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

// AniList lists adaptations separately (manga vs light novel vs one-shot, ONE's webcomic vs Murata's One-Punch Man).
// Readers mean one series, so entries with the same name and origin collapse into the most popular comic version.
const mergedInto = new Map<number, number>();
const readingCatalog = (() => {
  const raw = [...readJson<CatalogEntry[]>("data/cache/anilist.json"), ...readJson<CatalogEntry[]>("data/extra-titles.json")];
  const groups = new Map<string, CatalogEntry[]>();
  for (const t of raw) {
    const key = `${t.origin}:${normalize(t.name).replace(/ /g, "")}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return [...groups.values()].map((group) => {
    const [main, ...others] = group.sort(
      (a, b) => Number(a.format === "NOVEL") - Number(b.format === "NOVEL") || b.popularity - a.popularity,
    );
    for (const o of others) mergedInto.set(o.id, main.id);
    const names = others.flatMap((o) => [o.name, o.romaji, ...o.synonyms]).filter((n): n is string => !!n);
    return { ...main, universe: "reading" as const, synonyms: [...new Set([...main.synonyms, ...names])] };
  })
    // Only manhwa, manga and manhua: novels and Western comics are too rare in these threads to rank fairly
    .filter((t) => kind(t) !== null);
})();

// Missing until the first `npm run sync:games`: games are then left as they are in the database
const GAMES_CACHE = "data/cache/igdb.json";
const GAME_ID_OFFSET = 1_000_000_000;
const hasGames = existsSync(join(ROOT, GAMES_CACHE));
const genreCorrections = readJson<{ add: Record<string, string[]>; remove: Record<string, string[]> }>("data/game-genres.json");
const gamesCatalog: CatalogEntry[] = (hasGames ? readJson<CatalogEntry[]>(GAMES_CACHE) : []).map((g) => ({
  ...g,
  universe: "games",
  genres: deriveGenres(g.igdb!, { add: genreCorrections.add[g.id], remove: genreCorrections.remove[g.id] }),
}));
const catalog = [...readingCatalog, ...gamesCatalog];

const exclusions = readJson<{ comments: Record<string, string> }>("data/exclusions.json");
const wordList = (path: string) => new Set(readFileSync(join(ROOT, path), "utf8").split("\n").filter(Boolean));
const words = { common: wordList("data/common-words.txt"), dictionary: wordList("data/dictionary.txt") };
const aliases = readJson<{ add: Record<string, string[]>; block: string[] }>("data/aliases.json");
// Each matcher only knows its own titles, so "Hades" in r/roguelites never lands on a manga
function matcherFor(titles: CatalogEntry[]) {
  const ids = new Set(titles.map((t) => String(t.id)));
  const add = Object.fromEntries(Object.entries(aliases.add).filter(([id]) => ids.has(id)));
  return new TitleMatcher(titles, words, { ...aliases, add });
}
const matchers: Record<Universe, TitleMatcher> = { reading: matcherFor(readingCatalog), games: matcherFor(gamesCatalog) };

// Many manhwa and manhua have no official English title on AniList: fall back to a synonym written in plain English.
// Japanese titles keep their romaji, which is what readers use ("Jujutsu Kaisen", not "Sorcery Fight").
function isEnglish(name: string): boolean {
  if (!/^[\x20-\x7E’]+$/.test(name)) return false;
  const tokens = normalize(name).split(" ").filter(Boolean);
  return (
    tokens.length > 0 &&
    tokens.every((w) => words.dictionary.has(w) || words.common.has(w)) &&
    tokens.some((w) => w.length >= 4 && words.dictionary.has(w))
  );
}

function displayName(t: CatalogEntry): string {
  if (t.universe === "games") return t.name;
  if (t.name !== t.romaji || t.origin === "JP" || isEnglish(t.name)) return t.name;
  return (t.synonyms.find(isEnglish) ?? t.name).trim();
}

function kind(t: CatalogEntry): string | null {
  if (t.universe === "games") return "game";
  if (t.format === "NOVEL") return null;
  return { KR: "manhwa", JP: "manga", CN: "manhua", TW: "manhua" }[t.origin] ?? null;
}

function slugify(name: string): string {
  return normalize(name).replace(/ /g, "-");
}

await sql.unsafe(readFileSync(join(ROOT, "db/schema.sql"), "utf8"));

// Slugs are public URLs: keep existing ones stable across catalog refreshes
const existingSlugs = new Map((await sql`SELECT id, slug FROM titles`).map((r) => [Number(r.id), String(r.slug)]));
// Slugs are unique per universe: a game and a manga can both be "hades"
const slugKey = (t: CatalogEntry, slug: string) => `${t.universe}:${slug}`;
const usedSlugs = new Set((await sql`SELECT universe, slug FROM titles`).map((r) => `${r.universe}:${r.slug}`));
const titleRows = [...catalog]
  .sort((a, b) => b.popularity - a.popularity)
  .map((t) => {
    let slug = existingSlugs.get(t.id);
    if (!slug) {
      slug = slugify(displayName(t)) || String(t.id);
      // Games suffix with the IGDB id, not the offset one, so URLs stay short
      const shortId = t.universe === "games" ? t.id - GAME_ID_OFFSET : t.id;
      if (usedSlugs.has(slugKey(t, slug))) slug = `${slug}-${shortId}`;
      usedSlugs.add(slugKey(t, slug));
    }
    return {
      id: t.id,
      slug,
      name: displayName(t),
      romaji: t.romaji,
      native: t.native ?? null,
      description: cleanDescription(t.description),
      search: [t.name, t.romaji, ...t.synonyms].filter((n): n is string => !!n && LATIN.test(n)).map(normalize).join(" | "),
      kind: kind(t),
      origin: t.origin,
      status: t.status,
      genres: sql.json(t.genres),
      cover: t.cover,
      url: t.url,
      popularity: t.popularity,
      universe: t.universe!,
      year: t.released ?? null,
    };
  });

for (let i = 0; i < titleRows.length; i += CHUNK) {
  await sql`
    INSERT INTO titles ${sql(titleRows.slice(i, i + CHUNK))}
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, romaji = excluded.romaji, native = excluded.native,
      description = excluded.description,
      search = excluded.search, kind = excluded.kind, origin = excluded.origin, status = excluded.status,
      genres = excluded.genres, cover = excluded.cover, url = excluded.url, popularity = excluded.popularity,
      universe = excluded.universe, year = excluded.year
  `;
}

const threadRows: {
  id: string;
  subreddit: string;
  title: string;
  url: string;
  created_at: Date;
  analyzed_comments: number;
  universe: Universe;
}[] = [];
const mentionRows: { comment_id: string; title_id: number; thread_id: string; author: string; score: number; body: string }[] = [];

// Matching every comment is most of the seed's time: each thread's matches are kept until the thread file or the
// alias tables change. Every comment is matched, so filters below can change without invalidating anything.
interface MatchCache {
  version: string;
  files: Record<string, { mtimeMs: number; size: number; matches: Record<string, number[]> }>;
}
const MATCH_CACHE = join(ROOT, "data/cache/matches.json.gz");
const matchVersion = createHash("sha256")
  .update(readFileSync(join(ROOT, "scripts/lib/matcher.ts")))
  .update(matchers.reading.fingerprint())
  .update(matchers.games.fingerprint())
  .digest("hex");
const previousMatches: MatchCache = existsSync(MATCH_CACHE) ? JSON.parse(gunzipSync(readFileSync(MATCH_CACHE)).toString()) : { version: "", files: {} };
const matchCache: MatchCache = { version: matchVersion, files: {} };
let rematched = 0;

for (const file of readdirSync(join(ROOT, "data/cache/threads")).filter((f) => f.endsWith(".json.gz"))) {
  const path = join(ROOT, "data/cache/threads", file);
  const { mtimeMs, size } = statSync(path);
  const { post, comments }: Thread = JSON.parse(gunzipSync(readFileSync(path)).toString());
  const universe = universeOf(post.subreddit);

  let cached = previousMatches.version === matchVersion ? previousMatches.files[file] : undefined;
  if (cached?.mtimeMs !== mtimeMs || cached.size !== size) {
    const matches: Record<string, number[]> = {};
    for (const c of comments) {
      const ids = matchers[universe].match(c.body);
      if (ids.length) matches[c.id] = ids;
    }
    cached = { mtimeMs, size, matches };
    rematched++;
  }
  matchCache.files[file] = cached;
  if (!isRecommendationThread(post, universe)) continue;

  let analyzed = 0;
  for (const c of comments) {
    if (c.author === post.author || IGNORED_AUTHORS.has(c.author) || exclusions.comments[c.id]) continue;
    if (c.body.includes("?") && PLOT_QUESTION.test(c.body)) continue;
    analyzed++;
    for (const titleId of cached.matches[c.id] ?? []) {
      mentionRows.push({ comment_id: c.id, title_id: titleId, thread_id: post.id, author: c.author, score: c.score, body: c.body.slice(0, 600) });
    }
  }
  threadRows.push({
    id: post.id,
    subreddit: post.subreddit,
    title: post.title,
    url: `https://www.reddit.com${post.permalink}`,
    created_at: new Date(post.created_utc * 1000),
    analyzed_comments: analyzed,
    universe,
  });
}

writeFileSync(MATCH_CACHE, gzipSync(JSON.stringify(matchCache)));

// Rewriting 1M+ mentions took most of the seed: only the rows that changed are written, compared through a hash
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const mentionKey = (commentId: string, titleId: number) => `${commentId}:${titleId}`;
const mentionHash = (m: (typeof mentionRows)[number]) => md5(`${m.thread_id}|${m.author}|${m.score}|${m.body}`);
const threadHash = (t: (typeof threadRows)[number]) =>
  JSON.stringify([t.subreddit, t.title, t.url, t.created_at.getTime(), t.analyzed_comments, t.universe]);

// Single transaction so the site never sees a half-seeded Reddit dataset
const written = await sql.begin(async (tx) => {
  const storedThreads = new Map(
    (await tx`SELECT * FROM threads`).map((r) => [String(r.id), threadHash(r as unknown as (typeof threadRows)[number])]),
  );
  const changedThreads = threadRows.filter((t) => storedThreads.get(t.id) !== threadHash(t));
  const keptThreads = new Set(threadRows.map((t) => t.id));
  const goneThreads = [...storedThreads.keys()].filter((id) => !keptThreads.has(id));

  const storedMentions = new Map(
    (await tx`
      SELECT comment_id, title_id, md5(thread_id || '|' || author || '|' || score || '|' || body) AS h FROM mentions
    `).map((r) => [mentionKey(String(r.comment_id), Number(r.title_id)), String(r.h)]),
  );
  const newMentions = mentionRows.filter((m) => {
    const key = mentionKey(m.comment_id, m.title_id);
    const same = storedMentions.get(key) === mentionHash(m);
    if (same) storedMentions.delete(key);
    return !same;
  });
  // Whatever is left is stored but no longer wanted, or about to be replaced
  const staleMentions = [...storedMentions.keys()].map((k) => k.split(":"));

  await tx`
    DELETE FROM mentions m USING unnest(${staleMentions.map(([c]) => c)}::text[], ${staleMentions.map(([, t]) => Number(t))}::int[]) AS s(c, t)
    WHERE m.comment_id = s.c AND m.title_id = s.t
  `;
  if (goneThreads.length) await tx`DELETE FROM threads WHERE id IN ${tx(goneThreads)}`;
  for (let i = 0; i < changedThreads.length; i += CHUNK) {
    await tx`
      INSERT INTO threads ${tx(changedThreads.slice(i, i + CHUNK))}
      ON CONFLICT (id) DO UPDATE SET subreddit = excluded.subreddit, title = excluded.title, url = excluded.url,
        created_at = excluded.created_at, analyzed_comments = excluded.analyzed_comments, universe = excluded.universe
    `;
  }
  if (mergedInto.size) {
    const from = [...mergedInto.keys()];
    const to = [...mergedInto.values()];
    // Move votes on a merged-away entry to the kept one, unless the user already rated that one
    await tx`
      UPDATE ratings r SET title_id = m.to_id
      FROM unnest(${from}::int[], ${to}::int[]) AS m(from_id, to_id)
      WHERE r.title_id = m.from_id
        AND NOT EXISTS (SELECT 1 FROM ratings o WHERE o.user_id = r.user_id AND o.title_id = m.to_id)
    `;
    await tx`DELETE FROM ratings WHERE title_id IN ${tx(from)}`;
    await tx`DELETE FROM titles WHERE id IN ${tx(from)}`;
  }
  // Titles that left the catalog (novels, Western comics) go, unless a visitor has them in a tier list
  // Only universes whose catalog was loaded: a missing games cache must not wipe the games
  const loaded: Universe[] = hasGames ? ["reading", "games"] : ["reading"];
  await tx`
    DELETE FROM titles WHERE universe IN ${tx(loaded)} AND id <> ALL(${catalog.map((t) => t.id)}::int[])
      AND id NOT IN (SELECT title_id FROM ratings)
  `;
  for (let i = 0; i < newMentions.length; i += CHUNK) await tx`INSERT INTO mentions ${tx(newMentions.slice(i, i + CHUNK))}`;
  // Ranking scores (see db/schema.sql), a Bayesian average like IMDb's or BoardGameGeek's: every title starts with 8
  // neutral votes (B), so a handful of votes can't carry it, and Reddit mentions count as A+ (4.5) votes. A title as cited
  // as the reference, halfway (geometric mean) between the most cited title of its kind and of its universe, both floored
  // at 20 mentions, is worth 10 votes; scaling by kind keeps manhua and manga level with the far more discussed manhwa.
  await tx`
    WITH m AS (SELECT title_id, COUNT(*)::int AS n FROM mentions GROUP BY title_id),
    base AS (SELECT t.id, t.universe, t.kind, COALESCE(m.n, 0) AS n FROM titles t LEFT JOIN m ON m.title_id = t.id),
    tops AS (
      SELECT universe, kind, GREATEST(20, MAX(n)) AS kind_top, GREATEST(20, MAX(MAX(n)) OVER (PARTITION BY universe)) AS universe_top
      FROM base GROUP BY universe, kind
    ),
    reddit AS (SELECT b.id, b.n, 10 * b.n / sqrt(tops.kind_top * tops.universe_top) AS votes FROM base b JOIN tops USING (universe, kind))
    UPDATE titles t SET mention_count = r.n, prior = (8 * 3 + r.votes * 4.5) / (8 + r.votes), prior_weight = 8 + r.votes
    FROM reddit r
    WHERE t.id = r.id
  `;
  await tx`
    UPDATE titles t SET votes = COALESCE(r.votes, 0), vote_total = COALESCE(r.total, 0),
      score = (t.prior_weight * t.prior + COALESCE(r.total, 0)) / (t.prior_weight + COALESCE(r.votes, 0))
    FROM titles t2 LEFT JOIN (
      SELECT title_id, COUNT(*)::int AS votes,
        SUM(CASE tier WHEN 'S' THEN 5 WHEN 'A' THEN 4 WHEN 'B' THEN 3 WHEN 'C' THEN 2 ELSE 1 END)::int AS total
      FROM ratings WHERE tier IS NOT NULL GROUP BY title_id
    ) r ON r.title_id = t2.id
    WHERE t.id = t2.id
  `;
  // Weighted Reddit baskets for recommendations (see db/schema.sql), also only rewritten where they changed
  await tx`
    CREATE TEMP TABLE wanted_baskets ON COMMIT DROP AS
    SELECT basket, title_id, 1 / sqrt(COUNT(*) OVER (PARTITION BY basket)) AS w FROM (
      SELECT DISTINCT 'r:' || m.author || ':' || t.universe AS basket, m.title_id
      FROM mentions m JOIN titles t ON t.id = m.title_id
    ) d
  `;
  await tx`
    DELETE FROM reddit_baskets b WHERE NOT EXISTS (
      SELECT 1 FROM wanted_baskets w WHERE w.basket = b.basket AND w.title_id = b.title_id
    )
  `;
  await tx`
    INSERT INTO reddit_baskets (basket, title_id, w) SELECT basket, title_id, w FROM wanted_baskets
    ON CONFLICT (basket, title_id) DO UPDATE SET w = excluded.w WHERE reddit_baskets.w IS DISTINCT FROM excluded.w
  `;
  return { threads: changedThreads.length + goneThreads.length, mentions: newMentions.length + staleMentions.length };
});

console.log(
  `${readingCatalog.length} reading titles (${mergedInto.size} duplicates merged), ${gamesCatalog.length} games, ` +
    `${threadRows.length} threads (${rematched} matched again, ${written.threads} written), ` +
    `${mentionRows.length} mentions (${written.mentions} written)`,
);
await sql.end();

// Rankings and title pages are cached for hours: ask the site to refresh them now
if (process.env.REVALIDATE_SECRET) {
  const res = await fetch("https://tierbase.io/api/revalidate", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.REVALIDATE_SECRET}` },
  }).catch((e: Error) => e);
  console.log(res instanceof Error || !res.ok ? `Site cache not refreshed: ${res instanceof Error ? res.message : res.status}` : "Site cache refreshed");
}
