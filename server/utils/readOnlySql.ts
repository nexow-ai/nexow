// Read-only SQL guard for the warehouses reached through the services proxy
// (Databricks SQL, Redshift Data API). The leading-keyword + single-statement
// check is the Snowflake proxy's; on top of it a write keyword ANYWHERE in the
// text is refused, because these dialects let a read leader carry a write:
// `WITH x AS (...) INSERT INTO …` (Spark SQL, Redshift), `SELECT … INTO new_table`
// (Redshift creates a table), `EXPLAIN ANALYZE DELETE …`. It fails closed: the
// word in a string literal or comment is refused too, rather than parsed around.
// The connector docs also tell users to connect a principal that can only read.

import { isReadOnlySnowflakeSql } from './snowflake'

// Statements that only exist as a LEADER (SET, USE, VACUUM, COMMENT ON, …) are
// already refused by the leader check; these are the ones that can ride behind
// a read leader, so they are refused anywhere.
const WRITE_WORDS = /\b(insert|update|delete|merge|upsert|drop|create|alter|truncate|grant|revoke|copy|into|overwrite)\b/i

export const READ_ONLY_SQL_HINT = 'Only single read-only queries are allowed (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN)'

/** Null when `sql` is a single read-only statement, else the reason. */
export function readOnlySqlRefusal(sql: unknown): string | null {
  if (typeof sql !== 'string' || !sql.trim()) return 'A SQL query is required'
  if (sql.length > 20_000) return 'The SQL query is too long'
  if (!isReadOnlySnowflakeSql(sql)) return READ_ONLY_SQL_HINT
  const word = sql.match(WRITE_WORDS)?.[1]
  if (word) return `${READ_ONLY_SQL_HINT}; '${word.toUpperCase()}' is not allowed`
  return null
}
