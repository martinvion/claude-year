-- The counters behind /claude-year/stats: one row per UTC day and per kind.
--   run  = the command was launched      new = first launch on that computer (a guess made by the command)
--   card = a share link was made
-- Apply with: wrangler d1 execute claude-year-stats --remote --file schema.sql
CREATE TABLE IF NOT EXISTS counts (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, kind));
