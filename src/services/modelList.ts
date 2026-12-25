import { invoke } from '@tauri-apps/api/core';
import type { InputItem, OptionDefinition, OptionValue } from '@/types/interface';
import { apiPost } from '@/utils/backendApi';
import { isTauri } from '@/utils/paths';

export type ModelSource = NonNullable<InputItem['model_source']>;
export type ModelListResult =
  | { status: 'ok'; models: string[] }
  | { status: 'http'; code: number }
  | {
      status:
        | 'missingKey'
        | 'address'
        | 'network'
        | 'unauthorized'
        | 'forbidden'
        | 'invalidResponse'
        | 'settings';
    };

export function modelConnection(
  source: ModelSource,
  options: Record<string, OptionDefinition>,
  values: Record<string, OptionValue>,
) {
  function text(name: string, password: boolean) {
    const def = options[name];
    if (def?.type !== 'input' || def.inputs.length !== 1) return '';
    const field = def.inputs[0];
    if ((field.password === true) !== password) return '';
    const saved = values[name];
    return (
      (saved?.type === 'input' ? saved.values[field.name] : undefined) ??
      field.default ??
      ''
    ).trim();
  }
  return {
    baseUrl: text(source.base_url, false).replace(/\/+$/, ''),
    apiKey: text(source.api_key, true),
  };
}

export async function getModelList(field: {
  project: string;
  option: string;
  input: string;
}): Promise<ModelListResult> {
  try {
    // Flush the just-edited fields through normal encrypted, revision-checked config sync.
    // The transports carry field references and a revision, never credentials or a URL.
    const { flushConfig, useAppStore } = await import('@/stores/appStore');
    const { saveConfig, savedRevisionFor } = await import('./configService');
    const config = flushConfig();
    if (!config || !(await saveConfig(useAppStore.getState().dataPath, config, field.project)))
      return { status: 'settings' };
    const revision = savedRevisionFor(config);
    if (!revision) return { status: 'settings' };
    const reference = { ...field, revision };
    if (isTauri()) return await invoke('list_openai_models', { field: reference });
    return await apiPost('/models/list', reference);
  } catch {
    return { status: 'network' };
  }
}
