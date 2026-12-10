-- One leaderboard score can be submitted for each server-issued game run.
-- Existing scores remain valid and keep NULL in run_id.
alter table public.scores
  add column if not exists run_id uuid;

create unique index if not exists scores_run_id_unique
  on public.scores (run_id)
  where run_id is not null;
