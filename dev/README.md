# Local test database

PostgreSQL 17 with sample "shop" data (5 customers, 5 products, 200 orders, their order items and a `customer_revenue` view), used by the end-to-end tests, which run queries and the schema tools through SQLTools and its PostgreSQL driver. The extension itself doesn't depend on any database or driver; PostgreSQL is just a light one to test with.

```bash
npm run db:up                                   # start it and wait until it's ready
DB_TESTS=1 npm run test:extension               # run the extension tests, including the database ones
npm run db:down                                 # stop (data is kept; add -v to the compose command to wipe it)
```

| Server | Endpoint | Database | User | Password |
|---|---|---|---|---|
| PostgreSQL | 127.0.0.1:55432 | shop | dev | dev |

These credentials are for local testing only.
