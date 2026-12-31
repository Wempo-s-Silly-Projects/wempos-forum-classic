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
import test from "node:test";
import { startForum, write } from "./forum.mjs";

test("suggestions show the most liked first, and older pages open", async () => {
  const forum = startForum();
  const ann = await forum.join("ann");
  const ben = await forum.join("ben");
  const ids = [];
  for (let n = 0; n < 23; n++) ids.push(await write(ann, `idea ${n}`, { board: "suggestions" }));
  await ben.ask("PUT", `/api/posts/${ids[1]}/reaction`, { value: "like" });

  const first = await ben.get("/api/posts?board=suggestions");
  assert.equal(first.data.posts[0].id, ids[1]);
  const second = await ben.get(`/api/posts?board=suggestions&before=${first.data.nextBefore}`);
  assert.equal(second.status, 200);
  const seen = [...first.data.posts, ...second.data.posts].map((post) => post.id);
  assert.deepEqual(seen.toSorted((a, b) => a - b), ids);
});
