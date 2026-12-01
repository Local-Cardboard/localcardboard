# Run PostgreSQL with PostGIS on the app server

The pilot runs catalogue imports while players search for nearby stock. PostgreSQL handles concurrent writers and PostGIS answers distance queries. Hosting both on the app server keeps a managed database out of the pilot budget.
