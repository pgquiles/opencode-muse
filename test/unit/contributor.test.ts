import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertContributorFlagSupported,
  baseServeArgs,
  contributorServeArgs,
  museChildEnv,
  paygBillingNotice,
  resolveContributorMode,
  resolveMuseBin,
} from "../../src/msp/contributor.js";
import { MuseInvalidConfigError } from "../../src/errors.js";

describe("Contributor billing lane", () => {
  test("contributor.defaultsToOnWhenUnset", () => {
    expect(resolveContributorMode(undefined)).toBe("on");
  });

  test("contributor.acceptsExplicitBooleansAndFlagStrings", () => {
    expect(resolveContributorMode(true)).toBe("on");
    expect(resolveContributorMode(false)).toBe("off");
    expect(resolveContributorMode("on")).toBe("on");
    expect(resolveContributorMode("off")).toBe("off");
    expect(resolveContributorMode(" ON ")).toBe("on");
  });

  test("contributor.rejectsAnythingElseFailClosed", () => {
    for (const raw of ["sometimes", 42, {}, ["on"], "default"]) {
      let error: unknown;
      try {
        resolveContributorMode(raw);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(MuseInvalidConfigError);
      expect((error as MuseInvalidConfigError).code).toBe("MUSE_INVALID_CONFIG");
    }
  });

  test("contributor.buildsThePerProcessServeFlag", () => {
    expect(contributorServeArgs("on")).toEqual(["--contributor-mode", "on"]);
    expect(contributorServeArgs("off")).toEqual(["--contributor-mode", "off"]);
  });

  test("contributor.buildsOneBaseArgvForEveryServeHost", () => {
    expect(baseServeArgs("meta", "on")).toEqual(["serve", "--provider", "meta", "--contributor-mode", "on"]);
    expect(baseServeArgs("meta", "off")).toEqual(["serve", "--provider", "meta", "--contributor-mode", "off"]);
  });

  test("contributor.capabilityCheckPassesWhenTheCliAdvertisesTheFlag", async () => {
    await assertContributorFlagSupported("muse", async () => ({ stdout: "--contributor-mode <on|off>\n" }));
  });

  test("contributor.capabilityCheckFailsClosedWithoutTheFlag", async () => {
    const error = await assertContributorFlagSupported("muse", async () => ({ stdout: "--provider <name>\n" })).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(MuseInvalidConfigError);
    expect((error as MuseInvalidConfigError).code).toBe("MUSE_INVALID_CONFIG");
    expect((error as Error).message).toContain("--contributor-mode");
  });

  test("contributor.capabilityCheckFailsClosedWhenHelpCannotRun", async () => {
    const error = await assertContributorFlagSupported("muse", async () => {
      throw new Error("spawn ENOENT");
    }).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(MuseInvalidConfigError);
    // Raw spawn stderr must never leak into the message.
    expect((error as Error).message).not.toContain("ENOENT");
  });

  test("contributor.childEnvStripsBillingKeysAndPinsNoAutoUpdate", () => {
    const source = {
      PATH: "/bin",
      META_API_KEY: "secret",
      MUSE_CONTRIBUTOR_MODE: "off",
      Meta_Api_Key: "odd-case",
      MUSE_NO_AUTO_UPDATE: "0",
    };
    const cleaned = museChildEnv(source);
    expect(cleaned.META_API_KEY).toBeUndefined();
    expect(cleaned.MUSE_CONTRIBUTOR_MODE).toBeUndefined();
    expect("Meta_Api_Key" in cleaned).toBe(false);
    expect(cleaned.PATH).toBe("/bin");
    expect(cleaned.MUSE_NO_AUTO_UPDATE).toBe("1");
    expect(source.META_API_KEY).toBe("secret");
  });

  test("contributor.childEnvDropsUndefinedValuesAndKeepsTheRest", () => {
    const cleaned = museChildEnv({ KEEP: "1", GONE: undefined });
    expect(cleaned.KEEP).toBe("1");
    expect("GONE" in cleaned).toBe(false);
  });

  test("contributor.serveHelpProbeFailsClosedWhenTheBinaryCannotSpawn", async () => {
    const error = await assertContributorFlagSupported(join(tmpdir(), "opencode-muse-no-such-dir-7f3a", "muse")).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(MuseInvalidConfigError);
    // The binary never ran, so the failure must say the probe did not run —
    // never that the CLI lacks the flag.
    expect((error as Error).message).toContain("did not run");
    expect((error as Error).message).not.toContain("does not advertise");
  });

  test("contributor.serveHelpProbeFailsClosedOnNonZeroExit", async () => {
    const error = await assertContributorFlagSupported(process.execPath).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(MuseInvalidConfigError);
    expect((error as Error).message).toContain("did not run");
    expect((error as Error).message).not.toContain("does not advertise");
  });

  test("contributor.paygNoticePointsAtTheOfficialPathWithoutReadingTheKey", () => {
    const notice = paygBillingNotice({ META_API_KEY: "sk-ant-secret-sentinel" });
    expect(notice).toContain("metamate");
    expect(notice).not.toContain("sk-ant-secret-sentinel");
    expect(paygBillingNotice({})).toBeUndefined();
    expect(paygBillingNotice(undefined)).toBeUndefined();
  });
});

describe("Windows muse binary resolution (#60)", () => {
  function fixture(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "opencode-muse-musebin-"));
    for (const [name, content] of Object.entries(files)) {
      const path = join(dir, name);
      writeFileSync(path, content);
      if (!name.toLowerCase().endsWith(".cmd")) chmodSync(path, 0o755);
    }
    return dir;
  }

  test("musebin.passesEverythingThroughOffWindows", () => {
    for (const platform of ["linux", "darwin"]) {
      expect(resolveMuseBin("C:\\tools\\muse\\muse.cmd", { platform })).toBe("C:\\tools\\muse\\muse.cmd");
      expect(resolveMuseBin("muse", { platform })).toBe("muse");
      expect(resolveMuseBin("/usr/local/bin/muse", { platform })).toBe("/usr/local/bin/muse");
    }
  });

  test("musebin.leavesExePathsAloneOnWindows", () => {
    const dir = fixture({ "muse-bin-1.4.28-R10562.1.exe": "" });
    expect(resolveMuseBin(join(dir, "muse-bin-1.4.28-R10562.1.exe"), { platform: "win32" })).toBe(
      join(dir, "muse-bin-1.4.28-R10562.1.exe"),
    );
  });

  test("musebin.prefersTheSiblingExeNextToACmdShim", () => {
    const dir = fixture({ "muse.cmd": "@echo off\n", "muse.exe": "" });
    expect(resolveMuseBin(join(dir, "muse.cmd"), { platform: "win32" })).toBe(join(dir, "muse.exe"));
  });

  test("musebin.resolvesTheVersionedExeFromDotMuseVersion", () => {
    const dir = fixture({
      "muse.cmd": "@echo off\n",
      ".muse-version": "1.4.28-R10562.1\n",
      "muse-bin-1.4.28-R10562.1.exe": "",
    });
    expect(resolveMuseBin(join(dir, "muse.cmd"), { platform: "win32" })).toBe(
      join(dir, "muse-bin-1.4.28-R10562.1.exe"),
    );
  });

  test("musebin.returnsTheShimWhenNoExeIsResolvable", () => {
    const dir = fixture({ "muse.cmd": "@echo off\n" });
    const shim = join(dir, "muse.cmd");
    expect(resolveMuseBin(shim, { platform: "win32" })).toBe(shim);
  });

  test("musebin.resolvesBareNamesAgainstPath", () => {
    const dir = fixture({ "muse.exe": "" });
    expect(resolveMuseBin("muse", { platform: "win32", pathEnv: dir })).toBe(join(dir, "muse.exe"));
  });

  test("musebin.resolvesBareCmdNamesAgainstPath", () => {
    const dir = fixture({
      "muse.cmd": "@echo off\n",
      ".muse-version": "1.4.28-R10562.1\n",
      "muse-bin-1.4.28-R10562.1.exe": "",
    });
    expect(resolveMuseBin("muse.cmd", { platform: "win32", pathEnv: dir })).toBe(
      join(dir, "muse-bin-1.4.28-R10562.1.exe"),
    );
  });

  test("musebin.leavesUnresolvableBareNamesAlone", () => {
    expect(resolveMuseBin("muse", { platform: "win32", pathEnv: tmpdir() })).toBe("muse");
  });
});
