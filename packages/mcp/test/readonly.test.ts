import { describe, expect, it } from 'vitest';
import { isReadOnlySql, stripSql } from '../src/index';

describe('isReadOnlySql', () => {
  it.each([
    'SELECT * FROM customers',
    'select id from orders where status = \'paid\'; select 1',
    'WITH t AS (SELECT 1 AS x) SELECT x FROM t',
    'EXPLAIN SELECT * FROM orders',
    'SHOW TABLES',
    'DESCRIBE customers',
    'PRAGMA table_info(customers)',
    "SELECT 'drop table x; delete' AS s",
    'SELECT "update" FROM t -- insert into x',
    'SELECT 1 /* ; drop table t; */',
    'SELECT $$ delete $$',
  ])('allows %s', (sql) => {
    expect(isReadOnlySql(sql)).toBe(true);
  });

  it.each([
    'INSERT INTO t VALUES (1)',
    'UPDATE t SET a = 1',
    'DELETE FROM t',
    'DROP TABLE t',
    'SELECT 1; DELETE FROM t',
    'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
    'SELECT * INTO backup FROM t',
    'SELECT * FROM t FOR UPDATE',
    'EXPLAIN ANALYZE DELETE FROM t',
    'PRAGMA journal_mode = WAL',
    'CALL do_things()',
    'SET search_path TO x',
    '',
    '-- only a comment',
  ])('rejects %s', (sql) => {
    expect(isReadOnlySql(sql)).toBe(false);
  });
});

describe('stripSql', () => {
  it('removes strings, quoted identifiers and comments', () => {
    expect(stripSql("a 'b;c' \"d\" `e` [f] -- g\nh /* i */ j")).not.toMatch(/[bcdefgi]/);
  });
});
