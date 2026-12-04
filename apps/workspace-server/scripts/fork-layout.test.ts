import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import {
  parseChannelPointer,
  PROTOCOL_VERSION,
  protocolMajor,
} from '@emdash/core/workspace-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildForkLayout,
  FORK_BASE_URL,
  FORK_POINTER_TAG,
  FORK_REPOSITORY,
  forkPublishCommands,
  forkReleaseUrls,
} from './fork-layout';
import { parseArtifactChecksum } from './upload-helpers';

const version = '0.1.19-fork.1';
const archiveName = `emdash-workspace-server-${version}-linux-x64.tar.gz`;

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

describe('buildForkLayout', () => {
  let directory: string;
  let archivePath: string;
  let installScript: string;
  let outDir: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'emdash-fork-layout-'));
    archivePath = join(directory, archiveName);
    installScript = join(directory, 'install.sh');
    outDir = join(directory, 'out');
    await writeFile(archivePath, 'not really a tarball');
    await writeFile(installScript, '#!/bin/sh\nexit 0\n');
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('writes the installer, each artifact with its checksum, and the stable pointer', async () => {
    const result = await buildForkLayout({
      version,
      protocolVersion: PROTOCOL_VERSION,
      artifacts: [archivePath],
      installScript,
      outDir,
    });

    const expected = [
      `${version}/${archiveName}`,
      `${version}/${archiveName}.sha256`,
      `${version}/install.sh`,
      `channels/stable/protocol-${protocolMajor()}.json`,
    ];
    expect(await listFiles(outDir)).toEqual(expected.sort());
    expect(result.files.sort()).toEqual(expected.map((file) => join(outDir, file)).sort());
  });

  it('writes a pointer the desktop installer accepts', async () => {
    await buildForkLayout({
      version,
      protocolVersion: PROTOCOL_VERSION,
      artifacts: [archivePath],
      installScript,
      outDir,
    });

    const text = await readFile(
      join(outDir, `channels/stable/protocol-${protocolMajor()}.json`),
      'utf8'
    );
    expect(parseChannelPointer(text, protocolMajor())).toEqual({
      success: true,
      data: { artifactVersion: version, protocolVersion: PROTOCOL_VERSION },
    });
  });

  it('writes a checksum that matches the copied artifact', async () => {
    await buildForkLayout({
      version,
      protocolVersion: PROTOCOL_VERSION,
      artifacts: [archivePath],
      installScript,
      outDir,
    });

    const copied = await readFile(join(outDir, version, archiveName));
    const sidecar = await readFile(join(outDir, version, `${archiveName}.sha256`), 'utf8');
    expect(parseArtifactChecksum(sidecar, archiveName)).toBe(
      createHash('sha256').update(copied).digest('hex')
    );
    expect(copied.equals(await readFile(archivePath))).toBe(true);
  });

  it('copies the installer unchanged', async () => {
    const real = resolve(__dirname, '../install.sh');
    await buildForkLayout({
      version,
      protocolVersion: PROTOCOL_VERSION,
      artifacts: [archivePath],
      installScript: real,
      outDir,
    });

    expect(await readFile(join(outDir, version, 'install.sh'), 'utf8')).toBe(
      await readFile(real, 'utf8')
    );
  });

  it('replaces what an earlier run left in the output directory', async () => {
    const input = {
      protocolVersion: PROTOCOL_VERSION,
      artifacts: [archivePath],
      installScript,
      outDir,
    };
    await buildForkLayout({ ...input, version });
    const nextArchive = join(directory, 'emdash-workspace-server-0.1.19-fork.2-linux-x64.tar.gz');
    await writeFile(nextArchive, 'second build');
    await buildForkLayout({ ...input, version: '0.1.19-fork.2', artifacts: [nextArchive] });

    expect((await listFiles(outDir)).some((file) => file.startsWith(`${version}/`))).toBe(false);
  });

  it('rejects an artifact that was built for another version', async () => {
    await expect(
      buildForkLayout({
        version: '0.1.19-fork.2',
        protocolVersion: PROTOCOL_VERSION,
        artifacts: [archivePath],
        installScript,
        outDir,
      })
    ).rejects.toThrow(/is not a workspace-server 0\.1\.19-fork\.2 archive/);
  });

  it('rejects a version that is not a fork build and an empty artifact list', async () => {
    const input = { protocolVersion: PROTOCOL_VERSION, installScript, outDir };
    await expect(
      buildForkLayout({ ...input, version: '0.1.19', artifacts: [archivePath] })
    ).rejects.toThrow(/not a fork build/);
    await expect(buildForkLayout({ ...input, version, artifacts: [] })).rejects.toThrow(
      /at least one artifact/
    );
  });
});

