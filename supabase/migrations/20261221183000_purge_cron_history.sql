-- pg_cron logs every run to cron.job_run_details and never clears it. At one tick every 5 s
-- that is ~17,000 rows (~11 MB) a day, which filled the free plan's 500 MB in under two months.
-- Keep one day of history. Scheduling by name replaces the job if it already exists.

select cron.schedule(
  'purge-cron-history',
  '15 3 * * *',
  $$delete from cron.job_run_details where start_time < now() - interval '1 day'$$
);
