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

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runVisionCheck } from "../api/vision.mjs";
import { scopeProfileCss } from "../api/shared.mjs";
import { PASSWORD, startForum, write } from "./forum.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function people(options) {
  const forum = startForum(options);
  return { forum, boss: await forum.owner(), ann: await forum.join("ann"), ben: await forum.join("ben"), guest: forum.browser() };
}

const hide = (forum, id) => forum.sqlite.prepare("UPDATE posts SET visibility = 'hidden' WHERE id = ?").run(id);
const show = (forum, id) => forum.sqlite.prepare("UPDATE posts SET visibility = 'public' WHERE id = ?").run(id);
const ban = (boss, member) => boss.post(`/api/admin/users/${member.id}/bans`, { reason: "spam" });

test("a deleted post is gone: no page shows it and no copy is kept", async () => {
  const { forum, ann, guest } = await people();
  const id = await write(ann, "please forget this");
  assert.equal((await ann.ask("DELETE", `/api/posts/${id}`)).status, 200);
  assert.equal((await guest.get("/api/archive")).status, 404);
  assert.equal(forum.sqlite.prepare("SELECT COUNT(*) AS n FROM post_archive WHERE body <> ''").get().n, 0);
});

test("deleting an account keeps no copy, and a retried send isn't posted again", async () => {
  const { forum, ann, ben } = await people();
  const send = () => ann.ask("POST", "/api/posts", { body: "once", "cf-turnstile-response": "post" });
  forum.sqlite.prepare("UPDATE posts SET idempotency_key = ? WHERE id = ?").run("k".repeat(20), (await send()).data.id);
  await write(ben, "a reply", { replyTo: 1 });
  assert.equal((await ann.post("/api/me/delete", { currentPassword: PASSWORD })).status, 200);
  const kept = forum.sqlite.prepare("SELECT author_name, body, idempotency_key FROM post_archive").all().map((row) => ({ ...row }));
  assert.deepEqual(kept, [{ author_name: "removed", body: "", idempotency_key: "k".repeat(20) }]);
});

test("deleting something with replies, likes or notifications says it worked", async () => {
  const { ann, ben, guest } = await people();
  const id = await write(ann, "hello");
  const reply = await write(ben, "hi", { replyTo: id });
  await ben.ask("PUT", `/api/posts/${id}/reaction`, { value: "like" });
  assert.equal((await ben.ask("DELETE", `/api/posts/${reply}`)).status, 200);
  assert.equal((await ann.ask("DELETE", `/api/posts/${id}`)).status, 200);
  assert.equal((await guest.get(`/api/posts/${id}`)).status, 404);
});

test("deleting an account needs its password", async () => {
  const { ann } = await people();
  assert.equal((await ann.post("/api/me/delete")).status, 400);
  assert.equal((await ann.post("/api/me/delete", { currentPassword: "not-the-password" })).status, 401);
  assert.equal((await ann.get("/api/users/ann")).status, 200);
  assert.equal((await ann.post("/api/me/delete", { currentPassword: PASSWORD })).status, 200);
});

test("notifications don't quote a reply nobody can read", async () => {
  const { forum, boss, ann, ben } = await people();
  const root = await write(ann, "hello");
  const reply = await write(ben, "nasty words", { replyTo: root });
  const preview = async () => (await ann.get("/api/me/notifications")).data.notifications[0].postPreview;
  assert.equal(await preview(), "nasty words");
  hide(forum, reply);
  assert.equal(await preview(), "");
  show(forum, reply);
  await ban(boss, ben);
  assert.equal(await preview(), "");
});

test("saved posts leave out replies under something hidden or banned", async () => {
  const { forum, boss, ann, ben } = await people();
  const root = await write(ann, "hello");
  const middle = await write(ben, "nasty words", { replyTo: root });
  const mine = await write(ann, "what?", { replyTo: middle });
  await ann.ask("PUT", `/api/posts/${mine}/bookmark`);
  const saved = async () => (await ann.get("/api/me/bookmarks")).data.bookmarks.length;
  assert.equal(await saved(), 1);
  hide(forum, middle);
  assert.equal(await saved(), 0);
  show(forum, middle);
  await ban(boss, ben);
  assert.equal(await saved(), 0);
});

