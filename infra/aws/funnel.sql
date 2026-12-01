-- What people did on Animates, per day for the last 30 days: the steps after signing in.
-- The browser side (visits, where they came from, sign-in page views) is in CloudWatch RUM.
-- Read-only. Run it against production with the read access in the admin secret, for example:
--   psql "$DATABASE_URL" -f infra/aws/funnel.sql
WITH days AS (
  SELECT generate_series(current_date - 29, current_date, interval '1 day')::date AS day
),
new_accounts AS (
  SELECT created_at::date AS day, count(*) AS n FROM app.app_user GROUP BY 1
),
new_worlds AS (
  SELECT created_at::date AS day, count(*) AS n FROM app.environment GROUP BY 1
),
new_devices AS (
  SELECT created_at::date AS day, count(*) AS n FROM app.installed_device GROUP BY 1
),
new_mates AS (
  SELECT created_at::date AS day, count(*) AS n FROM app.mate GROUP BY 1
),
member_lines AS (
  SELECT created_at::date AS day, count(*) AS n, count(DISTINCT sender_user_id) AS people
  FROM app.channel_message WHERE sender_kind = 'member' GROUP BY 1
),
new_episodes AS (
  SELECT created_at::date AS day, count(*) AS n FROM app.episode GROUP BY 1
)
SELECT d.day,
       coalesce(a.n, 0) AS accounts,
       coalesce(w.n, 0) AS worlds,
       coalesce(v.n, 0) AS devices,
       coalesce(m.n, 0) AS mates,
       coalesce(l.n, 0) AS channel_lines,
       coalesce(l.people, 0) AS people_talking,
       coalesce(e.n, 0) AS episodes
FROM days d
LEFT JOIN new_accounts a USING (day)
LEFT JOIN new_worlds w USING (day)
LEFT JOIN new_devices v USING (day)
LEFT JOIN new_mates m USING (day)
LEFT JOIN member_lines l USING (day)
LEFT JOIN new_episodes e USING (day)
ORDER BY d.day DESC;
