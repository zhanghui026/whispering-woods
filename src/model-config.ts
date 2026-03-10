import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { getModel, type Model } from "@mariozechner/pi-ai";

interface PiModelDef {
  id: string;
  name: string;
  reasoning: boolean;
  input: string[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
}

interface PiProviderConfig {
  baseUrl: string;
  apiKey: string; // env var name
  api: string;
  models: PiModelDef[];
}

interface PiModelsJson {
  providers: Record<string, PiProviderConfig>;
}

interface PiSettingsJson {
  defaultProvider?: string;
  defaultModel?: string;
}

const PI_DIR = path.join(os.homedir(), ".pi", "agent");

function readJsonFile<T>(filePath: string): T | null {
  try {
    const content = fs.readFileSync(filePath, "utf-8");
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}

export interface ResolvedModel {
  model: Model<any>;
  apiKey: string;
  /** Human-readable description */
  label: string;
}

/**
 * Load model configuration from pi-coding-agent's settings.
 * Reads ~/.pi/agent/settings.json for default provider/model,
 * and ~/.pi/agent/models.json for custom provider definitions.
 */
export function loadPiModel(
  overrideProvider?: string,
  overrideModelId?: string,
): ResolvedModel {
  const settings = readJsonFile<PiSettingsJson>(path.join(PI_DIR, "settings.json"));
  const modelsConfig = readJsonFile<PiModelsJson>(path.join(PI_DIR, "models.json"));

  const providerName = overrideProvider ?? settings?.defaultProvider;
  const modelId = overrideModelId ?? settings?.defaultModel;

  if (!providerName || !modelId) {
    throw new Error(
      "Could not determine model. Set defaultProvider/defaultModel in ~/.pi/agent/settings.json " +
      "or pass --provider and --model.",
    );
  }

  // Check if this is a custom provider defined in models.json
  const customProvider = modelsConfig?.providers?.[providerName];

  if (customProvider) {
    const modelDef = customProvider.models.find((m) => m.id === modelId);
    if (!modelDef) {
      const available = customProvider.models.map((m) => m.id).join(", ");
      throw new Error(
        `Model "${modelId}" not found in provider "${providerName}". Available: ${available}`,
      );
    }

    // Resolve API key from environment variable
    const apiKey = process.env[customProvider.apiKey] ?? "";
    if (!apiKey) {
      throw new Error(
        `API key not found. Set the ${customProvider.apiKey} environment variable.`,
      );
    }

    const model: Model<any> = {
      id: modelDef.id,
      name: modelDef.name,
      api: customProvider.api as any,
      provider: providerName,
      baseUrl: customProvider.baseUrl,
      reasoning: modelDef.reasoning,
      input: modelDef.input as any,
      cost: modelDef.cost,
      contextWindow: modelDef.contextWindow,
      maxTokens: modelDef.maxTokens,
    };

    return {
      model,
      apiKey,
      label: `${providerName}/${modelDef.id} (${modelDef.name})`,
    };
  }

  // Not a custom provider — try pi-ai's built-in getModel
  // This handles anthropic, openai, google, etc.
  try {
    const model = getModel(providerName as any, modelId as any);
    return {
      model,
      apiKey: "", // built-in providers use env vars automatically
      label: `${providerName}/${modelId}`,
    };
  } catch {
    throw new Error(
      `Provider "${providerName}" with model "${modelId}" not found. ` +
      "Check your pi settings or pass --provider and --model.",
    );
  }
}
