// Copyright 2026 ItsWempo
//
// This file is part of Wempo's Forum.
//
// Wempo's Forum is free software: you can redistribute it and/or modify it
// under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful, but
// WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the
// GNU Affero General Public License along with this program.  If not,
// see <https://www.gnu.org/licenses/>.
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 ItsWempo

// A whole forum in memory for tests: the real Worker and the real migrations on
// node:sqlite, with stand-ins for the limiters and for Turnstile. A test's
// Turnstile token is simply the action name.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../worker.mjs";

export const ORIGIN = "https://forum.test";
export const PASSWORD = "a-long-test-password";
const SETUP_CODE = "s".repeat(40);
const migrations = new URL("../migrations/", import.meta.url);

// The part of D1 the forum uses. Like D1, `changes` counts cascades too.
function d1(sqlite) {
  const totalChanges = () => Number(sqlite.prepare("SELECT total_changes() AS n").get().n);
  const run = (sql, binds) => {
    const before = totalChanges();
    const statement = sqlite.prepare(sql);
    const results = statement.columns().length ? statement.all(...binds) : [];
    const written = statement.columns().length ? null : statement.run(...binds);
    return { results, success: true, meta: { changes: totalChanges() - before, last_row_id: Number(written?.lastInsertRowid ?? 0) } };
  };
  const prepare = (sql, binds = []) => ({
    sql, binds,
    bind: (...values) => prepare(sql, values.map((value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value))),
    all: async () => run(sql, binds),
    run: async () => run(sql, binds),
    first: async () => run(sql, binds).results[0] ?? null,
  });
  return {
    prepare: (sql) => prepare(sql),
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => run(statement.sql, statement.binds));
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

// Counts for real, but only for the limits a test asks about.
function limiter(limit = Infinity) {
  const counts = new Map();
  return {
    async limit({ key }) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key) <= limit };
    },
  };
}

export function startForum({ limits = {} } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  const names = ["READ", "WRITE", "GUEST_SESSION", "REGISTER", "LOGIN", "SETUP", "POST_WRITE", "PASSWORD_CHANGE",
    "REPORT", "AVATAR_UPLOAD", "REACTION", "IMAGE_UPLOAD"];
  const env = {
    FORUM_DB: d1(sqlite), SETUP_SECRET: SETUP_CODE, PASSWORD_PEPPER: "p".repeat(64),
    TURNSTILE_SECRET: "test", TURNSTILE_HOSTNAMES: "forum.test",
    ...Object.fromEntries(names.map((name) => [name + "_RATE_LIMITER", limiter(limits[name])])),
  };
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith("https://challenges.cloudflare.com/")) throw new Error("tests don't use the network");
    return Response.json({ success: true, hostname: "forum.test", action: new URLSearchParams(options.body).get("response") });
  };
  let nextIp = 1;

  // One browser: keeps its cookie and CSRF token, and has its own address.
  function browser() {
    const ip = `192.0.2.${nextIp++}`;
    let cookie = "";
    let csrf = "";
    async function ask(method, path, body) {
      const form = body instanceof FormData;
      const answer = await worker.fetch(new Request(ORIGIN + path, {
        method,
        headers: {
          "CF-Connecting-IP": ip,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(method === "GET" ? {} : { Origin: ORIGIN, "X-CSRF-Token": csrf }),
          ...(body && !form ? { "Content-Type": "application/json" } : {}),
        },
        body: form ? body : body && JSON.stringify(body),
      }), env, { waitUntil() {} });
      const set = answer.headers.get("Set-Cookie");
      if (set) cookie = set.split(";")[0];
      const text = await answer.clone().text();
      let data = null;
      try { data = JSON.parse(text); } catch { /* a picture or a stylesheet */ }
      if (data?.csrfToken) csrf = data.csrfToken;
      return { status: answer.status, data, text, headers: answer.headers };
    }
    return {
      ask,
      get: (path) => ask("GET", path),
      post: (path, body = {}) => ask("POST", path, body),
      async signIn(username) {
        await ask("GET", "/api/session");
        return ask("POST", "/api/auth/login", { username, password: PASSWORD, "cf-turnstile-response": "login" });
      },
    };
  }

  async function join(username) {
    const member = browser();
    await member.get("/api/session");
    const { data } = await member.post("/api/auth/register", { username, password: PASSWORD, "cf-turnstile-response": "signup" });
    return Object.assign(member, { id: data.user.id, username });
  }

  async function owner() {
    const boss = browser();
    await boss.get("/api/session");
    const { data } = await boss.post("/api/setup", { username: "boss", password: PASSWORD, setupKey: SETUP_CODE });
    return Object.assign(boss, { id: data.user.id, username: "boss" });
  }

  return { env, sqlite, browser, join, owner };
}

export async function write(member, body, { board = "general", replyTo } = {}) {
  const path = replyTo ? `/api/posts/${replyTo}/replies` : "/api/posts";
  const { data } = await member.post(path, { body, board, "cf-turnstile-response": replyTo ? "reply" : "post" });
  return data.id;
}
