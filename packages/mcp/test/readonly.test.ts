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
    // Read differently by different databases, but harmless in all of them.
    "SELECT data #> '{a}' FROM t",
    "SELECT ARRAY['a', 'b'];",
    "SELECT name FROM t WHERE name LIKE '%\\_x'",
    'SELECT 1 --note',
    'SELECT * FROM t WHERE id = $1 AND x = $2',
    'SELECT [first name] FROM [order details]; SELECT 2',
    "SELECT 'it''s'; SELECT 2",
    'SELECT 1 -- windows line\r\n; SELECT 2',
    'PRAGMA user_version',
    'PRAGMA main.table_info(customers)',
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
    'PRAGMA user_version(5)',
    'PRAGMA main.journal_mode(WAL)',
    'PRAGMA wal_checkpoint',
    'SELECT 1 SHUTDOWN',
  ])('rejects %s', (sql) => {
    expect(isReadOnlySql(sql)).toBe(false);
  });

  // Each hides a statement from one way of reading quotes and comments that some database runs.
  it.each([
    ['# is an operator in PostgreSQL', 'SELECT 1 # 1; DELETE FROM t'],
    ['a backslash is an ordinary character in PostgreSQL strings', "SELECT '\\'; DELETE FROM t; --'"],
    ['a backslash is an ordinary character in quoted names', 'SELECT 1 AS "\\"; DELETE FROM t; --"'],
    ['[ is an array in PostgreSQL', "SELECT ARRAY[']']; DELETE FROM t; --'"],
    ['comments nest in PostgreSQL', "SELECT 1 /* /* */ ' */; DELETE FROM t; --'"],
    ['PostgreSQL dollar tags can have digits', "SELECT $a1$ ' $a1$; DELETE FROM t; --'"],
    ['PostgreSQL dollar tags can be long', `SELECT $${'a'.repeat(300)}$ ' $${'a'.repeat(300)}$; DELETE FROM t; --'`],
    ['SQL Server escapes ] as ]]', "SELECT 1 AS [a]]'b]; DELETE FROM t; --'"],
    ['PostgreSQL names can hold dollar signs', 'SELECT 1 AS a$$; DELETE FROM t; SELECT 1 AS b$$'],
    ['a carriage return ends a comment in PostgreSQL', 'SELECT 1 -- x\r; DELETE FROM t'],
    ['MySQL runs /*! comments', 'SELECT 1 /*!; DELETE FROM t */'],
    ['MariaDB runs /*M! comments', 'SELECT 1 /*M!100100 ; SHOW x */'],
    ['MySQL needs a space after --', 'SELECT 1--1; DELETE FROM t'],
    ['Oracle has q quotes', "SELECT q'[']' FROM dual; DELETE FROM t; --'"],
    ['a hidden statement need not have a known write keyword', 'SELECT 1 # 1; REASSIGN OWNED BY a TO b'],
    ['an unclosed string', "SELECT 1 '; DELETE FROM t"],
  ])('rejects hidden statements: %s', (_why, sql) => {
    expect(isReadOnlySql(sql)).toBe(false);
  });

  it('is quick on long input', () => {
    const start = Date.now();
    isReadOnlySql('SELECT ' + '$'.repeat(100_000));
    isReadOnlySql('SELECT 1' + ' '.repeat(100_000) + 'x');
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe('stripSql', () => {
  it('removes strings, quoted identifiers and comments', () => {
    expect(stripSql("a 'b;c' \"d\" `e` [f] -- g\nh /* i */ j")).not.toMatch(/[bcdefgi]/);
  });
});
