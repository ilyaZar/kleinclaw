import { normalizeOptionalString, normalizeWorkspaceMode } from "./input.js";
import { manualActionTimeoutSeconds, OPERATIONS } from "./miniclaw-runtime.js";
function normalizeSelector(value, allowed, fallback) {
    const selector = normalizeOptionalString(value) ?? fallback;
    if (selector && !allowed.includes(selector)) {
        throw new Error(`selector must be one of: ${allowed.join(", ")}`);
    }
    return selector;
}
function normalizeSelectorList(value, allowed) {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        throw new Error("selectors must be an array");
    }
    const selectors = value.map((entry) => String(entry).trim()).filter(Boolean);
    if (selectors.length === 0) {
        throw new Error("selectors must not be empty");
    }
    for (const selector of selectors) {
        if (!allowed.includes(selector)) {
            throw new Error(`selectors must contain only: ${allowed.join(", ")}`);
        }
    }
    return [...new Set(selectors)];
}
export function normalizeAdIds(value) {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        throw new Error("adIds must be an array");
    }
    const ids = value.map((entry) => String(entry).trim()).filter(Boolean);
    if (ids.length === 0) {
        throw new Error("adIds must not be empty");
    }
    for (const id of ids) {
        if (!/^\d+$/.test(id)) {
            throw new Error("adIds may contain only numeric ad IDs");
        }
    }
    return ids;
}
export function normalizeStringArray(value, name, { maxItems = 20 } = {}) {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        throw new Error(`${name} must be an array`);
    }
    const values = value.map((entry) => String(entry).trim()).filter(Boolean);
    if (values.length === 0) {
        throw new Error(`${name} must not be empty`);
    }
    if (values.length > maxItems) {
        throw new Error(`${name} must contain at most ${maxItems} entries`);
    }
    return [...new Set(values)];
}
export function normalizeBoolean(value, name) {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "boolean") {
        throw new Error(`${name} must be a boolean`);
    }
    return value;
}
export function requireConfirmed(operation, params) {
    if (OPERATIONS[operation]?.sideEffect && params.confirm !== true) {
        throw new Error("confirm must be true for this account-changing operation");
    }
}
export function buildKleinanzeigenArgs(operation, params = {}, config = {}) {
    const spec = OPERATIONS[operation];
    if (!spec) {
        throw new Error(`unsupported operation: ${operation}`);
    }
    requireConfirmed(operation, params);
    const args = [];
    const configPath = normalizeOptionalString(config.configPath);
    const workspaceMode = normalizeWorkspaceMode(config.workspaceMode);
    if (!configPath) {
        throw new Error("plugin config must set configPath or workingDirectory");
    }
    args.push(`--config=${configPath}`);
    args.push("--logfile=");
    args.push(`--workspace-mode=${workspaceMode}`);
    args.push("--output=json");
    for (const adFileOverride of normalizeStringArray(config.adFileOverrides, "adFileOverrides", { maxItems: 50 })) {
        args.push(`--ad-file=${adFileOverride}`);
    }
    if (spec.sideEffect) {
        args.push("--allow-live-browser");
        args.push(`--manual-action-timeout=${manualActionTimeoutSeconds(config)}`);
    }
    args.push(operation);
    if (["verify", "diagnose"].includes(operation)) {
        return args;
    }
    const saveDraft = operation === "publish" &&
        normalizeBoolean(params.saveDraft, "saveDraft") === true;
    if (saveDraft) {
        if (params.adIds !== undefined ||
            params.selector !== undefined ||
            params.selectors !== undefined ||
            params.keepOld !== undefined) {
            throw new Error("saveDraft cannot be combined with adIds, selector, selectors, or keepOld");
        }
        if (!Array.isArray(config.adFileOverrides) || config.adFileOverrides.length === 0) {
            throw new Error("saveDraft requires adConfigPaths or adDirectories");
        }
        args.push("--save-draft");
        return args;
    }
    const adIds = normalizeAdIds(params.adIds);
    if (adIds && (params.selector !== undefined || params.selectors !== undefined)) {
        throw new Error("adIds cannot be combined with selectors");
    }
    if (spec.requiresIds && !adIds) {
        throw new Error("adIds are required for delete");
    }
    const selectorByOperation = {
        publish: ["due", "new", "changed", "all"],
        update: ["changed", "all"],
        download: ["new", "all"],
        extend: ["all"],
    };
    const allowedSelectors = selectorByOperation[operation];
    if (params.selector !== undefined && params.selectors !== undefined) {
        throw new Error("selector and selectors cannot be combined");
    }
    const ads = adIds?.join(",") ??
        (allowedSelectors
            ? (operation === "publish" && params.selectors !== undefined
                ? normalizeSelectorList(params.selectors, allowedSelectors)?.join(",")
                : normalizeSelector(params.selector, allowedSelectors, spec.defaultSelector))
            : undefined);
    if (ads) {
        args.push(`--ads=${ads}`);
    }
    if (operation === "publish" && params.keepOld === true) {
        args.push("--keep-old");
    }
    return args;
}
