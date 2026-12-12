-- 015 · Saison-Kalender: Saisonwochen (Phase für alle sichtbar), Termine mit Ort, Link, Starterinnen, Symbol und Sichtbarkeit

create table if not exists public.season_weeks (
  monday  date primary key,
  kw      smallint,
  phase   text,
  hint    text,
  planned smallint[] not null default '{}'   -- Wochentage (1 = Mo … 7 = So) mit Trainingsinhalten laut Excel; Inhalte selbst bleiben geschützt
);
alter table public.season_weeks enable row level security;
drop policy if exists sw_read on public.season_weeks;
drop policy if exists sw_write on public.season_weeks;
create policy sw_read  on public.season_weeks for select to authenticated using (true);
create policy sw_write on public.season_weeks for all    to authenticated using (public.is_planer()) with check (public.is_planer());

alter table public.calendar_entries drop constraint if exists calendar_entries_kind_check;   -- Arten frei erweiterbar (Blatt „Terminarten“)
alter table public.calendar_entries add column if not exists place    text;
alter table public.calendar_entries add column if not exists url      text;
alter table public.calendar_entries add column if not exists starters text[];
alter table public.calendar_entries add column if not exists icon     text;
alter table public.calendar_entries add column if not exists level    text;
alter table public.calendar_entries add column if not exists visible  boolean not null default true;

-- Merker (z. B. KJOM) sehen nur Trainer
drop policy if exists cal_read on public.calendar_entries;
create policy cal_read on public.calendar_entries for select to authenticated using (visible or public.is_trainer());