describe('fork release addresses', () => {
  it('serves the desktop default from the fork, not from upstream', () => {
    expect(FORK_BASE_URL).toBe('https://github.com/yushdotkapoor/emdash/releases/download');
    expect(FORK_BASE_URL).toBe(`https://github.com/${FORK_REPOSITORY}/releases/download`);
  });

  it('matches the constant the desktop uses as its default', () => {
    // The desktop cannot import from this package's scripts, so it carries its own copy.
    const desktop = readFileSyncUtf8(
      '../../emdash-desktop/src/core/services/hosts/node/fork-install-base-url.ts'
    );
    expect(desktop).toContain(`'${FORK_BASE_URL}'`);
  });

  it('names the URLs the installer will request', () => {
    expect(forkReleaseUrls(version, 13, [archiveName])).toEqual({
      pointer: `${FORK_BASE_URL}/channels/stable/protocol-13.json`,
      installScript: `${FORK_BASE_URL}/${version}/install.sh`,
      artifacts: [`${FORK_BASE_URL}/${version}/${archiveName}`],
      checksums: [`${FORK_BASE_URL}/${version}/${archiveName}.sha256`],
    });
  });
});

describe('forkPublishCommands', () => {
  const files = {
    versioned: [
      `/out/${version}/install.sh`,
      `/out/${version}/${archiveName}`,
      `/out/${version}/${archiveName}.sha256`,
    ],
    pointer: '/out/channels/stable/protocol-13.json',
  };

  it('creates the immutable version release before it moves the pointer', () => {
    const commands = forkPublishCommands({ version, files, pointerReleaseExists: true });

    expect(commands.map((command) => command.slice(0, 3))).toEqual([
      ['gh', 'release', 'create'],
      ['gh', 'release', 'upload'],
    ]);
    expect(commands[0]).toEqual(expect.arrayContaining([version, ...files.versioned]));
    expect(commands[1]).toEqual(
      expect.arrayContaining([FORK_POINTER_TAG, files.pointer, '--clobber'])
    );
  });

  it('creates the pointer release on first use', () => {
    const commands = forkPublishCommands({ version, files, pointerReleaseExists: false });

    expect(commands.map((command) => command.slice(0, 4))).toEqual([
      ['gh', 'release', 'create', version],
      ['gh', 'release', 'create', FORK_POINTER_TAG],
      ['gh', 'release', 'upload', FORK_POINTER_TAG],
    ]);
  });

  it('names the fork in every command so gh never falls back to the upstream repository', () => {
    for (const exists of [true, false]) {
      for (const command of forkPublishCommands({ version, files, pointerReleaseExists: exists })) {
        const index = command.indexOf('--repo');
        expect(index).toBeGreaterThan(0);
        expect(command[index + 1]).toBe(FORK_REPOSITORY);
      }
    }
  });

  it('records the built commit in the release notes when it is known', () => {
    const [create] = forkPublishCommands({
      version,
      files,
      pointerReleaseExists: true,
      commit: 'abc1234',
    });
    expect(create?.[create.indexOf('--notes') + 1]).toContain('from commit abc1234');
  });

  it('never replaces a published version and keeps the pointer out of "latest"', () => {
    const commands = forkPublishCommands({ version, files, pointerReleaseExists: false });
    expect(commands[0]).not.toContain('--clobber');
    expect(commands[1]).toContain('--latest=false');
  });
});

function readFileSyncUtf8(path: string): string {
  return readFileSync(resolve(__dirname, path), 'utf8');
}
