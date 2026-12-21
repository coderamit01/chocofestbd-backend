import "dotenv/config";
import { Pool, neonConfig, types } from "@neondatabase/serverless";
import mariadb from "mariadb";
import ws from "ws";

const ORDER_COUNTER = "order_number";
const TABLE_NAMES = { _ProductToTag: "_product_tags" };
const SKIPPED = new Set(["_prisma_migrations", "counters"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

const source = process.env.NEON_DATABASE_URL;
const target = process.env.DATABASE_URL;
if (!source?.startsWith("postgres")) throw new Error("NEON_DATABASE_URL must be the PostgreSQL address to copy from");
if (!target?.startsWith("mysql://")) throw new Error("DATABASE_URL must be the MySQL address to copy into");

const url = new URL(target);
const database = decodeURIComponent(url.pathname.slice(1));
if (!LOCAL_HOSTS.has(url.hostname) && !process.argv.includes("--allow-remote")) {
  throw new Error(`${url.hostname} is not this computer. Add --allow-remote if you really mean to replace its data`);
}

neonConfig.webSocketConstructor = ws;
for (const oid of [1082, 1114, 1184, 114, 3802, 1700]) types.setTypeParser(oid, (value) => value);

const quote = (name) => `\`${name}\``;
const toUtc = (value) => new Date(/(Z|[+-]\d\d(:?\d\d)?)$/.test(value) ? value.replace(/([+-]\d\d)$/, "$1:00") : `${value.replace(" ", "T")}Z`)
  .toISOString().replace("T", " ").replace("Z", "");

const pg = new Pool({ connectionString: source, max: 1 });
const from = await pg.connect();
const to = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port) || 3306,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database,
  bigIntAsNumber: true,
  initSql: ["SET time_zone = '+00:00'", "SET sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION'"],
});

try {
  await from.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

  const { rows: sourceColumns } = await from.query(
    "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'",
  );
  const targetColumns = await to.query(
    "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = ?", [database],
  );
  const wanted = new Map();
  for (const { t, c } of targetColumns) wanted.set(t, [...(wanted.get(t) ?? []), c]);

  const tables = [...new Set(sourceColumns.map((row) => row.table_name))].filter((name) => !SKIPPED.has(name) && wanted.has(TABLE_NAMES[name] ?? name));
  const covered = new Set(tables.map((name) => TABLE_NAMES[name] ?? name));
  const missing = [...wanted.keys()].filter((name) => !SKIPPED.has(name) && !covered.has(name));
  if (missing.length) throw new Error(`Tables missing in Neon: ${missing.join(", ")}`);

  await to.beginTransaction();
  await to.query("SET FOREIGN_KEY_CHECKS = 0");
  for (const name of tables) await to.query(`DELETE FROM ${quote(TABLE_NAMES[name] ?? name)}`);

  for (const name of tables) {
    const targetName = TABLE_NAMES[name] ?? name;
    const columns = sourceColumns.filter((row) => row.table_name === name && wanted.get(targetName).includes(row.column_name));
    const dropped = sourceColumns.filter((row) => row.table_name === name && !columns.includes(row)).map((row) => row.column_name);
    const { rows } = await from.query(`SELECT ${columns.map((c) => `"${c.column_name}"`).join(", ")} FROM "${name}"`);

    if (rows.length) {
      const values = rows.map((row) => columns.map((column) => {
        const value = row[column.column_name];
        return value !== null && column.data_type.startsWith("timestamp") ? toUtc(value) : value;
      }));
      await to.batch(
        `INSERT INTO ${quote(targetName)} (${columns.map((c) => quote(c.column_name)).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        values,
      );
    }

    const [{ total }] = await to.query(`SELECT COUNT(*) AS total FROM ${quote(targetName)}`);
    if (Number(total) !== rows.length) throw new Error(`${targetName}: expected ${rows.length} rows, found ${total}`);
    console.log(`${targetName}: ${rows.length}${dropped.length ? ` (not copied: ${dropped.join(", ")})` : ""}`);
  }

  const { rows: [sequence] } = await from.query("SELECT last_value, is_called FROM order_number_seq");
  const lastOrderNumber = Number(sequence.last_value) - (sequence.is_called ? 0 : 1);
  await to.query("INSERT INTO counters (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?", [ORDER_COUNTER, lastOrderNumber, lastOrderNumber]);

  const foreignKeys = await to.query(
    `SELECT table_name AS t, column_name AS c, referenced_table_name AS rt, referenced_column_name AS rc
     FROM information_schema.key_column_usage WHERE table_schema = ? AND referenced_table_name IS NOT NULL`, [database],
  );
  for (const { t, c, rt, rc } of foreignKeys) {
    const [{ total }] = await to.query(
      `SELECT COUNT(*) AS total FROM ${quote(t)} a LEFT JOIN ${quote(rt)} b ON a.${quote(c)} = b.${quote(rc)} WHERE a.${quote(c)} IS NOT NULL AND b.${quote(rc)} IS NULL`,
    );
    if (Number(total)) throw new Error(`${t}.${c}: ${total} rows point to a missing ${rt}`);
  }

  await to.query("SET FOREIGN_KEY_CHECKS = 1");
  await to.commit();
  console.log(`Done. ${tables.length} tables copied, ${foreignKeys.length} links checked, next order number ${lastOrderNumber + 1}`);
} catch (error) {
  await to.rollback().catch(() => {});
  throw error;
} finally {
  await from.query("ROLLBACK").catch(() => {});
  from.release();
  await Promise.all([pg.end(), to.end()]);
}
