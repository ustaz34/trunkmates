import assert from "node:assert/strict";
import { createDecipheriv, hkdfSync } from "node:crypto";
import { test } from "node:test";
import { parseEnv as nodeParseEnv } from "node:util";
import { detectSensitiveContent, envLine, isSealed, isVaultKey, newVaultKey, newVaultSalt, openVault, parseEnv, redactSecrets, vaultRefuses } from "../dist/index.js";

const value = (of) => Object.fromEntries(of.map((e) => [e.name, e.value]));

test("what is sealed opens only with the same key, in the same vault, under the same name", async () => {
  const key = newVaultKey();
  const salt = newVaultSalt();
  const vault = await openVault(key, salt);
  const secret = "s€cret\nğüş " + "x".repeat(5000);
  const sealed = await vault.seal("PAYMENT_KEY", secret);
  assert.ok(!sealed.includes("cret"));
  assert.ok(isSealed(sealed));
  for (const plain of [secret, "a1B2".repeat(10), btoa("a value somebody sent as it is, without sealing it")]) assert.equal(isSealed(plain), false, "a plain value is told from a sealed one");
  assert.notEqual(sealed, await vault.seal("PAYMENT_KEY", secret), "two equal values must not look equal");
  assert.equal(await (await openVault(key, salt)).open("PAYMENT_KEY", sealed), secret);

  await assert.rejects(vault.open("OTHER_KEY", sealed), "a value moved to another name");
  await assert.rejects((await openVault(newVaultKey(), salt)).open("PAYMENT_KEY", sealed), "another key");
  await assert.rejects((await openVault(key, newVaultSalt())).open("PAYMENT_KEY", sealed), "another vault");
  const changed = sealed.slice(0, 30) + (sealed[30] === "A" ? "B" : "A") + sealed.slice(31);
  await assert.rejects(vault.open("PAYMENT_KEY", changed), "a changed value");
});

test("the proof shown to the brain is the same every time and says nothing about the key", async () => {
  const key = newVaultKey();
  const salt = newVaultSalt();
  const { access } = await openVault(key, salt);
  assert.equal(access, (await openVault(key, salt)).access);
  assert.notEqual(access, (await openVault(key, newVaultSalt())).access);
  assert.match(access, /^[0-9a-f]{64}$/);
  assert.ok(!access.includes(key.slice(4, 20)));
});

test("the proof opens no value; what does is written down here, so that a value of today opens in every later version", async () => {
  const key = newVaultKey();
  const salt = newVaultSalt();
  const vault = await openVault(key, salt);
  const bytes = Buffer.from((await vault.seal("PAYMENT_KEY", "a value")).slice(3), "base64");
  const openWith = (secret) => {
    const gcm = createDecipheriv("aes-256-gcm", Buffer.from(secret), bytes.subarray(0, 12)).setAAD(Buffer.from("PAYMENT_KEY")).setAuthTag(bytes.subarray(-16));
    return gcm.update(bytes.subarray(12, -16), undefined, "utf8") + gcm.final("utf8");
  };
  assert.equal(openWith(hkdfSync("sha256", Buffer.from(key.slice(4), "hex"), Buffer.from(salt, "hex"), "trunkmates vault seal", 32)), "a value");
  assert.throws(() => openWith(Buffer.from(vault.access, "hex")), "the brain is sent the proof, and it holds the sealed values");
});

test("a vault key is told from the other keys, and is masked wherever text is stored", async () => {
  const key = newVaultKey();
  assert.ok(isVaultKey(key));
  for (const wrong of ["", "abk_" + key.slice(4), key.slice(0, -1), key + "0", ` ${key}`]) assert.equal(isVaultKey(wrong), false, wrong.slice(0, 6));
  await assert.rejects(openVault("abk_" + key.slice(4), newVaultSalt()));
  assert.ok(detectSensitiveContent(`the key is ${key} ok`));
  assert.ok(!redactSecrets(`BRAIN_VAULT_KEY is ${key}.`).includes(key.slice(4)));
});

const SAMPLE = [
  "# a comment",
  "PLAIN=abc",
  "  SPACED =  with space  # and a comment",
  "export EXPORTED=1",
  "EMPTY=",
  "SINGLE='a # b \"c\" $D'",
  'DOUBLE="line one\\nline two # no comment"',
  "HASH=ab#cd",
  "URL=postgres://u:p@h:5432/db?x=1&y=2",
  "TICK=`it's \"both\"`",
  'MANY="-----BEGIN X-----',
  "abc+/=",
  '-----END X-----"',
  "not a line",
  "1BAD=x",
  "LAST=end"
];

