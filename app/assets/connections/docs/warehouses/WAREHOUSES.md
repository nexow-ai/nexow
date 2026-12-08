# Databricks and Amazon Redshift (read-only SQL, the user's own credentials)

Both are **database venues**. Query them with
`ctx.data.query({ sql, provider, database?, limit? })`, which returns
`{ columns, rows, rowCount }` like Snowflake or Postgres. `history()` /
`subscribe()` throw.

**Read-only.** Nexow's server accepts one statement starting with `SELECT`,
`WITH`, `SHOW`, `DESCRIBE` or `EXPLAIN`, and refuses it if a write keyword
(`INSERT`, `UPDATE`, `DELETE`, `MERGE`, `CREATE`, `DROP`, `ALTER`,
`TRUNCATE`, `GRANT`, `REVOKE`, `COPY`, `INTO`, `OVERWRITE`…) appears anywhere,
even inside a string. Still connect a user or role that can only read.

Rows are capped at 50,000 (`limit` lowers it). The query runs upstream while
the adapter polls for about 25 s. A warehouse that is still starting may need
a second try.

## Databricks (`provider: 'databricks'`)

Connection:
- **Workspace URL**: `https://dbc-….cloud.databricks.com`,
  `https://adb-….azuredatabricks.net` or `https://….gcp.databricks.com`.
  Other hosts are refused.
- **Access token**: a personal access token, or a service principal's token.
- **SQL warehouse ID**: SQL Warehouses → the warehouse → Connection details.
- **Default catalog / schema**: optional.

Queries use the SQL Statement Execution API. `database` may be
`'catalog.schema'` or just a schema name.
Numbers and booleans come back typed; dates and timestamps come back as
strings.

| Read | Call |
| --- | --- |
| Query | `ctx.data.query({ provider: 'databricks', sql: 'SELECT * FROM main.sales.orders LIMIT 100' })` |
| Catalogs | `venueGet({ provider: 'databricks', path: '/api/2.1/unity-catalog/catalogs' })` |
| Schemas | `path: '/api/2.1/unity-catalog/schemas', params: { catalog_name }` |
| Tables | `path: '/api/2.1/unity-catalog/tables', params: { catalog_name, schema_name }` |
| Warehouses | `path: '/api/2.0/sql/warehouses'` |

## Amazon Redshift (`provider: 'redshift'`)

Queries go through the **Redshift Data API**. No network access to the cluster
is needed. Nexow's server signs each request (AWS SigV4).

Connection:
- **AWS region**.
- **IAM access key pair** of a user whose policy allows only
  `redshift-data:ExecuteStatement`, `DescribeStatement`,
  `GetStatementResult`, `ListStatements`, `ListDatabases`, `ListSchemas`,
  `ListTables` and `DescribeTable`, plus one of:
  - `redshift-serverless:GetCredentials` for Serverless;
  - `redshift:GetClusterCredentials` for a cluster with a database user;
  - `secretsmanager:GetSecretValue` for a secret.
- **Database**.
- **Target**: a **Serverless workgroup**, or a **cluster identifier** with a
  database user or a Secrets Manager ARN.

Give that database user `SELECT` grants only.

| Read | Call |
| --- | --- |
| Query | `ctx.data.query({ provider: 'redshift', sql: 'SELECT trade_date, pnl FROM marts.daily_pnl ORDER BY 1 DESC LIMIT 30' })` |
| Schemas | `venueGet({ provider: 'redshift', path: '/ListSchemas', params: { body: JSON.stringify({ Database: 'dev', WorkgroupName: 'default-workgroup' }) } })` |
| Tables | `path: '/ListTables'`, body `{ Database, WorkgroupName or ClusterIdentifier, SchemaPattern: 'public' }` |
| Columns | `path: '/DescribeTable'`, body `{ Database, …, Schema, Table }` |

`NUMERIC`/`DECIMAL` arrive as strings to keep precision; the adapter turns them
into numbers. Batch execution and cancelling are not available.
