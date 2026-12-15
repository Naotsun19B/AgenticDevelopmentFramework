import { build } from "esbuild";
import { readFileSync, writeFileSync, readdirSync, copyFileSync } from "node:fs";

import { createHash } from "node:crypto";
import { fileURLToPath } from 'node:url';
import { relative } from 'node:path';

// Run inside the upstream checkout with the provider patch applied.
const root = relative(process.cwd(), fileURLToPath(new URL('.', import.meta.url))).replaceAll('\\', '/');
const provider = "packages/server/src/server/agent/providers/codex-app-server-agent.ts";
const source = readFileSync(provider, "utf8");
if (!source.includes("The plugin API does not distinguish a closed tab")) {
  throw new Error(`Apply ${root}/provider.patch before bundling.`);
}
const output = `${root}/plugin/server/provider.js`;
const result = await build({
  entryPoints: [`${root}/provider.ts`],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  external: ["@getpaseo/plugin/server/provider"],
  outfile: output,
  metafile: true,
  legalComments: "inline",
  banner: {
    js: "// Based on Paseo v0.21.3 (Apache-2.0). Modified native archive policy. See LICENSE and THIRD-PARTY.txt.",
  },
});
if (!result.metafile.outputs[output].inputs[provider]?.bytesInOutput)
  throw new Error("Missing upstream provider");
const packages = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/);
  if (match) packages.add(match[1]);
}
const notices = [];
for (const dir of [...packages].sort()) {
  const meta = JSON.parse(readFileSync(dir + "/package.json", "utf8"));
  const license = readdirSync(dir).find((name) => /^license(\.md|\.txt)?$/i.test(name));
  if (!license) throw new Error("Check license for " + dir);
  notices.push(
    meta.name + " " + meta.version + "\n" + readFileSync(dir + "/" + license, "utf8").trim(),
  );
}
writeFileSync(
  `${root}/plugin/THIRD-PARTY.txt`,
  notices.join("\n\n").replaceAll("\r\n", "\n") + "\n",
  "utf8",
);
copyFileSync('LICENSE', `${root}/plugin/LICENSE`);
console.log("SHA256", createHash("sha256").update(readFileSync(output)).digest("hex"));
