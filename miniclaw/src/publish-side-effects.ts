/*
 * SPDX-FileCopyrightText: © Sebastian Thomschke and contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * SPDX-ArtifactOfProjectHomePage: https://github.com/Second-Hand-Friends/kleinanzeigen-bot/
 */

import path from "node:path";

import {
  createBrowserSession,
  type BrowserSession,
  type BrowserSessionDriver,
} from "./browser-session.js";
import {
  login as loginToKleinanzeigen,
  type LoginOptions,
} from "./auth.js";
import {
  type DownloadAdHook,
  type ExtractOwnAdsUrlsHook,
  type NavigateToAdPageHook,
} from "./download-orchestration.js";
import { type ExtendAdContext } from "./extend-orchestration.js";
import {
  AdUpdateStrategy,
  applyAutoPriceReduction,
  type Ad,
  type AdLike,
} from "./model/ad-model.js";
import { type Config } from "./model/config-model.js";
import { saveDataFile } from "./io.js";
import {
  type TimingRecorder,
} from "./timing-collector.js";
import {
  publishAdForm,
} from "./publish-form.js";
import {
  checkPublishingResult,
} from "./publish-form/publish-form-submit-flow.js";
import {
  type PublishAdFormOptions,
  type PublishAdFormResult,
  type PublishingFormController,
} from "./publish-form/publish-form-types.js";
import {
  fetchPublishedAds,
  recoverNewPublishedAdId,
  type PublishedAd,
} from "./published-ads.js";
import {
  type CapturePublishError,
  type DeleteAdHook,
  type PublishAttemptContext,
} from "./publish-orchestration.js";
import {
  extractOwnAdUrls,
} from "./publish-side-effects/publish-side-effects-ad-overview.js";
import {
  deletePublishedAd,
} from "./publish-side-effects/publish-side-effects-delete-hook.js";
import {
  downloadAdWithBrowser,
  navigateToDownloadedAdPage,
} from "./publish-side-effects/publish-side-effects-download-hook.js";
import {
  extendPublishedAd,
} from "./publish-side-effects/publish-side-effects-extend-hook.js";
import {
  createLoginDiagnosticsCapture,
  createPublishDiagnosticsCapture,
  createTimingCollector,
} from "./publish-side-effects/publish-side-effects-factory-support.js";
import {
  TimeoutError,
  WebController,
  type WebPage,
} from "./web-primitives.js";

export type BrowserPublishController = PublishingFormController & Pick<
  WebController,
  "webAwait" | "webRequest" | "webText"
> & {
  readonly page?: { url?: string };
};

export type BrowserPublishFormOptions = Pick<
  PublishAdFormOptions,
  | "autoRestart"
  | "captchaDetectionTimeout"
  | "confirmationTimeout"
  | "dismissConsentBanner"
  | "imageUploadTimeout"
  | "onManualCaptcha"
  | "onPaymentForm"
  | "quickDomTimeout"
  | "restartDelaySeconds"
  | "scrollPageDown"
  | "waitForConfirmation"
  | "waitForImageUpload"
>;

export interface BrowserPublishUpdateSideEffects {
  captureError?: CapturePublishError;
  close(): Promise<void>;
  deleteAd: DeleteAdHook;
  downloadAd: DownloadAdHook;
  extendAd(context: ExtendAdContext): Promise<boolean>;
  extractOwnAdsUrls: ExtractOwnAdsUrlsHook;
  fetchPublishedAds(): Promise<PublishedAd[]>;
  navigateToAdPage: NavigateToAdPageHook;
  publishAd(context: PublishAttemptContext): Promise<void>;
  updateAd(context: PublishAttemptContext): Promise<void>;
  waitForPublishingResult(): Promise<void>;
}

export interface CreateBrowserPublishUpdateSideEffectsOptions
  extends BrowserPublishFormOptions {
  allowLiveBrowser?: boolean;
  command?: string;
  configPath?: string;
  controller?: BrowserPublishController;
  diagnosticsDir?: string;
  driver?: BrowserSessionDriver;
  loginBeforeCommands?: boolean;
  loginOptions?: Omit<LoginOptions, "rootUrl">;
  logFilePath?: string | null;
  now?: () => Date;
  publishingResultTimeout?: number;
  paginationInitialTimeout?: number;
  paginationFollowUpTimeout?: number;
  rootUrl?: string;
  saveAdConfig?: (
    adFile: string,
    adConfig: Record<string, unknown>,
  ) => Promise<void>;
  // publishAd stores a site draft instead of publishing
  saveDraft?: boolean;
  session?: BrowserSession;
  sessionTimeout?: number;
  strictPublishedAds?: boolean;
  timingCollector?: TimingRecorder & { flush?: () => string | null };
  webControllerOptions?: ConstructorParameters<typeof WebController>[1];
  workspaceBrowserProfileDir?: string | null;
  publishAdFormImpl?: (
    controller: PublishingFormController,
    ad: Ad,
    options: PublishAdFormOptions,
  ) => Promise<PublishAdFormResult>;
}

