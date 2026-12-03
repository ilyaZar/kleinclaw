import { runDeleteAdsBatch } from "../delete-orchestration.js";
import { runDownloadAdsBatch } from "../download-orchestration.js";
import { runExtendAdsBatch } from "../extend-orchestration.js";
import { saveDataFile } from "../io.js";
import { isNumericIdSelector } from "../ad-selector.js";
import {
  type PublishedAdState,
  runPublishAdsBatch,
  runUpdateAdsBatch,
} from "../publish-orchestration.js";
import { ensureDirectory, type Workspace } from "../workspace.js";
import {
  deleteDoneMessage,
  downloadDoneMessage,
  extendDoneMessage,
  noAdsMessage,
  saveDraftDoneMessage,
  setCountResult,
  sideEffectDoneMessage,
} from "./cli-messages.js";
import {
  loadDownloadCommand,
  loadSideEffectAds,
  type LoadedSideEffectAds,
} from "./cli-loaders.js";
import {
  type Command,
  type ParsedArgs,
  type SideEffectCommandContext,
  type SideEffectHandlers,
} from "./cli-types.js";

interface LoadedInjectedSideEffectContext extends LoadedSideEffectAds {
  publishedAds: readonly PublishedAdState[];
}

async function loadInjectedSideEffectContext(
  parsed: ParsedArgs,
  sideEffects: SideEffectHandlers,
  loaded?: LoadedSideEffectAds,
): Promise<LoadedInjectedSideEffectContext | null> {
  const { ads, config } = loaded ?? await loadSideEffectAds(parsed);
  if (!ads.length) {
    setCountResult(
      parsed,
      0,
      0,
      0,
      noAdsMessage(parsed.command) ?? "DONE: No ads found.",
    );
    return null;
  }

  const context: SideEffectCommandContext = { ads, config, parsed };
  const publishedAds = await sideEffects.fetchPublishedAds!(context);
  return { ads, config, publishedAds };
}

function hasSideEffectHandlers(
  sideEffects: SideEffectHandlers | undefined,
  names: readonly (keyof SideEffectHandlers)[],
): boolean {
  return names.every((name) => !!sideEffects?.[name]);
}

export function hasInjectedPublishUpdateHandlers(
  command: Command | string,
  sideEffects: SideEffectHandlers | undefined,
): boolean {
  if (!hasSideEffectHandlers(sideEffects, ["fetchPublishedAds"])) {
    return false;
  }
  if (command === "publish") {
    return !!sideEffects?.publishAd;
  }
  if (command === "update") {
    return !!sideEffects?.updateAd;
  }
  return false;
}

export async function runInjectedPublishUpdateCommand(
  parsed: ParsedArgs,
  sideEffects: SideEffectHandlers,
  loaded?: LoadedSideEffectAds,
): Promise<number> {
  const loadedContext = await loadInjectedSideEffectContext(
    parsed,
    sideEffects,
    loaded,
  );
  if (!loadedContext) {
    return 0;
  }
  const { ads, config, publishedAds } = loadedContext;

  const saveDraft = parsed.command === "publish" && parsed.saveDraft;
  const commonOptions = {
    captureError: sideEffects.captureError,
    publishedAds,
    sleep: sideEffects.sleep,
    // a draft is not published, so there is no result to wait for
    waitForPublishingResult: saveDraft
      ? undefined
      : sideEffects.waitForPublishingResult,
  };
  const result = parsed.command === "publish"
    ? await runPublishAdsBatch(ads, {
      ...commonOptions,
      // a draft never replaces or deletes published ads
      deleteAd: saveDraft ? undefined : sideEffects.deleteAd,
      deleteOldAds: config.publishing.deleteOldAds,
      deleteOldAdsByTitle: config.publishing.deleteOldAdsByTitle,
      keepOldAds: saveDraft || parsed.keepOldAds,
      publishAd: sideEffects.publishAd!,
    })
    : await runUpdateAdsBatch(ads, {
      ...commonOptions,
      publishAd: sideEffects.updateAd!,
    });

  setCountResult(
    parsed,
    result.succeeded,
    result.failed,
    result.succeeded + result.failed,
    saveDraft
      ? saveDraftDoneMessage(result.succeeded, result.failed)
      : sideEffectDoneMessage(
        parsed.command,
        result.succeeded,
        result.failed,
      ),
  );
  if (saveDraft && parsed.result) {
    parsed.result.savedDrafts = result.succeeded;
  }
  return 0;
}

