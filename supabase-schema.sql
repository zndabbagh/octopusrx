-- Run this once in the Supabase SQL Editor (Project > SQL Editor > New Query)

create table if not exists pharmacy_news_posts (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  summary text not null,
  source_name text not null,       -- e.g. "Drugs.com Headline News"
  source_url text not null unique, -- dedupe key so we never post the same story twice
  original_published_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists pharmacy_news_posts_created_at_idx
  on pharmacy_news_posts (created_at desc);

-- Enable Row Level Security
alter table pharmacy_news_posts enable row level security;

-- Anyone (using the public anon key) can READ posts -- this is what your blog page uses
create policy "Public can read posts"
  on pharmacy_news_posts
  for select
  using (true);

-- Only the service role (used by the GitHub Action, never exposed to the browser)
-- can INSERT. No public insert/update/delete policy is created on purpose.
