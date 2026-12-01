# Coordinate Moxfield requests across restarts

All players share Moxfield’s one-call-per-second allowance, and a pause must survive a deploy. PostgreSQL stores the shared reservation and pause, while a monotonic clock spaces calls within each process. This works across overlapping processes without requiring a second service or holding a database connection throughout a network request.
