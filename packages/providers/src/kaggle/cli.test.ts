import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cliCommand, kaggle } from "./cli";
import { venvKaggle } from "./paths";

describe("kaggle CLI invocation (Windows and macOS)", () => {
  it("runs a JavaScript CLI through this Node, never the script file itself", () => {
    expect(cliCommand("/x/fake-kaggle.mjs", ["kernels", "status", "a/b"], "/usr/bin/node")).toEqual({ file: "/usr/bin/node", args: ["/x/fake-kaggle.mjs", "kernels", "status", "a/b"] });
    expect(cliCommand("C:\\x\\fake.CJS", ["a"], "C:\\node.exe")).toEqual({ file: "C:\\node.exe", args: ["C:\\x\\fake.CJS", "a"] });
  });
  it("runs a real binary as it is", () => {
    expect(cliCommand("kaggle", ["kernels", "push"])).toEqual({ file: "kaggle", args: ["kernels", "push"] });
    expect(cliCommand("C:\\repo\\.venv-kaggle\\Scripts\\kaggle.exe", ["x"])).toEqual({ file: "C:\\repo\\.venv-kaggle\\Scripts\\kaggle.exe", args: ["x"] });
  });
  it("finds the venv CLI where each platform puts it (bin/ vs Scripts/)", () => {
    const root = mkdtempSync(join(tmpdir(), "kaggle-venv-"));
    mkdirSync(join(root, ".venv-kaggle", "Scripts"), { recursive: true });
    writeFileSync(join(root, ".venv-kaggle", "Scripts", "kaggle.exe"), "");
    const deep = join(root, "apps", "worker");
    mkdirSync(deep, { recursive: true });
    expect(venvKaggle(deep, "win32")).toBe(join(root, ".venv-kaggle", "Scripts", "kaggle.exe"));
    expect(venvKaggle(deep, "darwin")).toBeNull();
    mkdirSync(join(root, ".venv-kaggle", "bin"), { recursive: true });
    writeFileSync(join(root, ".venv-kaggle", "bin", "kaggle"), "");
    expect(venvKaggle(deep, "darwin")).toBe(join(root, ".venv-kaggle", "bin", "kaggle"));
  });
  it("actually runs an .mjs CLI on this machine (the env carries the token, not the arguments)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kaggle-cli-"));
    const script = join(dir, "echo.mjs");
    writeFileSync(script, "process.stdout.write(JSON.stringify({ args: process.argv.slice(2), token: !!process.env.KAGGLE_API_TOKEN }));\n");
    const out = JSON.parse(await kaggle({ cliPath: script, username: "u", key: "KGAT_x" }, ["kernels", "status", "u/k"]));
    expect(out).toEqual({ args: ["kernels", "status", "u/k"], token: true });
  });
});
