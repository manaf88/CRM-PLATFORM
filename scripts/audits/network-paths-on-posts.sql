-- BE-NP-3 · Read-only audit: Windows drive / UNC network paths stored as
-- links on post attachments (the only client-facing attachment parent).
--
-- READ ONLY: one transaction, read-only mode, SELECTs only; nothing is
-- changed or deleted. Output names companies, posts and attachment ids and
-- counts — never the paths themselves. Keep the result private.
--
-- Run:  psql "$DATABASE_URL" -f scripts/audits/network-paths-on-posts.sql

BEGIN TRANSACTION READ ONLY;

-- 1. Totals
SELECT count(*)                           AS network_path_links_on_posts,
       count(DISTINCT ea.entity_id)       AS posts_affected,
       count(DISTINCT ea.company_id)      AS clients_affected
FROM entity_attachments ea
WHERE ea.entity_type = 'POST'
  AND ea.kind = 'LINK'
  AND (ea.url ~ '^\s*[A-Za-z]:(\\|/)' OR ea.url ~ '^\s*\\\\');

-- 2. Per client and post status (client-visible statuses are the exposure)
SELECT c.name                             AS client,
       c.status::text                     AS client_status,
       p.status::text                     AS post_status,
       count(*)                           AS links
FROM entity_attachments ea
JOIN posts p     ON p.id = ea.entity_id
JOIN companies c ON c.id = ea.company_id
WHERE ea.entity_type = 'POST'
  AND ea.kind = 'LINK'
  AND (ea.url ~ '^\s*[A-Za-z]:(\\|/)' OR ea.url ~ '^\s*\\\\')
GROUP BY c.name, c.status, p.status
ORDER BY c.name, p.status;

-- 3. The records, for follow-up by staff (ids only, no paths)
SELECT ea.id                              AS attachment_id,
       ea.company_id,
       ea.entity_id                       AS post_id,
       p.status::text                     AS post_status,
       ea.created_at
FROM entity_attachments ea
JOIN posts p ON p.id = ea.entity_id
WHERE ea.entity_type = 'POST'
  AND ea.kind = 'LINK'
  AND (ea.url ~ '^\s*[A-Za-z]:(\\|/)' OR ea.url ~ '^\s*\\\\')
ORDER BY ea.created_at;

ROLLBACK;
