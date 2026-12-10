import path from "node:path";

import { normalizeDownloadSelector } from "../download-orchestration.js";
import { loadConfigFile } from "../io.js";
import { type Config } from "../model/config-model.js";
import { type LoadedAd, loadSelectedAds } from "../selection.js";
import { type Workspace } from "../workspace.js";
import { type ParsedArgs } from "./cli-types.js";

export interface LoadedSideEffectAds {
  ads: LoadedAd[];
  config: Config;
}

export interface LoadedDownloadCommand {
  config: Config;
  downloadDir: string;
  effectiveSelector: string;
  savedAds: LoadedAd[];
}

// --save-draft takes every --ad-file ad, inactive ones included, but only
// new ads: a draft of an ad with an ID would duplicate it.
export function assertSaveDraftAds(ads: readonly LoadedAd[]): void {
  const withId = ads.filter((loadedAd) => (loadedAd.ad.id ?? null) !== null);
  if (withId.length) {
    throw new Error(
      "Invalid --save-draft selection: only new ads without an ID can be " +
        `saved as drafts; ${withId.map((loadedAd) =>
          `${loadedAd.relativePath} has ID ${loadedAd.ad.id}`).join(", ")}.`,
    );
  }
}

export async function loadSideEffectAds(
  parsed: ParsedArgs,
): Promise<LoadedSideEffectAds> {
  const config = await loadConfigFile(parsed.configPath);
  const ads = await loadSelectedAds({
    configPath: parsed.configPath,
    config,
    selector: parsed.adsSelector,
    adFileOverrides: parsed.adFileOverrides,
    excludeAdsWithId: true,
    ...(parsed.saveDraft ? { ignoreInactive: false } : {}),
  });
  if (parsed.saveDraft) {
    assertSaveDraftAds(ads);
  }
  return { ads, config };
}

export function resolveDownloadDir(
  config: Config,
  configPath: string,
  workspace: Workspace,
): string {
  const trimmedDir = config.download.dir.trim();
  if (trimmedDir === "downloaded-ads") {
    return workspace.downloadDir;
  }
  return path.resolve(path.dirname(configPath), trimmedDir);
}

export async function loadDownloadCommand(
  parsed: ParsedArgs,
  workspace: Workspace,
): Promise<LoadedDownloadCommand> {
  const config = await loadConfigFile(parsed.configPath);
  const effectiveSelector = normalizeDownloadSelector(parsed.adsSelector);
  const savedAds = effectiveSelector === "new"
    ? await loadSelectedAds({
      configPath: parsed.configPath,
      config,
      selector: "all",
      adFileOverrides: parsed.adFileOverrides,
      ignoreInactive: false,
      excludeAdsWithId: false,
    })
    : [];
  return {
    config,
    downloadDir: resolveDownloadDir(config, parsed.configPath, workspace),
    effectiveSelector,
    savedAds,
  };
}
