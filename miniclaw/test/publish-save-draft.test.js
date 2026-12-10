import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

import { run } from "../dist/cli.js";
import { parseArgs, prepareCommand } from "../dist/cli/cli-parser.js";
import { planCommand } from "../dist/cli/cli-planning.js";
import { publishAdForm } from "../dist/publish-form.js";
import { DRAFT_BUTTON_XPATH } from "../dist/publish-form/publish-form-constants.js";
import { saveDraftForm } from "../dist/publish-form/publish-form-submit-flow.js";
import { By } from "../dist/web-primitives.js";
import {
  captureStderr,
  createListingWorkspace,
} from "../test-support/cli-gates-fixture.js";

const FORM_PATH = "/p-anzeige-aufgeben-schritt2.html";

// Fake page: answers the draft page script and the form error script.
function draftController({ afterClick = () => {}, errors = [] } = {}) {
  const clicks = [];
  const page = { path: FORM_PATH, saved: false };
  const controller = {
    async webClick(type, value) {
      clicks.push([type, value]);
      afterClick(page);
    },
    async webExecute(script) {
      if (script.includes("gespeichert")) return { path: page.path, saved: page.saved };
      if (script.includes("aria-invalid")) return errors;
      return "";
    },
    async webSleep() {},
  };
  return { clicks, controller };
}

const options = { confirmationTimeout: 1 };

describe("miniclaw save draft flow", () => {
  it("clicks 'Entwurf speichern' and accepts leaving the form page", async () => {
    const { clicks, controller } = draftController({
      afterClick: (page) => { page.path = "/m-meine-anzeigen.html"; },
    });
    assert.deepEqual(await saveDraftForm(controller, options), {
      path: "/m-meine-anzeigen.html",
    });
    assert.deepEqual(clicks, [[By.XPATH, DRAFT_BUTTON_XPATH]]);
    assert.match(DRAFT_BUTTON_XPATH, /Entwurf speichern/);
  });

  it("accepts a saved-draft text on the form page", async () => {
    const { controller } = draftController({
      afterClick: (page) => { page.saved = true; },
    });
    assert.deepEqual(await saveDraftForm(controller, options), { path: FORM_PATH });
  });

  it("ignores a saved-draft text that was there before the click", async () => {
    const { controller } = draftController();
    controller.webExecute = async (script) =>
      script.includes("gespeichert") ? { path: FORM_PATH, saved: true } : [];
    await assert.rejects(
      saveDraftForm(controller, { confirmationTimeout: 0 }),
      (error) => error.name === "PublishSubmissionUncertainError",
    );
  });

  it("fails on form validation errors", async () => {
    const { controller } = draftController({ errors: ["Titel: Bitte gib einen Titel ein."] });
    await assert.rejects(
      saveDraftForm(controller, options),
      (error) => error.name === "AdFormValidationError",
    );
  });

  it("reports an unconfirmed draft as uncertain, not retryable", async () => {
    const { controller } = draftController();
    await assert.rejects(
      saveDraftForm(controller, { ...options, confirmationTimeout: 0 }),
      (error) => error.name === "PublishSubmissionUncertainError" &&
        error.message.includes(FORM_PATH),
    );
  });

  it("refuses to save a draft of an ad with an ID before opening the form", async () => {
    let opened = false;
    await assert.rejects(
      publishAdForm({ async webOpen() { opened = true; } }, { id: 42 }, {
        adFile: "ad.yaml",
        rootUrl: "https://www.kleinanzeigen.de",
        saveDraft: true,
      }),
      /only for new ads/,
    );
    assert.equal(opened, false);
  });
});

describe("miniclaw publish --save-draft", () => {
  it("requires publish, explicit ad files, and no selector", () => {
    const prepare = (...args) => prepareCommand(parseArgs(["node", "miniclaw", ...args]));
    assert.match(prepare("--save-draft", "publish").error, /--ad-file/);
    assert.match(prepare("--save-draft", "--ad-file=a.yaml", "--ads=new", "publish").error, /--ads/);
    assert.match(prepare("--save-draft", "--ad-file=a.yaml", "update").error, /only for publish/);
    const ok = prepare("--save-draft", "--ad-file=a.yaml", "publish");
    assert.equal(ok.ok, true);
    assert.equal(ok.adsSelector, "all");
  });

  it("plans inactive scoped ads", async () => {
    const { configPath, tmp } = await createListingWorkspace({ active: false });
    const adFile = path.join(tmp, "ads", "listing", "ad.yaml");
    try {
      const plain = await planCommand(parseArgs([
        "node", "miniclaw", `--config=${configPath}`, `--ad-file=${adFile}`, "publish",
      ]));
      assert.equal(plain.selectedCount, 0);
      const draft = await planCommand(parseArgs([
        "node", "miniclaw", `--config=${configPath}`, `--ad-file=${adFile}`,
        "--save-draft", "publish",
      ]));
      assert.equal(draft.selectedCount, 1);
    } finally {
      await fs.rm(tmp, { force: true, recursive: true });
    }
  });

  it("saves inactive scoped ads without publish side effects", async () => {
    const { configPath, tmp } = await createListingWorkspace({ active: false });
    const adFile = path.join(tmp, "ads", "listing", "ad.yaml");
    const before = await fs.readFile(adFile, "utf8");
    const calls = [];
    try {
      const output = await captureStderr(() => run([
        "node", "miniclaw", "--output=json", "--workspace-mode=portable",
        `--config=${configPath}`, `--ad-file=${adFile}`, "--save-draft", "publish",
      ], {
        sideEffects: {
          deleteAd: async () => { calls.push("delete"); },
          fetchPublishedAds: async () => [],
          publishAd: async (context) => { calls.push(`draft:${context.ad.title}`); },
          waitForPublishingResult: async () => { calls.push("wait"); },
        },
      }));
      assert.equal(output.result, 0);
      assert.deepEqual(calls, ["draft:cli gate listing"]);
      assert.deepEqual(JSON.parse(output.stdout[0]), {
        schemaVersion: 1,
        command: "publish",
        status: "succeeded",
        counts: { changed: 1, failed: 0, total: 1 },
        savedDrafts: 1,
      });
      assert.equal(await fs.readFile(adFile, "utf8"), before);
    } finally {
      await fs.rm(tmp, { force: true, recursive: true });
    }
  });

  it("rejects ads that already have an ID", async () => {
    const { configPath, tmp } = await createListingWorkspace({ id: 123 });
    const adFile = path.join(tmp, "ads", "listing", "ad.yaml");
    let published = false;
    try {
      const output = await captureStderr(() => assert.rejects(() => run([
        "node", "miniclaw", "--output=json", "--workspace-mode=portable",
        `--config=${configPath}`, `--ad-file=${adFile}`, "--save-draft", "publish",
      ], {
        sideEffects: {
          fetchPublishedAds: async () => [],
          publishAd: async () => { published = true; },
        },
      }), /has ID 123/));
      assert.equal(published, false);
      const result = JSON.parse(output.stdout[0]);
      assert.equal(result.status, "failed");
      assert.equal(result.diagnostics[0].code, "validation_error");
    } finally {
      await fs.rm(tmp, { force: true, recursive: true });
    }
  });
});
