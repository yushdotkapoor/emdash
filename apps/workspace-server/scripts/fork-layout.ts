import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  channelPointerPath,
  protocolMajor,
  serializeChannelPointer,
} from '@emdash/core/workspace-server';
import { isForkVersion } from './fork-version';
import { artifactChecksumContents, artifactRootName } from './package-helpers';

/** The fork that hosts the daemon. Every `gh` command names it, so `gh` never picks the parent. */
export const FORK_REPOSITORY = 'yushdotkapoor/emdash';

/**
 * The desktop's `installBaseUrl` for fork builds. GitHub serves a release asset at
 * `<base>/<tag>/<file>`, and a tag may contain a slash, so releases tagged `<version>` and
 * `channels/stable` give the installer exactly the paths it requests from upstream's bucket.
 */
export const FORK_BASE_URL = `https://github.com/${FORK_REPOSITORY}/releases/download`;

/** The release that holds the mutable `protocol-<major>.json` pointers. */
export const FORK_POINTER_TAG = 'channels/stable';

export type ForkLayoutInput = {
  version: string;
  protocolVersion: string;
  /** Paths of the packaged `emdash-workspace-server-<version>-<os>-<arch>.tar.gz` archives. */
  artifacts: string[];
  /** Path of `install.sh`. */
  installScript: string;
  outDir: string;
};

/**
 * Writes the directory tree the installer reads, under `outDir`:
 *
 *     <version>/install.sh
 *     <version>/<artifact>
 *     <version>/<artifact>.sha256
 *     channels/stable/protocol-<major>.json
 *
 * Each top-level directory is one GitHub release (its tag is the directory path) and each file is
 * one asset of it. The same tree can be served as it is from any static host. `outDir` is emptied
 * first so it never mixes two builds.
 */
export async function buildForkLayout(input: ForkLayoutInput): Promise<{ files: string[] }> {
  const { version, protocolVersion, artifacts, installScript, outDir } = input;
  if (!isForkVersion(version)) throw new Error(`Version '${version}' is not a fork build`);
  if (artifacts.length === 0) throw new Error('A fork layout needs at least one artifact');
  for (const artifact of artifacts) {
    const name = basename(artifact);
    if (!name.startsWith(`${artifactRootName}-${version}-`) || !name.endsWith('.tar.gz')) {
      throw new Error(`'${name}' is not a workspace-server ${version} archive`);
    }
  }
  // Serialized before anything is written: an invalid protocol version leaves no partial tree.
  const pointer = serializeChannelPointer({ artifactVersion: version, protocolVersion });
  const pointerPath = join(outDir, channelPointerPath('stable', protocolMajor(protocolVersion)));

  await rm(outDir, { recursive: true, force: true });
  const versionDirectory = join(outDir, version);
  await mkdir(versionDirectory, { recursive: true });
  const files: string[] = [];

  const installScriptPath = join(versionDirectory, 'install.sh');
  await copyFile(installScript, installScriptPath);
  files.push(installScriptPath);

  for (const artifact of artifacts) {
    const name = basename(artifact);
    const destination = join(versionDirectory, name);
    await copyFile(artifact, destination);
    const checksum = createHash('sha256')
      .update(await readFile(destination))
      .digest('hex');
    await writeFile(`${destination}.sha256`, artifactChecksumContents(checksum, name));
    files.push(destination, `${destination}.sha256`);
  }

  await mkdir(join(pointerPath, '..'), { recursive: true });
  await writeFile(pointerPath, pointer);
  files.push(pointerPath);
  return { files };
}

/** The URLs a host requests while installing `version` from the fork. */
export function forkReleaseUrls(
  version: string,
  major: number,
  artifactNames: readonly string[],
  baseUrl: string = FORK_BASE_URL
): { pointer: string; installScript: string; artifacts: string[]; checksums: string[] } {
  return {
    pointer: `${baseUrl}/${channelPointerPath('stable', major)}`,
    installScript: `${baseUrl}/${version}/install.sh`,
    artifacts: artifactNames.map((name) => `${baseUrl}/${version}/${name}`),
    checksums: artifactNames.map((name) => `${baseUrl}/${version}/${name}.sha256`),
  };
}

/**
 * The `gh` commands that publish a layout, in the order they must run. The versioned release is
 * created first and never replaced; the pointer moves last, so a host is never told about a
 * version it cannot download yet.
 */
export function forkPublishCommands(options: {
  version: string;
  files: { versioned: readonly string[]; pointer: string };
  pointerReleaseExists: boolean;
  /** The commit the archive was built from. The release tag itself marks the default branch. */
  commit?: string;
}): string[][] {
  const { version, files, pointerReleaseExists, commit } = options;
  if (!isForkVersion(version)) throw new Error(`Version '${version}' is not a fork build`);
  const repository = ['--repo', FORK_REPOSITORY];
  const commands: string[][] = [
    [
      'gh',
      'release',
      'create',
      version,
      ...repository,
      '--title',
      `Workspace server ${version}`,
      '--notes',
      `Fork build of the Emdash workspace server${
        commit === undefined ? '' : ` from commit ${commit}`
      }. Installed by the desktop app from ${FORK_BASE_URL}.`,
      // The repository's "latest" release is left alone; nothing reads it for the daemon.
      '--latest=false',
      ...files.versioned,
    ],
  ];
  if (!pointerReleaseExists) {
    commands.push([
      'gh',
      'release',
      'create',
      FORK_POINTER_TAG,
      ...repository,
      '--title',
      'Workspace server channel pointers',
      '--notes',
      'Holds protocol-<major>.json, which names the workspace-server version the desktop app installs. Updated by publish-fork.ts.',
      '--latest=false',
    ]);
  }
  commands.push([
    'gh',
    'release',
    'upload',
    FORK_POINTER_TAG,
    ...repository,
    files.pointer,
    '--clobber',
  ]);
  return commands;
}
