-- Moments the viewer switched off in the lights guide (Setup → What the lights do).
-- Event types as the feed names them, plus "nerves". The runner skips these.

alter table public.preferences
  add column muted_effects text[] not null default '{}';
