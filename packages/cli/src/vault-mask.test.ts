import assert from "node:assert/strict";
import { test } from "node:test";
import { Masker, worthHiding } from "./vault-mask.js";
import { speakAs } from "@agent-brain/shared";

speakAs(() => "en");

const KEY = "sk_" + "live_" + "a1B2c3D4e5";
const run = (values: Record<string, string>, chunks: Array<string | Buffer>): string => {
  const m = new Masker(Object.entries(values).map(([name, value]) => ({ name, value })));
  return Buffer.concat([...chunks.map((c) => m.push(Buffer.from(c))), m.end()]).toString("utf8");
};

test("a value never comes out, however the output is cut", () => {
  const line = `before ${KEY} ğ after ${KEY}\n`;
  const bytes = Buffer.from(line);
  for (let i = 0; i <= bytes.length; i++) {
    for (const j of [i, Math.min(bytes.length, i + 1), Math.min(bytes.length, i + 7)]) {
      assert.equal(run({ STRIPE_KEY: KEY }, [bytes.subarray(0, i), bytes.subarray(i, j), bytes.subarray(j)]), "before [hidden: STRIPE_KEY] ğ after [hidden: STRIPE_KEY]\n", `${i} ${j}`);
    }
  }
});

test("nor when it is as long as a value may be, and the others beside it stay hidden too", () => {
  const long = Array.from({ length: 64 * 1024 }, (_, i) => "abcdefghjkmnpqrstuvwxyz"[(i * 7 + (i >> 5)) % 23]).join("");
  const file = JSON.stringify({ keys: Array.from({ length: 900 }, (_, i) => ({ id: `k${i}`, private: `v${i * 7919}x` })) }, null, 2);
  const values = { LONG: long, FILE: file, STRIPE_KEY: KEY };
  assert.equal(run(values, [`a ${long} b `, `${KEY} c ${file}`, " d"]), "a [hidden: LONG] b [hidden: STRIPE_KEY] c [hidden: FILE] d");
});

test("nor in capital hex digits", () => {
  assert.doesNotMatch(run({ K: KEY }, [`key=${Buffer.from(KEY).toString("hex").toUpperCase()}`]), /[0-9A-F]{16}/);
});

test("nor in the forms programs print it in", () => {
  const value = 'pä"ss/w +rd&12\n3';
  for (const form of [value, encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2), JSON.stringify(value).slice(1, -1), Buffer.from(value).toString("base64"), Buffer.from(value).toString("base64url"), Buffer.from(value).toString("hex")]) {
    assert.equal(run({ DB: value }, [`x ${form} y`]), "x [hidden: DB] y", form);
  }
  const basic = Buffer.from(`user:${KEY}`).toString("base64");
  assert.ok(!Buffer.from(run({ K: KEY }, [`Authorization: Basic ${basic}`]).split(" ").pop()!, "base64").toString().includes(KEY), "inside a longer encoded text");
});

test("a key of many lines is hidden line by line too", () => {
  const pem = `-----BEGIN PRIVATE KEY-----\n${"QUJD".repeat(16)}\n${"REVG".repeat(9)}\n-----END PRIVATE KEY-----\n`;
  const out = run({ PEM: pem }, pem.split("\n").map((l, i) => `${i}: ${l}\r\n`));
  assert.ok(!out.includes("QUJDQUJD") && !out.includes("REVGREVG"), out);
  assert.equal(run({ PEM: pem }, [`<${pem}>`]), "<[hidden: PEM]>");
});

test("the longer of two values that begin alike is hidden whole", () => {
  const out = run({ SHORT: "abcd1234", LONG: "abcd1234-efgh5678" }, ["abcd1234", "-efgh", "5678 abcd1234 abcd", "1234"]);
  assert.equal(out, "[hidden: LONG] [hidden: SHORT] [hidden: SHORT]");
});

test("what is no secret stays readable, and bytes that are no text come through unchanged", () => {
  for (const plain of ["production", "true", "5432", "postgres", "https://api.example.com", "http://localhost:3000/", "abc", ""]) assert.equal(worthHiding(plain), false, plain);
  for (const secret of [KEY, "correcthorse", "https://hooks.example.com/T0/B1/xyz", "postgres://u:p@h/db", "12345678901"]) assert.equal(worthHiding(secret), true, secret);
  assert.equal(run({ NODE_ENV: "production" }, ["in production"]), "in production");
  const bytes = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256));
  const m = new Masker([{ name: "K", value: KEY }]);
  assert.deepEqual(Buffer.concat([m.push(bytes), m.end()]), bytes);
});

test("nothing is held back longer than it could be the beginning of a value", () => {
  const m = new Masker([{ name: "K", value: KEY }]);
  assert.equal(m.push(Buffer.from("Password: ")).toString(), "Password: ");
  assert.equal(m.push(Buffer.from("x sk_li")).toString(), "x ");
  assert.equal(m.push(Buffer.from("ght")).toString(), "sk_light");
});