test("a picture hides together with its post", async () => {
  const { forum, boss, ann, guest } = await people();
  const form = new FormData();
  for (const [name, value] of [["body", "look"], ["board", "general"], ["cf-turnstile-response", "post"]]) form.append(name, value);
  form.append("images", new Blob([PNG], { type: "image/png" }), "a.png");
  const { data: post } = await ann.ask("POST", "/api/posts", form);
  const { id } = forum.sqlite.prepare("SELECT id FROM attachments").get();
  assert.equal((await boss.post(`/api/admin/attachments/${id}/approve`)).status, 200);
  assert.equal((await guest.get(`/api/attachments/${id}`)).status, 200);
  hide(forum, post.id);
  assert.equal((await guest.get(`/api/attachments/${id}`)).status, 404);
  assert.equal((await ann.get(`/api/attachments/${id}`)).status, 404);
  const forStaff = await boss.get(`/api/attachments/${id}`);
  assert.equal(forStaff.status, 200);
  assert.match(forStaff.headers.get("Cache-Control"), /private/);
  show(forum, post.id);
  await ban(boss, ann);
  assert.equal((await guest.get(`/api/attachments/${id}`)).status, 404);
});

test("the ban appeal form is no second place to guess a password", async () => {
  const { boss, ann, guest } = await people({ limits: { LOGIN: 5 } });
  const guess = (password) => guest.post("/api/appeals", { username: "ann", password, body: "please" });
  const wrong = await guess("wrong");
  const right = await guess(PASSWORD);
  assert.deepEqual([right.status, right.data], [wrong.status, wrong.data]);
  for (let n = 0; n < 3; n++) await guess("wrong");
  assert.equal((await guess("wrong")).status, 429);
  assert.equal((await ban(boss, ann)).status, 201);
});

