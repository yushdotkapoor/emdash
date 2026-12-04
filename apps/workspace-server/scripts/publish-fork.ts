import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION, protocolMajor } from '@emdash/core/workspace-server';
import {
  buildForkLayout,
  FORK_BASE_URL,
  FORK_POINTER_TAG,
  FORK_REPOSITORY,
  forkPublishCommands,
  forkReleaseUrls,
} from './fork-layout.ts';
import { forkVersionsFromTags, isForkVersion, nextForkVersion } from './fork-version.ts';
import { artifactArchiveName, parsePackageTarget, type PackageTarget } from './package-helpers.ts';

// Builds the workspace server from this checkout and lays it out for the fork's GitHub Releases.
// Nothing leaves this machine unless the script is run with --publish.
//
//   pnpm run package:fork                 build and lay out; can never publish
//   pnpm run publish:fork                 the same, then print the commands --publish would run
//   pnpm run publish:fork -- --publish    build, lay out, create the release, move the pointer

const appDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const artifactsDirectory = join(appDirectory, 'dist-artifacts');
const defaultOutDirectory = join(artifactsDirectory, 'fork-layout');

type Options = {
  publish: boolean;
  layoutOnly: boolean;
  skipPackage: boolean;
  version?: string;
  targets: PackageTarget[];
  outDir: string;
};

export function parsePublishForkArgs(args: readonly string[]): Options {
  const options: Options = {
    publish: false,
    layoutOnly: false,
    skipPackage: false,
    targets: [],
    outDir: defaultOutDirectory,
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--') continue;
    if (argument === '--publish') options.publish = true;
    else if (argument === '--layout-only') options.layoutOnly = true;
    else if (argument === '--skip-package') options.skipPackage = true;
    else if (argument === '--version' || argument === '--target' || argument === '--out') {
      const value = args[index + 1];
      if (value === undefined) throw new Error(`${argument} requires a value`);
      index += 1;
      if (argument === '--version') options.version = value;
      else if (argument === '--target') options.targets.push(parsePackageTarget(value));
      else options.outDir = resolve(value);
    } else {
      throw new Error(`Unknown option '${String(argument)}'`);
    }
  }
  if (options.publish && options.layoutOnly) {
    throw new Error('--publish cannot be combined with --layout-only (use pnpm run publish:fork)');
  }
  if (options.version !== undefined && !isForkVersion(options.version)) {
    throw new Error(`--version '${options.version}' is not a fork build (expected X.Y.Z-fork.N)`);
  }
  if (options.skipPackage && options.version === undefined) {
    throw new Error('--skip-package needs --version to say which packaged archive to lay out');
  }
  if (options.targets.length === 0) options.targets.push(parsePackageTarget('linux-x64'));
  return options;
}

