import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildKleinanzeigenArgs } from "../../dist/cli.js";
import { redactArgs } from "../../dist/process-boundary.js";

describe("kleinanzeigen CLI argument builder", () => {
  it("builds fixed verify args with redacted config args", () => {
    const args = buildKleinanzeigenArgs(
      "verify",
      {},
      {
        configPath: "/secret/config.yaml",
        workspaceMode: "portable",
      },
    );

    assert.deepEqual(args, [
      "--config=/secret/config.yaml",
      "--logfile=",
      "--workspace-mode=portable",
      "--output=json",
      "verify",
    ]);
    assert.deepEqual(redactArgs(args), [
      "--config=[redacted]",
      "--logfile=",
      "--workspace-mode=portable",
      "--output=json",
      "verify",
    ]);
  });

  it("passes scoped ad file overrides without exposing them in command metadata", () => {
    const args = buildKleinanzeigenArgs(
      "verify",
      {},
      {
        configPath: "/secret/config.yaml",
        adFileOverrides: ["/secret/ads/lamp/ad.yaml"],
      },
    );

    assert.deepEqual(args, [
      "--config=/secret/config.yaml",
      "--logfile=",
      "--workspace-mode=portable",
      "--output=json",
      "--ad-file=/secret/ads/lamp/ad.yaml",
      "verify",
    ]);
    assert.deepEqual(redactArgs(args), [
      "--config=[redacted]",
      "--logfile=",
      "--workspace-mode=portable",
      "--output=json",
      "--ad-file=[redacted]",
      "verify",
    ]);
  });

  it("requires confirmation and numeric ad IDs for delete", () => {
    assert.throws(
      () => buildKleinanzeigenArgs("delete", { adIds: ["123"] }),
      /confirm must be true/,
    );
    assert.throws(
      () =>
        buildKleinanzeigenArgs(
          "delete",
          { confirm: true, adIds: ["123;rm"] },
          { configPath: "config.yaml" },
        ),
      /numeric ad IDs/,
    );

    assert.deepEqual(
      buildKleinanzeigenArgs(
        "delete",
        { confirm: true, adIds: ["123", "456"] },
        { configPath: "config.yaml" },
      ),
      [
        "--config=config.yaml",
        "--logfile=",
        "--workspace-mode=portable",
        "--output=json",
        "--allow-live-browser",
        "--manual-action-timeout=300",
        "delete",
        "--ads=123,456",
      ],
    );
  });

  it("rejects unsupported selectors instead of forwarding arbitrary args", () => {
    assert.throws(
      () =>
        buildKleinanzeigenArgs(
          "publish",
          { confirm: true, selector: "--help" },
          { configPath: "config.yaml" },
        ),
      /selector must be one of/,
    );
    assert.throws(
      () =>
        buildKleinanzeigenArgs(
          "publish",
          { confirm: true, selectors: ["changed", "--help"] },
          { configPath: "config.yaml" },
        ),
      /selectors must contain only/,
    );
  });

  it("passes saveDraft only with an explicit ad file scope", () => {
    const scoped = { configPath: "config.yaml", adFileOverrides: ["/ads/lamp/ad.yaml"] };
    assert.deepEqual(
      buildKleinanzeigenArgs("publish", { confirm: true, saveDraft: true }, scoped),
      [
        "--config=config.yaml",
        "--logfile=",
        "--workspace-mode=portable",
        "--output=json",
        "--ad-file=/ads/lamp/ad.yaml",
        "--allow-live-browser",
        "--manual-action-timeout=300",
        "publish",
        "--save-draft",
      ],
    );
    assert.throws(
      () => buildKleinanzeigenArgs(
        "publish",
        { confirm: true, saveDraft: true },
        { configPath: "config.yaml" },
      ),
      /saveDraft requires adConfigPaths or adDirectories/,
    );
    for (const extra of [{ selector: "new" }, { keepOld: true }, { adIds: ["1"] }]) {
      assert.throws(
        () => buildKleinanzeigenArgs(
          "publish",
          { confirm: true, saveDraft: true, ...extra },
          scoped,
        ),
        /saveDraft cannot be combined/,
      );
    }
    assert.throws(
      () => buildKleinanzeigenArgs("publish", { saveDraft: true }, scoped),
      /confirm must be true/,
    );
  });

  it("supports current update and extend selectors", () => {
    assert.deepEqual(
      buildKleinanzeigenArgs(
        "update",
        { confirm: true, selector: "all" },
        { configPath: "config.yaml" },
      ),
      [
        "--config=config.yaml",
        "--logfile=",
        "--workspace-mode=portable",
        "--output=json",
        "--allow-live-browser",
        "--manual-action-timeout=300",
        "update",
        "--ads=all",
      ],
    );
    assert.throws(
      () =>
        buildKleinanzeigenArgs(
          "publish",
          { confirm: true, adIds: ["123"], selector: "due" },
          { configPath: "config.yaml" },
        ),
      /adIds cannot be combined/,
    );
    assert.deepEqual(
      buildKleinanzeigenArgs(
        "publish",
        { confirm: true, selectors: ["changed", "due", "changed"] },
        { configPath: "config.yaml" },
      ),
      [
        "--config=config.yaml",
        "--logfile=",
        "--workspace-mode=portable",
        "--output=json",
        "--allow-live-browser",
        "--manual-action-timeout=300",
        "publish",
        "--ads=changed,due",
      ],
    );
    assert.deepEqual(
      buildKleinanzeigenArgs(
        "extend",
        { confirm: true },
        { configPath: "config.yaml" },
      ),
      [
        "--config=config.yaml",
        "--logfile=",
        "--workspace-mode=portable",
        "--output=json",
        "--allow-live-browser",
        "--manual-action-timeout=300",
        "extend",
        "--ads=all",
      ],
    );
  });
});
