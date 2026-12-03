import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const root = new URL("../public/feedback-pages/", import.meta.url);
const index = JSON.parse(await readFile(new URL("index.json", root), "utf8"));
const hash = /^[a-f0-9]{64}$/;
const checkedMedia = new Set();
async function verified(relative, expected) {
  if (!hash.test(expected)) throw Error("Invalid public feedback digest");
  const bytes = await readFile(new URL(relative, root));
  if (createHash("sha256").update(bytes).digest("hex") !== expected)
    throw Error("Public feedback hash mismatch: " + relative);
  return bytes;
}
for (const route of ["/", "/reports", "/topics", "/contributors", "/group-mods"]) {
  if (!Object.hasOwn(index, route)) throw Error("Missing public feedback view: " + route);
}
for (const version of new Set(Object.values(index))) {
  const doc = JSON.parse(await verified("documents/" + version + ".json", version));
  if (index[doc.route] !== version || !doc.blocks.length)
    throw Error("Publication index disagrees with " + doc.route);
  for (const block of doc.blocks) {
    if (typeof block.text !== "string" || !block.text.trim() || typeof block.context !== "string")
      throw Error("Invalid block: " + doc.route);
    if (block.imageUrl && !/^https?:\/\//.test(block.imageUrl))
      throw Error("Invalid external image reference");
    if (block.media && !checkedMedia.has(block.media)) {
      await verified("media/" + block.media + ".png", block.media);
      checkedMedia.add(block.media);
    }
  }
}
console.log(
  Object.keys(index).length + " public views and " + checkedMedia.size + " archived graphics verified",
);