async function main(): Promise<void> {
  const options = parsePublishForkArgs(process.argv.slice(2));
  const upstreamVersion = await readPackageVersion();
  // Reading the fork's releases is the only network call made without --publish. A layout-only
  // run with an explicit version needs nothing from GitHub and works offline.
  const tags = options.layoutOnly && options.version !== undefined ? [] : await listReleaseTags();
  const published = forkVersionsFromTags(tags);
  const version = options.version ?? nextForkVersion(upstreamVersion, published);
  if (published.includes(version)) {
    throw new Error(`Workspace server ${version} is already published; versions are never reused`);
  }
  process.stdout.write(
    `Fork workspace server ${version} (upstream ${upstreamVersion}, protocol ${PROTOCOL_VERSION})\n`
  );

  if (!options.skipPackage) {
    const startedAt = Date.now();
    await run('pnpm', [
      'run',
      'package',
      ...options.targets.flatMap((target) => ['--target', target.id]),
      '--verify',
      '--version',
      version,
    ]);
    const seconds = Math.round((Date.now() - startedAt) / 1_000);
    process.stdout.write(
      `Packaged and verified in ${Math.floor(seconds / 60)}m ${seconds % 60}s\n`
    );
  }

  const artifacts = options.targets.map((target) =>
    join(artifactsDirectory, artifactArchiveName(version, target))
  );
  for (const artifact of artifacts) {
    if (!(await stat(artifact).catch(() => undefined))?.isFile()) {
      throw new Error(`Missing packaged archive ${relative(appDirectory, artifact)}`);
    }
  }
  const layout = await buildForkLayout({
    version,
    protocolVersion: PROTOCOL_VERSION,
    artifacts,
    installScript: join(appDirectory, 'install.sh'),
    outDir: options.outDir,
  });
  process.stdout.write(`\nLayout written to ${options.outDir}:\n`);
  for (const file of layout.files) process.stdout.write(`  ${relative(options.outDir, file)}\n`);
  if (options.layoutOnly) return;

  const pointer = layout.files.find((file) => file.endsWith('.json'));
  if (pointer === undefined) throw new Error('The layout has no channel pointer');
  const commands = forkPublishCommands({
    version,
    files: {
      versioned: layout.files.filter((file) => file !== pointer),
      pointer,
    },
    pointerReleaseExists: tags.includes(FORK_POINTER_TAG),
    commit: await run('git', ['rev-parse', 'HEAD'], { capture: true }).then(
      (output) => output.trim() || undefined,
      () => undefined
    ),
  });
  const urls = forkReleaseUrls(
    version,
    protocolMajor(),
    artifacts.map((path) => basename(path))
  );
  const checks = [urls.pointer, urls.installScript, ...urls.artifacts, ...urls.checksums]
    .map((url) => `  curl -fsSLI -- ${url}`)
    .join('\n');

  if (!options.publish) {
    process.stdout.write(
      `\nNothing was published. With --publish this would run, against ${FORK_REPOSITORY}:\n`
    );
    for (const command of commands) process.stdout.write(`  ${command.map(quote).join(' ')}\n`);
    process.stdout.write(`\nAfterwards these must all answer 200:\n${checks}\n`);
    return;
  }

  for (const command of commands) {
    const [program, ...args] = command;
    if (program === undefined) continue;
    await run(program, args);
  }
  process.stdout.write(
    `\nPublished workspace server ${version} to ${FORK_BASE_URL}.\nConfirm with:\n${checks}\n`
  );
}

async function readPackageVersion(): Promise<string> {
  const raw: unknown = JSON.parse(await readFile(join(appDirectory, 'package.json'), 'utf8'));
  if (typeof raw !== 'object' || raw === null || !('version' in raw)) {
    throw new Error('workspace-server package.json has no version');
  }
  if (typeof raw.version !== 'string') {
    throw new Error('workspace-server package.json version must be a string');
  }
  return raw.version;
}

async function listReleaseTags(): Promise<string[]> {
  const output = await run(
    'gh',
    ['release', 'list', '--repo', FORK_REPOSITORY, '--limit', '1000', '--json', 'tagName'],
    { capture: true }
  );
  const parsed: unknown = JSON.parse(output);
  if (!Array.isArray(parsed)) throw new Error('gh release list did not return a list');
  return parsed.flatMap((entry: unknown) =>
    typeof entry === 'object' &&
    entry !== null &&
    'tagName' in entry &&
    typeof entry.tagName === 'string'
      ? [entry.tagName]
      : []
  );
}

function quote(argument: string): string {
  return /^[\w@%+=:,./-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", `'\\''`)}'`;
}

async function run(
  command: string,
  args: string[],
  options: { capture?: boolean } = {}
): Promise<string> {
  return await new Promise<string>((resolvePromise, rejectPromise) => {
    // The packaging script refuses --version together with the dev-build variables.
    const env = { ...process.env };
    delete env['EMDASH_WS_DEV_BUILD'];
    delete env['EMDASH_WS_DEV_VERSION'];
    const child = spawn(command, args, {
      cwd: appDirectory,
      env,
      stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    });
    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.once('error', rejectPromise);
    child.once('exit', (code, signal) => {
      if (code === 0) resolvePromise(stdout);
      else
        rejectPromise(
          new Error(
            `${command} ${args.slice(0, 2).join(' ')} exited ${
              signal === null ? `with code ${String(code)}` : `on signal ${signal}`
            }`
          )
        );
    });
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `publish-fork failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exit(1);
  });
}
