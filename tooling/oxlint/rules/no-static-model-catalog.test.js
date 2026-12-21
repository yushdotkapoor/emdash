import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const oxlintBin = path.join(
  path.dirname(createRequire(import.meta.url).resolve('oxlint/package.json')),
  'bin/oxlint'
);

test("reports every read of an agent's built-in model list", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'emdash-no-static-model-catalog-'));
  try {
    const configPath = path.join(tempRoot, '.oxlintrc.json');
    const violatingPath = path.join(tempRoot, 'picker.ts');
    const cleanPath = path.join(tempRoot, 'clean.ts');
    await writeFile(
      configPath,
      JSON.stringify({
        plugins: ['typescript'],
        jsPlugins: [path.join(repoRoot, 'tooling/oxlint/index.js')],
        rules: { 'emdash/no-static-model-catalog': 'error' },
      })
    );
    await writeFile(
      violatingPath,
      [
        'declare const agent: any;',
        'declare const capabilities: any;',
        'export const a = agent.capabilities.models;',
        'export const b = agent?.capabilities?.models;',
        'export const c = capabilities.models;',
        'export const { models } = agent.capabilities;',
        '',
      ].join('\n')
    );
    await writeFile(
      cleanPath,
      [
        'declare const agent: any;',
        'declare const store: any;',
        'export const a = store.models;',
        'export const b = agent.capabilities.auth;',
        "export const c = agent.capabilities['models'];",
        'export const { auth } = agent.capabilities;',
        '',
      ].join('\n')
    );

    const violating = await runOxlint(configPath, violatingPath);
    assert.notEqual(violating.code, 0);
    assert.equal(
      violating.output.match(/emdash\(no-static-model-catalog\)/g)?.length,
      4,
      violating.output
    );
    assert.match(violating.output, /useChatModels/);

    const clean = await runOxlint(configPath, cleanPath);
    assert.equal(clean.code, 0, clean.output);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

function runOxlint(config, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [oxlintBin, '--config', config, file], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}
