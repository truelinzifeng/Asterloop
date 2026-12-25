import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { modelConnection, type ModelSource } from '../src/services/modelList';
import type { OptionDefinition, OptionValue } from '../src/types/interface';
import { encryptPasswordOptionValues } from '../src/utils/passwordOptionValues';

const source: ModelSource = { type: 'openai_models', base_url: 'Service', api_key: 'Credential' };
const options: Record<string, OptionDefinition> = {
  Service: { type: 'input', inputs: [{ name: 'host', default: 'https://example.test/v1/' }] },
  Credential: { type: 'input', inputs: [{ name: 'password', password: true }] },
};

test('a model source resolves the named inputs and current values for this project', () => {
  const marker = randomUUID();
  const values: Record<string, OptionValue> = {
    Credential: { type: 'input', values: { password: marker } },
    Service: { type: 'input', values: { host: ' https://another.test/api/ ' } },
  };
  assert.deepEqual(modelConnection(source, options, {}), {
    baseUrl: 'https://example.test/v1',
    apiKey: '',
  });
  const connection = modelConnection(source, options, values);
  assert.equal(connection.baseUrl, 'https://another.test/api');
  assert.ok(connection.apiKey === marker);
  const stored = encryptPasswordOptionValues(values, options, 'Demo');
  assert.ok(!JSON.stringify(stored).includes(marker));
});

test('ordinary text, ambiguous inputs and a missing reference cannot supply a password', () => {
  const value: Record<string, OptionValue> = {
    Credential: { type: 'input', values: { password: randomUUID() } },
  };
  const plain: OptionDefinition = { type: 'input', inputs: [{ name: 'password' }] };
  const multi: OptionDefinition = {
    type: 'input',
    inputs: [{ name: 'x' }, { name: 'password', password: true }],
  };
  for (const defs of [
    { Service: options.Service },
    { ...options, Credential: plain },
    { ...options, Credential: multi },
  ]) {
    assert.equal(
      modelConnection(source, defs as Record<string, OptionDefinition>, value).apiKey,
      '',
    );
  }
});
