# Setting up the OctopusRx Daily Pharmacy News Agent

This gives you a bot that runs once a day, pulls fresh pharmacy/drug-safety news,
summarizes it with Claude, and saves it to Supabase — which your blog page then displays.

## 1. Create the Supabase table

1. Open your Supabase project → **SQL Editor** → **New query**.
2. Paste in the contents of `supabase-schema.sql` and click **Run**.
3. Go to **Table Editor** and confirm you now see a `pharmacy_news_posts` table (empty for now).

## 2. Get your Supabase keys

Go to **Project Settings → API**. You need two different keys for two different jobs:

- **`anon` / `public` key** — safe to put in your website's HTML. It can only *read* posts.
- **`service_role` key** — powerful, can write/insert. **Never put this in the website.** It only goes in GitHub Actions secrets (step 4), which are private.

## 3. Add this repo to GitHub

1. Create a new GitHub repo (or add this folder to an existing one), e.g. `octopusrx-news-agent`.
2. Push the `pharmacy-news-agent/` folder (including the hidden `.github/workflows/` folder) to it.

## 4. Add your secrets to GitHub

In your repo: **Settings → Secrets and variables → Actions → New repository secret**. Add three:

| Secret name | Value |
|---|---|
| `ANTHROPIC_API_KEY` | Your Anthropic API key (from console.anthropic.com) |
| `SUPABASE_URL` | Your Supabase project URL, e.g. `https://abcxyz.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | The service_role key from step 2 |

## 5. Test it manually

1. In your repo, go to the **Actions** tab.
2. Click **Daily Pharmacy News Agent** in the sidebar.
3. Click **Run workflow** (this is the `workflow_dispatch` trigger — lets you test without waiting for the cron).
4. Watch the log. You should see it fetch feeds, summarize, and insert rows.
5. Check your Supabase **Table Editor** — you should see new rows in `pharmacy_news_posts`.

If it fails, the most common causes are a typo'd secret name or an invalid Anthropic API key — the log will tell you which step failed.

## 6. Wire up the blog page

1. Open `pharmacy-news.html`.
2. Near the bottom, fill in:
   ```js
   const SUPABASE_URL = "https://YOUR-PROJECT-REF.supabase.co";
   const SUPABASE_ANON_KEY = "YOUR_PUBLIC_ANON_KEY";
   ```
   Use the **anon** key here, never the service_role key.
3. Drag-and-drop this file into Netlify like your other tools (or add it into your existing site's file structure as `/pharmacy-news.html` or similar), then link to it from your nav/footer.

## 7. Let it run

The workflow is scheduled for `0 11 * * *` (11:00 UTC, ~6am Eastern) every day. Change the cron line in
`.github/workflows/daily-pharmacy-news.yml` if you want a different time — GitHub's cron always uses UTC.

## Notes & things you might want to tweak later

- **Attribution**: Drugs.com requires the text "Drugs.com Headline News" to appear when using their feed content — this is already included in the page footer and per-post source badges. Keep it there.
- **Adding more sources**: open `fetch-and-summarize.js` and add `{ name: "...", url: "..." }` entries to the `FEEDS` array. Any standard RSS feed works.
- **Cost**: each daily run is one Claude API call batching all new stories together — this should cost a few cents a day at most, well within reasonable use.
- **If a feed goes down**: the script is written to skip a broken feed and keep going rather than fail the whole run.
- **Duplicate protection**: posts are deduplicated by source URL (a unique constraint on `source_url`), so re-running the workflow manually won't create doubles.
