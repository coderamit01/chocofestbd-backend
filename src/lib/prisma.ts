import "dotenv/config";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "../generated/prisma/client";

const CONNECTION_LIMIT = 10;

const url = new URL(`${process.env.DATABASE_URL}`);

const adapter = new PrismaMariaDb({
  host: url.hostname,
  port: Number(url.port) || 3306,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.slice(1)),
  connectionLimit: CONNECTION_LIMIT,
  initSql: ["SET time_zone = '+00:00'", "SET sql_mode = 'STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'"],
});

const prisma = new PrismaClient({ adapter, transactionOptions: { isolationLevel: "ReadCommitted" } });

export { prisma };
