/**
 * OctopusRx Pharmacy News Agent
 * -------------------------------
 * 1. Pulls the latest items from a handful of pharmacy/drug-safety RSS feeds.
 * 2. Filters out anything we've already posted (by source URL) and anything
 *    older than LOOKBACK_HOURS.
 * 3. Sends the new items to Claude in one batch and asks for short,
 *    blog-style summaries in strict JSON.
 * 4. Inserts the results into the `pharmacy_news_posts` table in Supabase.
 *
 * Required environment variables (set as GitHub Actions secrets):
 *   ANTHROPIC_API_KEY
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY   (service role, NOT the anon key -- keep this secret)
 */

const Parser = require("rss-parser");
const { createClient } = require("@supabase/supabase-js");

const LOOKBACK_HOURS = 30; // a little over 24h so a daily cron never leaves gaps
const MAX_ITEMS_PER_FEED = 6;
const CLAUDE_MODEL = "claude-sonnet-5";

// Feeds confirmed live as of this writing. Add/remove freely -- each item
// just needs { name, url }. "name" is what gets displayed as the source badge.
const FEEDS = [
  { name: "Drugs.com Headline News", url: "https://www.drugs.com/feeds/medical_news.xml" },
  { name: "Drugs.com Headline News", url: "https://www.drugs.com/feeds/headline_news.xml" },
  { name: "FDA MedWatch (via Drugs.com)", url: "https://www.drugs.com/feeds/fda_alerts.xml" },
  { name: "New Drug Approvals (via Drugs.com)", url: "https://www.drugs.com/feeds/new_drug_approvals.xml" },
];

function requireEnv(name) {
  const val = process.env[name];
  if (!val) {
    console.error(`Missing required environment variable: ${name}`);
    process.exit(1);
  }
  return val;
}

async function fetchAllFeedItems() {
  const parser = new Parser();
  const cutoff = Date.now() - LOOKBACK_HOURS * 60 * 60 * 1000;
  const items = [];

  for (const feed of FEEDS) {
    try {
      const parsed = await parser.parseURL(feed.url);
      const recent = (parsed.items || [])
        .filter((item) => {
          const pub = item.isoDate ? new Date(item.isoDate).getTime() : Date.now();
          return pub >= cutoff;
        })
        .slice(0, MAX_ITEMS_PER_FEED);

      for (const item of recent) {
        items.push({
          title: (item.title || "").trim(),
          link: (item.link || "").trim(),
          contentSnippet: (item.contentSnippet || item.content || "").trim().slice(0, 1200),
          isoDate: item.isoDate || null,
          sourceName: feed.name,
        });
      }
    } catch (err) {
      console.error(`Failed to fetch/parse feed ${feed.url}:`, err.message);
      // Keep going -- one broken feed shouldn't kill the whole run
    }
  }

  return items;
}

async function filterAlreadyPosted(supabase, items) {
  if (items.length === 0) return items;

  const urls = items.map((i) => i.link).filter(Boolean);
  const { data, error } = await supabase
    .from("pharmacy_news_posts")
    .select("source_url")
    .in("source_url", urls);

  if (error) {
    console.error("Error checking existing posts, proceeding without dedupe filter:", error.message);
    return items;
  }

  const existing = new Set((data || []).map((r) => r.source_url));
  return items.filter((i) => !existing.has(i.link));
}

async function summarizeWithClaude(items) {
  if (items.length === 0) return [];

  const apiKey = requireEnv("ANTHROPIC_API_KEY");

  const numbered = items
    .map(
      (item, idx) =>
        `${idx + 1}. TITLE: ${item.title}\nSNIPPET: ${item.contentSnippet || "(no snippet available)"}\nSOURCE: ${item.sourceName}`
    )
    .join("\n\n");

  const systemPrompt = `You are a clinical news editor for OctopusRx, a website for pharmacists and healthcare students.
For each numbered news item, write a short, blog-style summary (2-3 sentences, plain factual clinical tone,
no hype, no clickbait, no emoji) aimed at a pharmacist reader. Do not invent facts not present in the title/snippet.
Respond with ONLY a JSON array, no markdown fences, no preamble, in this exact shape:
[{"index": 1, "summary": "..."}, {"index": 2, "summary": "..."}]
The array must have exactly one object per numbered item, in the same order.`;

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 2000,
      system: systemPrompt,
      messages: [{ role: "user", content: numbered }],
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Claude API error ${response.status}: ${text}`);
  }

  const data = await response.json();
  const textBlock = (data.content || []).find((b) => b.type === "text");
  if (!textBlock) throw new Error("No text content returned from Claude API");

  const cleaned = textBlock.text.replace(/```json|```/g, "").trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(`Failed to parse Claude JSON response: ${err.message}\nRaw: ${cleaned}`);
  }

  return parsed;
}

async function main() {
  const supabaseUrl = requireEnv("SUPABASE_URL");
  const supabaseKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
  const supabase = createClient(supabaseUrl, supabaseKey);

  console.log("Fetching feeds...");
  const allItems = await fetchAllFeedItems();
  console.log(`Fetched ${allItems.length} recent items across ${FEEDS.length} feed entries.`);

  const newItems = await filterAlreadyPosted(supabase, allItems);
  console.log(`${newItems.length} items are new (not yet posted).`);

  if (newItems.length === 0) {
    console.log("Nothing new to post today. Exiting cleanly.");
    return;
  }

  console.log("Summarizing with Claude...");
  const summaries = await summarizeWithClaude(newItems);

  const rows = newItems.map((item, idx) => {
    const match = summaries.find((s) => s.index === idx + 1);
    return {
      title: item.title,
      summary: match ? match.summary : item.contentSnippet.slice(0, 300),
      source_name: item.sourceName,
      source_url: item.link,
      original_published_at: item.isoDate,
    };
  });

  console.log(`Inserting ${rows.length} new posts into Supabase...`);
  const { error } = await supabase.from("pharmacy_news_posts").insert(rows);

  if (error) {
    // Unique constraint violations can happen in rare race conditions -- log but don't fail the whole run
    console.error("Insert error:", error.message);
    process.exitCode = 1;
  } else {
    console.log("Done. Posted:");
    rows.forEach((r) => console.log(`  - [${r.source_name}] ${r.title}`));
  }
}

main().catch((err) => {
  console.error("Fatal error in pharmacy news agent:", err);
  process.exit(1);
});
