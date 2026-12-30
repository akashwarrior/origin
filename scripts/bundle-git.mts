// Only the queue worker needs trusted Git binaries. Use the Linux build image's own Git
// and HTTPS helper so publishing never requires a write credential in the workspace.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rootCertificates } from "node:tls";

if (process.env.VERCEL === "1") {
  const target = "generated/git";
  mkdirSync(target, { recursive: true });
  const helpers = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  const copied = new Set<string>();
  for (const file of ["git", "git-remote-https"]) {
    const source = join(helpers, file);
    copyFileSync(source, join(target, file));
    const libs = execFileSync("ldd", [source], { encoding: "utf8" });
    for (const [, name, path] of libs.matchAll(/^\s*(lib[\w.+-]*) => (\/\S+)/gm)) {
      if (copied.has(name) || /^lib(c|m|pthread|rt|dl|resolv)\.so\./.test(name)) {
        continue;
      }
      copyFileSync(path, join(target, name));
      copied.add(name);
    }
  }
  writeFileSync(join(target, "ca.pem"), rootCertificates.join("\n"));
}
