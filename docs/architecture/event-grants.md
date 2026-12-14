# Event Grants retirement

The portal removed grant applications from event cards and the external-event
editor. It also removed the Event Grants page, API, and permission from Admin
Access. Event registration links and interest tracking continue to work.

Apply `supabase/retire_event_grants.sql` once the Yearbook scope is installed.
The migration disables direct portal access and deletes all submitted grant
applications. It removes the grants scope from the active permission functions
while preserving newer scopes such as Recruiting and existing permission history.
New databases can skip the historical `supabase/event_grants.sql` migration.
