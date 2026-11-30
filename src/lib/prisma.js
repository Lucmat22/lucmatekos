let client;

function createClient() {
  const { PrismaClient } = require("@prisma/client");
  return new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"]
  });
}

function getPrisma() {
  if (process.env.NODE_ENV !== "production" && global.__prisma) {
    return global.__prisma;
  }

  if (!client) {
    client = createClient();
    if (process.env.NODE_ENV !== "production") {
      global.__prisma = client;
    }
  }

  return client;
}

const prisma = new Proxy({}, {
  get(_target, prop) {
    const value = getPrisma()[prop];
    return typeof value === "function" ? value.bind(getPrisma()) : value;
  }
});

module.exports = { prisma, getPrisma };
