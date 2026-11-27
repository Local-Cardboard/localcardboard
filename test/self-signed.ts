import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made = new Map<string, { key: Buffer; cert: Buffer }>();

// A key and a certificate for a stand-in server's host names, made once per run of a
// worker, which the transport under test trusts as its `ca`.
export function selfSigned(name: string, hosts: string[]): { key: Buffer; cert: Buffer } {
  const known = made.get(name);
  if (known) return known;
  const names = hosts.map((host) => `DNS:${host}`);
  const dir = mkdtempSync(join(tmpdir(), "stand-in-tls-"));
  try {
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"],
        ...["-nodes", "-days", "1", "-subj", `/CN=${name}`],
        ...["-addext", `subjectAltName=${names.join(",")}`],
        ...["-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")],
      ],
      { stdio: "ignore" },
    );
    const certificate = {
      key: readFileSync(join(dir, "key.pem")),
      cert: readFileSync(join(dir, "cert.pem")),
    };
    made.set(name, certificate);
    return certificate;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
