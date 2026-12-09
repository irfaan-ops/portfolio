#!/usr/bin/env node
// Publish one edition of the private hospitality tracker.
//
//   TRACKER_URL=https://your-domain TRACKER_INGEST_TOKEN=... node tools/tracker-push.mjs edition.json
//
// The token is the same secret stored as TRACKER_INGEST_TOKEN on the Worker. The file must follow
// the edition format described in README.md. The Worker checks it and replies with any problems.
import { readFile } from 'node:fs/promises';

const [file] = process.argv.slice(2);
const base = (process.env.TRACKER_URL || '').replace(/\/+$/, '');
const token = process.env.TRACKER_INGEST_TOKEN || '';
if (!file || !base.startsWith('https://') || !token) {
  console.error('Usage: TRACKER_URL=https://… TRACKER_INGEST_TOKEN=… node tools/tracker-push.mjs edition.json');
  process.exit(2);
}
const body = await readFile(file, 'utf8');
JSON.parse(body); // fail early on a malformed file
const res = await fetch(base + '/api/tracker/ingest', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
  body,
});
const text = await res.text();
console.log(res.status, text);
process.exit(res.ok ? 0 : 1);
