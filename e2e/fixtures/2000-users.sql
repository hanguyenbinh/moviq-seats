-- 2,000 active users for the admin timing spec (SC-006). Test data only: e2e/tests/admin-timing.spec.ts loads it after a reset.
-- Same bcrypt hash as the seeded demo users, so these users could log in with the demo password. Safe to load twice.
delete from app_user where email like '%@bulk.test';

insert into app_user (id, name, email, password_hash, role, status, created_at, updated_at)
select gen_random_uuid(),
       'Bulk User ' || lpad(i::text, 4, '0'),
       'bulk' || lpad(i::text, 4, '0') || '@bulk.test',
       (select password_hash from app_user where email = 'alice@seats.test'),
       'USER',
       'ACTIVE',
       now() - (i * interval '1 second'),
       now()
from generate_series(1, 2000) as i;
