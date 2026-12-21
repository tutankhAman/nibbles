import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const deploy = join(import.meta.dir, "../../../deploy");
const template = (path: string) =>
  readFileSync(join(deploy, path + ".example"), "utf8");
const command = [
  "/usr/bin/env",
  "-i",
  "HOME=/absolute/user/home",
  "PATH=/ABS/PATH:/absolute/docker/bin:/absolute/git/bin:/absolute/tirion/bin:/usr/bin:/bin",
  "NIBBLES_HOME=/absolute/private/nibbles",
  "/ABS/PATH/bun",
  "--no-install",
  "--no-env-file",
  "--env-file=/absolute/private/runner.env",
  "apps/cli/src/nibbles.ts",
  "runner",
];

function isolated(text: string) {
  expect(text).not.toMatch(
    /[$%`]|OMEGA_MODEL_API_KEY|--live|\bstart\b|\/bin\/(ba|z)?sh/i,
  );
}

test("systemd runs only the runner with a bounded restart burst and a private umask", () => {
  const unit = template("nibbles.service");
  isolated(unit);
  const lines = unit.trim().split(/\r?\n/).filter(Boolean);
  const service = lines.indexOf("[Service]");
  const install = lines.indexOf("[Install]");
  expect(lines.slice(0, service)).toEqual([
    "[Unit]",
    "Description=Nibbles local runner",
    "StartLimitIntervalSec=300s",
    "StartLimitBurst=3",
  ]);
  expect(lines[service]).toBe("[Service]");
  expect(lines.slice(service + 1, install).sort()).toEqual(
    [
      "ExecStart=" + command.join(" "),
      "Type=exec",
      "WorkingDirectory=/absolute/path/to/nibbles",
      "Restart=on-failure",
      "RestartSec=30s",
      "TimeoutStopSec=45s",
      "KillSignal=SIGTERM",
      "KillMode=mixed",
      "UMask=0077",
      "NoNewPrivileges=true",
      "LimitCORE=0",
      "StandardInput=null",
      "StandardOutput=null",
      "StandardError=null",
    ].sort(),
  );
  expect(lines.slice(install)).toEqual([
    "[Install]",
    "WantedBy=default.target",
  ]);
});

test("launchd uses literal arguments, private controls and throttled failure restarts", () => {
  const plist = template("dev.nibbles.runner.plist");
  isolated(plist);
  const xml = plist.replace(/>\s+</g, "><").trim();
  expect(xml).toMatch(
    /^<\?xml [^>]+\?><plist version="1\.0"><dict>.*<\/dict><\/plist>$/,
  );
  const array = xml.match(
    /<key>ProgramArguments<\/key><array>(.*?)<\/array>/,
  )?.[1];
  expect(array).toBe(
    command.map((arg) => "<string>" + arg + "</string>").join(""),
  );
  const values = [
    "<key>Label</key><string>dev.nibbles.runner</string>",
    "<key>WorkingDirectory</key><string>/absolute/path/to/nibbles</string>",
    "<key>RunAtLoad</key><true/>",
    "<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>",
    "<key>ThrottleInterval</key><integer>30</integer>",
    "<key>ExitTimeOut</key><integer>45</integer>",
    "<key>Umask</key><integer>63</integer>",
    ...["In", "Out", "Error"].map(
      (name) => "<key>Standard" + name + "Path</key><string>/dev/null</string>",
    ),
  ];
  for (const value of values) expect(xml).toContain(value);
  expect(xml.match(/<key>/g)).toHaveLength(values.length + 2);
});

test("the pinned Bun flags read the selected file and ignore checkout environment files", () => {
  const dir = mkdtempSync(join(import.meta.dir, ".env-check-"));
  try {
    const file = join(dir, "runner.env");
    writeFileSync(file, "NIBBLES_SELECTED=selected\n", { mode: 0o600 });
    writeFileSync(join(dir, ".env"), "NIBBLES_AUTOMATIC=unexpected\n", {
      mode: 0o600,
    });
    const flags = command
      .slice(6, -2)
      .map((flag) => flag.replace("/absolute/private/runner.env", file));
    const probe = Bun.spawnSync(
      [
        process.execPath,
        ...flags,
        "-e",
        'if(Bun.env.NIBBLES_SELECTED !== "selected" || Bun.env.NIBBLES_AUTOMATIC) process.exit(1)',
      ],
      { cwd: dir, env: { HOME: dir }, timeout: 5000 },
    );
    expect(probe.exitCode).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