async function waitForPublishingResult(
  controller: BrowserPublishController,
  timeout: number,
): Promise<void> {
  const deadline = Date.now() + timeout * 1000;
  do {
    if (await checkPublishingResult(controller)) {
      return;
    }
    await controller.webSleep(500, 800);
  } while (Date.now() < deadline);
  throw new TimeoutError("Publishing result was not confirmed");
}

async function runPublishForm(
  controller: BrowserPublishController,
  context: PublishAttemptContext,
  mode: AdUpdateStrategy,
  {
    formOptions,
    now,
    publishAdFormImpl,
    rootUrl,
    saveAdConfig,
    saveDraft = false,
  }: {
    formOptions: BrowserPublishFormOptions;
    now: () => Date;
    publishAdFormImpl: CreateBrowserPublishUpdateSideEffectsOptions["publishAdFormImpl"];
    rootUrl: string;
    saveAdConfig: CreateBrowserPublishUpdateSideEffectsOptions["saveAdConfig"];
    saveDraft?: boolean;
  },
): Promise<void> {
  if (saveDraft) {
    const result = await (publishAdFormImpl ?? publishAdForm)(
      controller,
      context.ad,
      {
        ...formOptions,
        adFile: context.adFile,
        mode,
        now,
        rootUrl,
        saveDraft: true,
      },
    );
    console.error(
      `Draft saved for ${context.relativePath}; ` +
        `final page path: ${result.draft?.path || "unknown"}`,
    );
    return;
  }
  applyAutoPriceReduction(context.ad as unknown as AdLike, {
    mode,
    now: now(),
  });
  // Snapshot the published IDs, so a success page without an ID can be
  // resolved to the one new ad afterwards.
  const fetchStrict = () => fetchPublishedAds(
    (url) => controller.webRequest(url),
    { rootUrl, strict: true },
  );
  let knownIds: Set<number> | null = null;
  if (mode === AdUpdateStrategy.Replace) {
    try {
      knownIds = new Set((await fetchStrict()).map((ad) => Number(ad.id)));
    } catch {
      knownIds = null;
    }
  }
  await (publishAdFormImpl ?? publishAdForm)(
    controller,
    context.ad,
    {
      ...formOptions,
      adConfig: context.raw as Record<string, unknown>,
      adFile: context.adFile,
      mode,
      now,
      recoverIdlessAdId: async () => knownIds === null
        ? null
        : recoverNewPublishedAdId(fetchStrict, {
          knownIds,
          sleep: (ms) => controller.webSleep(ms, ms),
          title: context.ad.title,
        }),
      rootUrl,
      saveAdConfig,
    },
  );
}