test("a .env file is read as Node and dotenv read it", () => {
  for (const end of ["\n", "\r\n"]) {
    const got = value(parseEnv("\uFEFF" + SAMPLE.join(end)));
    const { "not a line": no, ...want } = nodeParseEnv(SAMPLE.join("\n"));
    assert.deepEqual(got, want);
  }
  // Names no environment takes come along, so that who reads the file can say what was left out.
  assert.deepEqual(value(parseEnv("BAD-NAME=1\nmy.name=2")), { "BAD-NAME": "1", "my.name": "2" });
  // A path that ends in a backslash closes its quote; dotenv would take the next line along.
  for (const q of ["'", "`"]) assert.deepEqual(value(parseEnv(`DIR=${q}C:\\x\\${q}  # here\nNEXT=${q}y${q}`)), { DIR: "C:\\x\\", NEXT: "y" });
  assert.deepEqual(value(parseEnv("A='it\\'s'\nB=\"say \\\"x\\\" z\"")), { A: "it\\'s", B: 'say \\"x\\" z' });
  assert.deepEqual(parseEnv("A=1\nA=2"), [{ name: "A", value: "2" }], "the last one counts");
});

test("what is written into a .env file is read back unchanged, here and by Node", () => {
  const values = ["abc", "", "a b", "a#b", "it's", 'say "x"', "$HOME", "a\nb", "C:\\new\\table", "x=y", " lead", "ğü", "-----BEGIN K-----\nab+/=\n-----END K-----\n", 'it\'s "both"'];
  for (const v of values) {
    const line = envLine("NAME", v);
    assert.ok(line, JSON.stringify(v));
    assert.deepEqual(parseEnv(line), [{ name: "NAME", value: v }], JSON.stringify(v));
    assert.equal(nodeParseEnv(line).NAME, v, JSON.stringify(v));
  }
  assert.equal(envLine("NAME", "'\"`"), null, "no quotes are left for it");
});

test("the keys of the brain itself have no place in the vault", () => {
  for (const name of ["BRAIN_API_KEY", "BRAIN_VAULT_KEY", "DASHBOARD_TOKEN"]) assert.equal(vaultRefuses(name), "own_key", name);
  for (const name of ["", "A B", "1A", "A-B", "A".repeat(200)]) assert.equal(vaultRefuses(name), "bad_name", name.slice(0, 5));
  assert.equal(vaultRefuses("STRIPE_KEY"), null);
});

test("nor has a name that decides what a program loads: it would act on every computer that uses the vault", () => {
  for (const name of ["PATH", "Path", "PATHEXT", "NODE_OPTIONS", "node_options", "NODE_EXTRA_CA_CERTS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "PYTHONPATH", "PYTHONSTARTUP", "PERL5OPT", "RUBYOPT", "JAVA_TOOL_OPTIONS", "GIT_SSH_COMMAND", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "npm_config_script_shell", "AGENT_BRAIN_URL",
    "DOTNET_STARTUP_HOOKS", "CORECLR_PROFILER_PATH", "COR_PROFILER", "PYTEST_ADDOPTS", "PYTEST_PLUGINS", "GOFLAGS", "GOTOOLCHAIN", "RUSTC_WRAPPER", "RUSTFLAGS", "CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER", "CARGO_BUILD_RUSTC_WRAPPER", "MAVEN_OPTS", "GRADLE_OPTS", "JAVA_OPTS", "XDG_CONFIG_HOME", "PIP_CONFIG_FILE", "UV_CONFIG_FILE", "BUNDLE_GEMFILE", "GEM_PATH", "PHPRC", "PHP_INI_SCAN_DIR", "LESSOPEN", "MAKEFLAGS", "CC", "BROWSER", "PSModulePath", "OPENSSL_CONF", "CURL_HOME", "CARGO_ENCODED_RUSTFLAGS", "RUSTUP_TOOLCHAIN", "CLASSPATH", "YARN_YARN_PATH", "YARN_RC_FILENAME", "YARN_PLUGINS", "DOTNET_ROOT_X64", "DOTNET_ROOT_X86"]) assert.equal(vaultRefuses(name), "steers", name);
  assert.equal(vaultRefuses("brain_api_key"), "own_key", "Windows takes it for the same variable");
  for (const name of ["GIT_TOKEN", "LD_SDK_KEY", "PYTHONANYWHERE_API_TOKEN", "NODE_AUTH_TOKEN", "NPM_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "HTTPS_PROXY", "NODE_ENV", "PIP_INDEX_URL", "UV_INDEX_PRIVATE_PASSWORD", "BUNDLE_RUBYGEMS__PKG__GITHUB__COM", "CARGO_REGISTRIES_PRIVATE_TOKEN", "ORG_GRADLE_PROJECT_signingKey", "GOOGLE_API_KEY", "CC_API_KEY", "DOTNET_API_KEY", "YARN_NPM_AUTH_TOKEN", "YARN_NPM_REGISTRY_SERVER", "CLASSPATH_TOKEN", "ENV", "DATABASE_URL", "PATH_TO_CERT"]) assert.equal(vaultRefuses(name), null, name);
});