test("a ban appeal can be approved, once", async () => {
  const { forum, boss, ann } = await people();
  await ban(boss, ann);
  assert.equal((await ann.post("/api/appeals", { username: "ann", password: PASSWORD, body: "sorry" })).status, 201);
  const { id } = (await boss.get("/api/admin/appeals")).data.appeals[0];
  assert.equal((await boss.post(`/api/admin/appeals/${id}/approve`)).status, 200);
  assert.equal((await ann.signIn("ann")).status, 200);
  const { targetPostId, label } = (await ann.get("/api/me/notifications")).data.notifications[0];
  assert.deepEqual([targetPostId, label], [null, "Your ban appeal was approved. You can sign in again."]);
  assert.equal((await boss.post(`/api/admin/appeals/${id}/approve`)).status, 409);
  assert.equal(forum.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications").get().n, 1);
});

test("a denied appeal stays denied, and nobody decides their own", async () => {
  const { forum, boss, ann, ben } = await people();
  const post = await write(ben, "borderline");
  hide(forum, post);
  await boss.post(`/api/admin/users/${ben.id}/promote`);
  forum.sqlite.prepare("INSERT INTO moderation_actions (user_id, kind, entity_kind, entity_id, reason, verdicts, created_at) VALUES (?, 'auto_text', 'post', ?, 'x', '{}', unixepoch())")
    .run(ben.id, String(post));
  assert.equal((await ben.post("/api/me/appeals", { actionId: 1, body: "it's fine" })).status, 201);
  assert.equal((await ben.post("/api/admin/appeals/1/approve")).status, 403);
  assert.equal((await boss.post("/api/admin/appeals/1/deny")).status, 200);
  assert.equal((await boss.post("/api/admin/appeals/1/approve")).status, 409);
  assert.equal((await ann.get(`/api/posts/${post}`)).status, 404);
});

test("an approved appeal puts the post back, or lets the picture in", async () => {
  const { forum, boss, ann, ben } = await people();
  const post = await write(ben, "it was fine");
  hide(forum, post);
  const act = forum.sqlite.prepare("INSERT INTO moderation_actions (user_id, kind, entity_kind, entity_id, hash, reason, verdicts, created_at) VALUES (?, ?, ?, ?, ?, 'x', '{}', unixepoch())");
  act.run(ben.id, "auto_text", "post", String(post), null);
  act.run(ben.id, "auto_image", "gif", "g", "some-hash");
  for (const id of [1, 2]) {
    assert.equal((await ben.post("/api/me/appeals", { actionId: id, body: "look again" })).status, 201);
    assert.deepEqual((await boss.post(`/api/admin/appeals/${id}/approve`)).data, { approved: true, id });
  }
  assert.equal((await ann.get(`/api/posts/${post}`)).status, 200);
  assert.equal(forum.sqlite.prepare("SELECT hash FROM auto_mod_overrides").get().hash, "some-hash");
  assert.equal(forum.sqlite.prepare("SELECT COUNT(*) AS n FROM moderation_actions WHERE reversed_at IS NULL").get().n, 0);
});

test("two answers to one appeal at the same moment: only the first counts", async () => {
  const { forum, boss, ann } = await people();
  await ban(boss, ann);
  await ann.post("/api/appeals", { username: "ann", password: PASSWORD, body: "sorry" });
  // The other answer lands after this one has read the appeal, before it writes.
  const db = forum.env.FORUM_DB;
  const batch = db.batch;
  db.batch = (statements) => {
    db.batch = batch;
    forum.sqlite.exec("UPDATE appeals SET status = 'denied', decided_at = unixepoch() WHERE id = 1");
    return batch.call(db, statements);
  };
  assert.equal((await boss.post("/api/admin/appeals/1/approve")).status, 409);
  assert.equal((await ann.signIn("ann")).status, 403);
  assert.equal(forum.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications").get().n, 0);
});

test("auto-mod can take down a picture", async () => {
  const { forum, ann } = await people();
  forum.sqlite.prepare("INSERT INTO gifs (id, hash, uploader_id, mime, status, version, created_at) VALUES ('g', 'h', ?, 'image/png', 'pending', 'v', 1)").run(ann.id);
  const reply = async () => Response.json({ responses: [{ safeSearchAnnotation: { adult: "VERY_LIKELY", violence: "UNLIKELY", racy: "UNLIKELY", medical: "UNLIKELY", spoof: "UNLIKELY" } }] });
  await runVisionCheck({ ...forum.env, GOOGLE_VISION_API_KEY: "test" }, { kind: "gif", entityId: "g", bytes: PNG, userId: ann.id, hash: "h" }, reply);
  assert.equal(forum.sqlite.prepare("SELECT COUNT(*) AS n FROM gifs").get().n, 0);
  assert.equal((await ann.get("/api/me/notifications")).data.notifications.length, 1);
});

test("rejecting a waiting picture says it worked", async () => {
  const { forum, boss, ann } = await people();
  const id = "0b3d7ece-38c3-48da-a7f1-6fe3e5cc3f0f";
  forum.sqlite.prepare("INSERT INTO gifs (id, hash, uploader_id, mime, status, version, created_at) VALUES (?, 'h', ?, 'image/png', 'pending', 'v', 1)").run(id, ann.id);
  forum.sqlite.prepare("INSERT INTO gif_chunks (gif_id, seq, data) VALUES (?, 0, x'00')").run(id);
  assert.equal((await boss.post(`/api/admin/gifs/${id}/reject`)).status, 200);
});

test("admins can't ban each other, the owner can't be banned", async () => {
  const { boss, ann, ben } = await people();
  for (const member of [ann, ben]) await boss.post(`/api/admin/users/${member.id}/promote`);
  assert.equal((await ban(ann, ben)).status, 403);
  assert.equal((await ban(ann, boss)).status, 403);
  assert.equal((await ben.get("/api/admin/bans")).status, 200);
});

test("the chat list doesn't quote a banned member's messages", async () => {
  const { boss, ann, ben } = await people();
  const { data } = await ben.post("/api/dms", { username: "ann" });
  await ben.post(`/api/dms/${data.thread.id}`, { body: "nasty words" });
  assert.equal((await ann.get("/api/dms")).data.threads[0].lastBody, "nasty words");
  await ban(boss, ben);
  assert.equal((await ann.get("/api/dms")).data.threads[0].lastBody, null);
});

test("a profile's own styles stay inside the profile", () => {
  assert.equal(scopeProfileCss("h1{color:red}"), ".profile-theme-scope h1{color:red}");
  for (const css of [
    "a{color:red/*}*/} body{color:red}",
    "a{color:red}/*{*/ body{color:red}",
    "a{font-family:\"{\"} body{color:red}",
    "a{color:red\\} body{color:red}",
    "+ footer{color:red}", "~ footer{color:red}",
    "@media all{a{font-family:'{'} body{color:red}}",
    "@keyframes x{from{color:red}} } body{color:red}",
  ]) {
    const scoped = scopeProfileCss(css);
    assert.doesNotMatch(scoped, /\/\*|\\|scope [+~]/, css);
    // Every rule that isn't a wrapper or a keyframe step starts with the profile.
    for (const [, selector] of scoped.matchAll(/(?:^|[{}])\s*([^{}]*)\{/g)) {
      for (const part of selector.split(",")) assert.match(part.trim(), /^(\.profile-theme-scope |@media |@keyframes |from$|to$|[\d.]+%$)/, css);
    }
  }
});

test("the page never offers the deleted posts", () => {
  for (const file of ["app.js", "router.js"]) assert.doesNotMatch(readFileSync(new URL(`../public/js/${file}`, import.meta.url), "utf8"), /archive/i, file);
});