export function hasInjectedDeleteHandlers(
  command: Command | string,
  sideEffects: SideEffectHandlers | undefined,
): boolean {
  return command === "delete" &&
    hasSideEffectHandlers(sideEffects, ["fetchPublishedAds", "deleteAd"]);
}

export async function runInjectedDeleteCommand(
  parsed: ParsedArgs,
  sideEffects: SideEffectHandlers,
  loaded?: LoadedSideEffectAds,
): Promise<number> {
  const loadedContext = await loadInjectedSideEffectContext(
    parsed,
    sideEffects,
    loaded,
  );
  if (!loadedContext) {
    return 0;
  }
  const { ads, config, publishedAds } = loadedContext;

  const result = await runDeleteAdsBatch(ads, {
    afterDelete: config.deleting.afterDelete,
    deleteAd: sideEffects.deleteAd!,
    deleteOldAdsByTitle: config.publishing.deleteOldAdsByTitle,
    publishedAds,
    saveAdConfig: saveDataFile,
  });

  const failed = Math.max(result.processed - result.deleted, 0);
  setCountResult(
    parsed,
    result.deleted,
    failed,
    result.processed,
    deleteDoneMessage(result.deleted, result.processed),
  );
  return 0;
}

export function hasInjectedExtendHandlers(
  command: Command | string,
  sideEffects: SideEffectHandlers | undefined,
): boolean {
  return command === "extend" &&
    hasSideEffectHandlers(sideEffects, ["fetchPublishedAds", "extendAd"]);
}

export async function runInjectedExtendCommand(
  parsed: ParsedArgs,
  sideEffects: SideEffectHandlers,
  loaded?: LoadedSideEffectAds,
): Promise<number> {
  const loadedContext = await loadInjectedSideEffectContext(
    parsed,
    sideEffects,
    loaded,
  );
  if (!loadedContext) {
    return 0;
  }
  const { ads, publishedAds } = loadedContext;

  const result = await runExtendAdsBatch(ads, {
    extendAd: sideEffects.extendAd!,
    publishedAds,
    saveAdConfig: saveDataFile,
  });

  const failed = Math.max(result.attempted - result.extended, 0);
  setCountResult(
    parsed,
    result.extended,
    failed,
    result.attempted,
    extendDoneMessage(result.extended, result.attempted),
  );
  return 0;
}

export function hasInjectedDownloadHandlers(
  command: Command | string,
  sideEffects: SideEffectHandlers | undefined,
): boolean {
  return command === "download" &&
    hasSideEffectHandlers(sideEffects, [
      "downloadAd",
      "extractOwnAdsUrls",
      "fetchPublishedAds",
      "navigateToAdPage",
    ]);
}

export async function runInjectedDownloadCommand(
  parsed: ParsedArgs,
  sideEffects: SideEffectHandlers,
  workspace: Workspace,
): Promise<number> {
  const { config, downloadDir, effectiveSelector, savedAds } =
    await loadDownloadCommand(parsed, workspace);
  await ensureDirectory(downloadDir, "downloaded ads directory");

  const strictPublishedAds = isNumericIdSelector(effectiveSelector);
  const context: SideEffectCommandContext = {
    ads: savedAds,
    config,
    parsed,
    strictPublishedAds,
  };
  const publishedAds = await sideEffects.fetchPublishedAds!(context);
  const result = await runDownloadAdsBatch({
    downloadAd: sideEffects.downloadAd!,
    downloadDir,
    extractOwnAdsUrls: sideEffects.extractOwnAdsUrls!,
    navigateToAdPage: sideEffects.navigateToAdPage!,
    publishedAds,
    savedAds,
    selector: effectiveSelector,
  });

  const failed = Math.max(result.targetCount - result.downloaded, 0);
  setCountResult(
    parsed,
    result.downloaded,
    failed,
    result.targetCount,
    downloadDoneMessage(
      result.selector,
      result.downloaded,
      result.targetCount,
    ),
  );
  return 0;
}
