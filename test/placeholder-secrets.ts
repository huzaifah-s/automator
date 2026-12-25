/**
 * A made-up value for every secret the workflows under `roots` declare.
 *
 * A signature checker refuses to be built without its secret, at import — the
 * right call for the server, where a check keyed on nothing is a check anyone
 * passes. No test here checks a signature, so every key declared with
 * defineSecrets gets a placeholder, meant to *override* whatever the local
 * .env holds: a test then runs the same on a fresh clone, and on GitHub, as on
 * a laptop with every credential, and a real secret never enters the process
 * to leak.
 */
export async function placeholderSecrets(roots: string[]): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const root of roots) {
    for await (const file of new Bun.Glob("**/*.ts").scan({ cwd: root, absolute: true })) {
      const text = await Bun.file(file).text();
      // defineOAuth declares its secrets by the credential's name.
      for (const [, name] of text.matchAll(/defineOAuth\(\s*"([a-z0-9-]+)"/g)) {
        env[`OAUTH_${name!.toUpperCase().replaceAll("-", "_")}_REFRESH_TOKEN`] = "test-placeholder";
        env.OAUTH_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
      }
      for (const block of text.matchAll(/defineSecrets\(\{([\s\S]*?)\}\)/g)) {
        for (const [, key] of block[1]!.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*:/gm)) {
          env[key!] = `test-placeholder-${"x".repeat(48)}`;
        }
      }
    }
  }
  return env;
}
