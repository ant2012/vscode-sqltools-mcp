# Local test database

A MySQL 8.4 server with sample "shop" data (5 customers, 5 products, 200 orders, their order items and a `customer_revenue` view), used by the end-to-end tests, which run queries through SQLTools and its MySQL driver.

```bash
npm run db:up                                   # start and wait until it's ready
DB_TESTS=1 npm run test:extension               # run the extension tests, including the MySQL ones
npm run db:down                                 # stop (data is kept; add -v to the compose command to wipe it)
```

| Endpoint | Database | User | Password |
|---|---|---|---|
| 127.0.0.1:53306 | shop | dev | dev |

These credentials are for local testing only. The port matches the MySQL in `vscode-datasources/dev`, which holds the same data, so either one works; only one can run at a time.