export async function createBrowserPublishUpdateSideEffects(
  config: Config,
  {
    allowLiveBrowser = false,
    command = "browser",
    configPath,
    controller,
    diagnosticsDir,
    driver,
    loginBeforeCommands = true,
    loginOptions,
    logFilePath,
    now = () => new Date(),
    publishingResultTimeout,
    paginationFollowUpTimeout,
    paginationInitialTimeout,
    rootUrl = "https://www.kleinanzeigen.de",
    saveAdConfig = saveDataFile,
    saveDraft = false,
    session,
    sessionTimeout,
    strictPublishedAds = false,
    timingCollector,
    webControllerOptions,
    workspaceBrowserProfileDir = null,
    publishAdFormImpl,
    ...formOptions
  }: CreateBrowserPublishUpdateSideEffectsOptions = {},
): Promise<BrowserPublishUpdateSideEffects> {
  const timeouts = config.timeouts;
  const resolvedFormOptions: BrowserPublishFormOptions = {
    ...formOptions,
    captchaDetectionTimeout:
      formOptions.captchaDetectionTimeout ??
      timeouts.resolve("captchaDetection"),
    confirmationTimeout:
      formOptions.confirmationTimeout ??
      timeouts.resolve("publishingConfirmation"),
    imageUploadTimeout:
      formOptions.imageUploadTimeout ?? timeouts.resolve("imageUpload"),
    quickDomTimeout:
      formOptions.quickDomTimeout ?? timeouts.resolve("quickDom"),
  };
  const resolvedPaginationFollowUpTimeout =
    paginationFollowUpTimeout ?? timeouts.resolve("paginationFollowUp");
  const resolvedPaginationInitialTimeout =
    paginationInitialTimeout ?? timeouts.resolve("paginationInitial");
  const resolvedPublishingResultTimeout =
    publishingResultTimeout ?? timeouts.resolve("publishingResult");
  const resolvedSessionTimeout =
    sessionTimeout ?? timeouts.resolve("chromeRemoteDebugging");
  const activeTimingCollector = timingCollector ?? createTimingCollector(
    config,
    {
      command,
      configPath,
      diagnosticsDir,
      now,
    },
  );
  const resolvedWebControllerOptions = {
    ...webControllerOptions,
    defaultTimeout:
      webControllerOptions?.defaultTimeout ?? timeouts.resolve("default"),
    timeoutConfig: webControllerOptions?.timeoutConfig ?? timeouts,
    timingCollector:
      webControllerOptions?.timingCollector ?? activeTimingCollector,
  };

  const activeSession = session ?? (
    controller
      ? null
      : await createBrowserSession(config, {
        allowLiveBrowser,
        cwd: configPath ? path.dirname(configPath) : undefined,
        defaultUserDataDir: workspaceBrowserProfileDir,
        driver,
        timeout: resolvedSessionTimeout,
      })
  );
  const activeController = controller ??
    new WebController(
      activeSession!.page as unknown as WebPage,
      resolvedWebControllerOptions,
    );
  const loginDiagnostics = createLoginDiagnosticsCapture(config, {
    configPath,
    controller: activeController,
    diagnosticsDir,
    logFilePath,
    now,
  });
  const publishDiagnostics = createPublishDiagnosticsCapture(config, {
    configPath,
    controller: activeController,
    diagnosticsDir,
    logFilePath,
    now,
  });

  try {
    if (loginBeforeCommands) {
      await loginToKleinanzeigen(activeController, config.login, {
        captchaDetectionTimeout: resolvedFormOptions.captchaDetectionTimeout,
        emailVerificationTimeout: timeouts.resolve("emailVerification"),
        loginDetectionTimeout: timeouts.resolve("loginDetection"),
        onManualCaptcha: resolvedFormOptions.onManualCaptcha,
        pageLoadTimeout: timeouts.resolve("pageLoad"),
        quickDomTimeout: resolvedFormOptions.quickDomTimeout,
        rootUrl,
        smsVerificationTimeout: timeouts.resolve("smsVerification"),
        ...loginOptions,
        captureDiagnostics: loginOptions?.captureDiagnostics ?? loginDiagnostics,
      });
    }
  } catch (error) {
    activeTimingCollector?.flush?.();
    if (activeSession) {
      try {
        await activeSession.close();
      } catch {
        // Preserve the login failure; cleanup is best-effort here.
      }
    }
    throw error;
  }

  return {
    captureError: publishDiagnostics,
    close: async () => {
      activeTimingCollector?.flush?.();
      if (activeSession) {
        await activeSession.close();
      }
    },
    deleteAd: (context) => deletePublishedAd(
      activeController,
      rootUrl,
      context,
    ),
    downloadAd: (context) => downloadAdWithBrowser(
      config,
      activeController,
      context,
    ),
    extendAd: (context) => extendPublishedAd(
      activeController,
      rootUrl,
      context,
      {
        confirmationTimeout: resolvedFormOptions.confirmationTimeout,
        paginationFollowUpTimeout: resolvedPaginationFollowUpTimeout,
        paginationInitialTimeout: resolvedPaginationInitialTimeout,
        quickDomTimeout: resolvedFormOptions.quickDomTimeout,
      },
    ),
    extractOwnAdsUrls: () => extractOwnAdUrls(
      activeController,
      rootUrl,
      {
        paginationFollowUpTimeout: resolvedPaginationFollowUpTimeout,
        paginationInitialTimeout: resolvedPaginationInitialTimeout,
      },
    ),
    fetchPublishedAds: () => fetchPublishedAds(
      (url) => activeController.webRequest(url),
      { rootUrl, strict: strictPublishedAds },
    ),
    navigateToAdPage: (context) => navigateToDownloadedAdPage(
      activeController,
      rootUrl,
      context,
    ),
    publishAd: (context) => runPublishForm(
      activeController,
      context,
      AdUpdateStrategy.Replace,
      {
        formOptions: resolvedFormOptions,
        now,
        publishAdFormImpl,
        rootUrl,
        saveAdConfig,
        saveDraft,
      },
    ),
    updateAd: (context) => runPublishForm(
      activeController,
      context,
      AdUpdateStrategy.Modify,
      {
        formOptions: resolvedFormOptions,
        now,
        publishAdFormImpl,
        rootUrl,
        saveAdConfig,
      },
    ),
    waitForPublishingResult: () => waitForPublishingResult(
      activeController,
      resolvedPublishingResultTimeout,
    ),
  };
}
