-- Reports staff build themselves (Analytics > Reports > Your reports, lib/reportBuilder.ts).
-- The definition holds only names from a fixed list and the values to filter by: no buyer data, and never SQL.
-- Adds only. Without a saved report nothing changes.
CREATE TABLE custom_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  -- JSON, as core/reportSpec.ts reads it.
  spec TEXT NOT NULL,
  -- Sent to the owner accounts: '' (never), 'weekly' or 'monthly'. Which ones went out is in report_sends.
  email TEXT NOT NULL DEFAULT '' CHECK (email IN ('', 'weekly', 'monthly')),
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
