import { projectDir, workspace } from "./workspace";

const probe = String.raw`
import { writeSync } from 'node:fs';
const [start,end] = process.argv.slice(1).map(Number);
const { isWithinInterval } = await import('${projectDir}/src/isWithinInterval/index.ts');
const included = isWithinInterval(end, { start, end });
const after = isWithinInterval(end + 1, { start, end });
if (typeof included !== 'boolean' || typeof after !== 'boolean') throw Error();
writeSync(3, included && !after ? '1' : '0');
`;

export const worker = String.raw`
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const core = '/target/pkgs/core/';
const tools = '/tools/node_modules/';
const write = (path, value) => fs.writeFileSync(path, JSON.stringify(value));
const run = (...args) => spawnSync(process.execPath, args, { stdio: 'ignore' }).status;

function prepare(job, indexPath, testPath) {
  const scratch = fs.lstatSync('${workspace}');
  if (!scratch.isDirectory() || (scratch.mode & 0o7777) !== 0o700 ||
      scratch.uid !== process.getuid() || scratch.gid !== process.getgid()) throw Error();
  fs.mkdirSync('${projectDir}', { mode: 0o700 });
  process.chdir('${projectDir}');
  for (const file of ['src', 'package.json']) fs.cpSync(core + file, file, { recursive: true });
  fs.mkdirSync('node_modules');
  for (const name of ['@date-fns', '@types', 'lodash', 'js-fns', 'fp-ts'])
    fs.symlinkSync(core + 'node_modules/' + name, 'node_modules/' + name);
  for (const name of ['@stryker-mutator', 'vitest', 'fast-check'])
    fs.symlinkSync(tools + name, 'node_modules/' + name);
  if (job.source !== undefined) fs.writeFileSync(indexPath, job.source);
  if (job.testSource !== undefined) fs.writeFileSync(testPath, job.testSource);
  fs.writeFileSync('vitest.config.mjs', "export default { test: { name:'main', dir:'src', include:['**/test.ts'], isolate:false, pool:'forks', maxWorkers:2, sequence:{concurrent:true} } }");
}

function quality(testPath) {
  write('tsconfig.json', {
    compilerOptions: {
      types: ['node'], target: 'esnext', module: 'nodenext', moduleResolution: 'nodenext',
      isolatedModules: true, moduleDetection: 'force', allowImportingTsExtensions: true,
      verbatimModuleSyntax: true, resolveJsonModule: true, lib: ['ESNext'], skipLibCheck: true,
      strict: true, forceConsistentCasingInFileNames: true, noImplicitOverride: true, noEmit: true
    },
    include: [testPath]
  });
  write('.oxlintrc.json', {});
  return run('/target/node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--pretty', 'false') === 0 &&
    run('/target/node_modules/oxlint/bin/oxlint', '-c', '.oxlintrc.json', '--deny-warnings', testPath) === 0;
}

function scan(indexPath, testPath) {
  write('stryker.config.json', {
    mutate: [indexPath], testRunner: 'vitest', coverageAnalysis: 'perTest', reporters: ['json'],
    vitest: { configFile: 'vitest.config.mjs' }, jsonReporter: { fileName: 'report.json' },
    files: ['src/**/*', 'package.json', 'vitest.config.mjs'], testFiles: [testPath],
    concurrency: 1, plugins: ['@stryker-mutator/vitest-runner'], timeoutMS: 1500, disableTypeChecks: true
  });
  return run(tools + '@stryker-mutator/core/bin/stryker.js', 'run');
}

function ordered(a,b) {
  return { start: Math.min(a,b), end: Math.max(a,b) };
}

// Only the parent owns fast-check and report stdout. The target returns one bit.
function checkPair({start,end}) {
  const child = spawnSync(process.execPath, [
    '--permission', '--allow-fs-read=${projectDir}', '--allow-fs-read=/target/pkgs',
    '--input-type=module', '-e', ${JSON.stringify(probe)}, '--', String(start), String(end)
  ], { stdio: ['ignore','ignore','ignore','pipe'], maxBuffer: 16 });
  const bit = child.output?.[3]?.toString();
  if (child.status !== 0 || (bit !== '0' && bit !== '1')) return null;
  return bit === '1';
}

async function property() {
  const fc = await import('/tools/node_modules/fast-check/lib/fast-check.js');
  const timestamp = fc.integer({ min: -8640000000000000, max: 8639999999999999 });
  const seed = 1729;
  let invalid = false;
  const rule = fc.property(timestamp, timestamp, (a,b) => {
    if (invalid) return false;
    invalid = true;
    const ok = checkPair(ordered(a,b));
    invalid = ok === null;
    return ok === true;
  });
  let report;
  const capture = () => ({ onAllRunsComplete(summary) { report = summary; } });
  try {
    await fc.assert(rule, {seed, numRuns: 100, plugins: [capture]});
  } catch {
    if (!report?.failed) return 2;
  }
  const { failed, numRuns, counterexample } = report;
  if (invalid || (failed && !counterexample)) return 2;
  process.stdout.write(JSON.stringify({ seed, failed, numRuns,
    counterexample: failed ? ordered(...counterexample) : null }));
  return 0;
}

async function main(job) {
  const indexPath = 'src/' + job.module + '/index.ts';
  const testPath = 'src/' + job.module + '/test.ts';
  prepare(job, indexPath, testPath);
  if (job.kind === 'property') return property();
  if (job.kind === 'test' && job.quality && !quality(testPath)) return 3;
  const code = job.kind === 'scan' ? scan(indexPath, testPath) :
    run(tools + 'vitest/vitest.mjs', 'run', '--reporter=json', '--outputFile=report.json');
  if (code === null || !fs.lstatSync('report.json').isFile()) return 2;
  process.stdout.write(fs.readFileSync('report.json'));
  return code;
}

try {
  process.exitCode = await main(JSON.parse(fs.readFileSync(0, 'utf8')));
} catch {
  process.exitCode = 2;
}
`;
