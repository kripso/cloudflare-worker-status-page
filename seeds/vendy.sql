-- Services monitored by the Vendy deployment (status.vendysmarket.com).
-- The shared migrations seed the health.kripso-world.com service; replace it with Vendy's.
-- Apply after migrations: npx wrangler d1 execute DB --env vendy --remote --file seeds/vendy.sql
DELETE FROM changelog WHERE service_id IN (SELECT id FROM services WHERE url <> 'https://vendysmarket.com/api/health');
DELETE FROM services WHERE url <> 'https://vendysmarket.com/api/health';
INSERT OR IGNORE INTO services (name, url) VALUES ('Vendy', 'https://vendysmarket.com/api/health');
