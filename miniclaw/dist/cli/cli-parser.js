import path from "node:path";
import { isNumericIdSelector } from "../ad-selector.js";
import { DEFAULT_MANUAL_ACTION_TIMEOUT } from "../auth-types.js";
function resolvePath(value) {
    return path.resolve(value);
}
function readOptionValue(argv, index, option) {
    const current = argv[index] ?? "";
    const equals = current.indexOf("=");
    if (equals !== -1) {
        return { value: current.slice(equals + 1), nextIndex: index };
    }
    const value = argv[index + 1];
    if (value === undefined) {
        throw new Error(`${option} requires an argument`);
    }
    return { value, nextIndex: index + 1 };
}
export function parseArgs(argv) {
    const parsed = {
        command: "help",
        adsSelector: "due",
        adsSelectorExplicit: false,
        adFileOverrides: [],
        configPath: resolvePath("config.yaml"),
        configArg: null,
        logfilePath: resolvePath("miniclaw.log"),
        logfileExplicitlyProvided: false,
        logfileArg: null,
        workspaceMode: null,
        keepOldAds: false,
        saveDraft: false,
        allowLiveBrowser: false,
        manualActionTimeout: DEFAULT_MANUAL_ACTION_TIMEOUT,
        output: "text",
        result: null,
    };
    const commands = [];
    for (let index = 2; index < argv.length; index += 1) {
        const arg = argv[index] ?? "";
        if (arg === "-h" || arg === "--help") {
            parsed.command = "help";
            return parsed;
        }
        if (arg === "--force") {
            parsed.adsSelector = "all";
            parsed.adsSelectorExplicit = true;
            continue;
        }
        if (arg === "--keep-old") {
            parsed.keepOldAds = true;
            continue;
        }
        if (arg === "--save-draft") {
            parsed.saveDraft = true;
            continue;
        }
        if (arg === "--allow-live-browser") {
            parsed.allowLiveBrowser = true;
            continue;
        }
        if (arg.startsWith("--manual-action-timeout")) {
            const option = readOptionValue(argv, index, "--manual-action-timeout");
            const seconds = Number(option.value);
            if (!Number.isInteger(seconds) || seconds < 0 || seconds > 1800) {
                throw new Error(`Invalid --manual-action-timeout '${option.value}'`);
            }
            parsed.manualActionTimeout = seconds;
            index = option.nextIndex;
            continue;
        }
        if (arg.startsWith("--output")) {
            const option = readOptionValue(argv, index, "--output");
            if (option.value !== "json") {
                throw new Error(`Invalid --output '${option.value}'`);
            }
            parsed.output = "json";
            index = option.nextIndex;
            continue;
        }
        if (arg.startsWith("--ads")) {
            const option = readOptionValue(argv, index, "--ads");
            parsed.adsSelector = option.value.trim().toLowerCase();
            parsed.adsSelectorExplicit = true;
            index = option.nextIndex;
            continue;
        }
        if (arg === "--ad-file" || arg.startsWith("--ad-file=")) {
            const option = readOptionValue(argv, index, "--ad-file");
            parsed.adFileOverrides.push(resolvePath(option.value));
            index = option.nextIndex;
            continue;
        }
        if (arg.startsWith("--config")) {
            const option = readOptionValue(argv, index, "--config");
            parsed.configArg = option.value;
            parsed.configPath = resolvePath(option.value);
            index = option.nextIndex;
            continue;
        }
        if (arg.startsWith("--logfile")) {
            const option = readOptionValue(argv, index, "--logfile");
            parsed.logfileArg = option.value;
            parsed.logfileExplicitlyProvided = true;
            parsed.logfilePath = option.value ? resolvePath(option.value) : null;
            index = option.nextIndex;
            continue;
        }
        if (arg.startsWith("--workspace-mode")) {
            const option = readOptionValue(argv, index, "--workspace-mode");
            const mode = option.value.trim().toLowerCase();
            if (mode !== "portable" && mode !== "xdg") {
                throw new Error(`Invalid --workspace-mode '${option.value}'`);
            }
            parsed.workspaceMode = mode;
            index = option.nextIndex;
            continue;
        }
        if (arg.startsWith("-")) {
            throw new Error(`unknown option: ${arg}`);
        }
        commands.push(arg);
    }
    if (commands.length > 1) {
        throw new Error(`More than one command given: ${commands.join(", ")}`);
    }
    parsed.command = commands[0] ?? "help";
    return parsed;
}
export function isValidAdsSelector(selector, validKeywords) {
    return (validKeywords.has(selector) ||
        selector.split(",").every((entry) => validKeywords.has(entry.trim())) ||
        isNumericIdSelector(selector));
}
function selectorError(selector, validValues) {
    return `Invalid --ads selector: "${selector}". Valid values: ${validValues}.`;
}
function saveDraftError(parsed) {
    if (parsed.command !== "publish") {
        return "Invalid --save-draft: supported only for publish.";
    }
    if (parsed.adFileOverrides.length === 0) {
        return "Invalid --save-draft: select the ads explicitly with --ad-file.";
    }
    if (parsed.adsSelectorExplicit) {
        return "Invalid --save-draft: cannot be combined with --ads or --force.";
    }
    return null;
}
export function prepareCommand(parsed) {
    if (parsed.saveDraft) {
        const error = saveDraftError(parsed);
        return {
            command: parsed.command,
            // every --ad-file ad, inactive ones included
            adsSelector: error ? parsed.adsSelector : "all",
            adsSelectorExplicit: parsed.adsSelectorExplicit,
            ok: error === null,
            error,
        };
    }
    let adsSelector = parsed.adsSelector;
    let validKeywords = null;
    let defaultSelector = null;
    let validValues = "";
    switch (parsed.command) {
        case "verify":
        case "update-content-hash":
            adsSelector = "all";
            break;
        case "publish":
            validKeywords = new Set(["all", "new", "due", "changed"]);
            defaultSelector = "due";
            validValues = "comma-separated keywords (all, new, due, changed) or numeric IDs";
            break;
        case "update":
            validKeywords = new Set(["all", "changed"]);
            defaultSelector = "changed";
            validValues = "comma-separated keywords (all, changed) or numeric IDs";
            break;
        case "extend":
            validKeywords = new Set(["all"]);
            defaultSelector = "all";
            validValues = "all or comma-separated numeric IDs";
            break;
        case "download":
            validKeywords = new Set(["all", "new"]);
            defaultSelector = "new";
            validValues = "comma-separated keywords (all, new) or numeric IDs";
            break;
    }
    if (validKeywords !== null && !isValidAdsSelector(adsSelector, validKeywords)) {
        if (parsed.adsSelectorExplicit) {
            return {
                command: parsed.command,
                adsSelector,
                adsSelectorExplicit: parsed.adsSelectorExplicit,
                ok: false,
                error: selectorError(adsSelector, validValues),
            };
        }
        adsSelector = defaultSelector ?? adsSelector;
    }
    return {
        command: parsed.command,
        adsSelector,
        adsSelectorExplicit: parsed.adsSelectorExplicit,
        ok: true,
        error: null,
    };
}
