import {
  usageSnapshot,
  json
} from "../lib/core.js";

export default async function handler(req, res) {
  return json(
    res,
    200,
    await usageSnapshot(req)
  );
}
