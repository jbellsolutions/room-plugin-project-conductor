// Put the owner skills in the project repo, so Cloud threads, Cloud loop runs and other machines load them.
// Claude Code reads .claude/skills/<name>/SKILL.md and Codex reads .agents/skills/<name>/SKILL.md; skills in
// this plugin or in ~/.claude/skills never reach a Cloud sandbox. Same rules as step 0 of the project-owner
// skill, but the source is this plugin's bundled skills/ folder (no network).
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

export const OWNER_SKILLS = ["project-owner", "project-orchestrator", "project-conductor"] as const;
export const SKILL_DIRS = [".claude/skills", ".agents/skills"] as const;
export const SYNC_MESSAGE = "Sync project-owner skills so Cloud threads and loops load them";
const SYNC_PREFIX = "Sync project-owner skills";

/** lib/ in the source tree and dist/ in a build both sit one level below the plugin root. */
export const bundledSkillsDir = () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, "..", "skills"), join(here, "skills"), join(here, "..", "preserved-source", "skills")];
  return candidates.find((d) => existsSync(join(d, "project-owner", "SKILL.md"))) ?? candidates[0];
};

export interface SkillSyncResult {
  /** Folders written (relative to the repo root). */
  written: string[];
  /** Hand-edited project copies left alone. */
  kept: string[];
  /** The sync commit, when one was made. */
  commit: string | null;
  /** False when the workspace is not a git repo: folders are copied, nothing is committed. */
  git: boolean;
  root: string;
  /** Set when nothing could be done (no workspace on this computer, no bundled skills, commit failed). */
  error?: string;
}

const git = async (cwd: string, args: string[]) => (await execFileP("git", ["-C", cwd, ...args], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
const gitOk = (cwd: string, args: string[]) => git(cwd, args).then((out) => out, () => null);

const listFiles = (dir: string, base = dir): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? listFiles(p, base) : [relative(base, p)];
  });

/** Same as `diff -rq a b`: identical file lists and bytes. */
export const sameTree = (a: string, b: string) => {
  if (!existsSync(b) || !statSync(b).isDirectory()) return false;
  const fa = listFiles(a).sort();
  const fb = listFiles(b).sort();
  return fa.length === fb.length && fa.every((f, i) => f === fb[i] && readFileSync(join(a, f)).equals(readFileSync(join(b, f))));
};

export async function ensureOwnerSkills(workspace: string, opts: { skillsDir?: string } = {}): Promise<SkillSyncResult> {
  const src = opts.skillsDir ?? bundledSkillsDir();
  const base: SkillSyncResult = { written: [], kept: [], commit: null, git: false, root: workspace };
  if (!existsSync(workspace)) return { ...base, error: "The project folder isn't on this computer." };
  if (!OWNER_SKILLS.every((s) => existsSync(join(src, s, "SKILL.md")))) return { ...base, error: `Bundled skills not found in ${src}.` };
  const top = await gitOk(workspace, ["rev-parse", "--show-toplevel"]);
  const root = top || workspace;
  const res: SkillSyncResult = { ...base, git: !!top, root };

  for (const s of OWNER_SKILLS) {
    for (const d of SKILL_DIRS) {
      const rel = `${d}/${s}`;
      const dst = join(root, rel);
      if (sameTree(join(src, s), dst)) continue;
      // Refresh only copies this sync installed; a hand-edited project copy is kept.
      if (existsSync(dst) && res.git) {
        const last = (await gitOk(root, ["log", "-1", "--format=%s", "--", rel])) ?? "";
        const dirty = (await gitOk(root, ["status", "--porcelain", "--", rel])) ?? "";
        if ((last && !last.startsWith(SYNC_PREFIX)) || dirty) {
          res.kept.push(rel);
          continue;
        }
      }
      rmSync(dst, { recursive: true, force: true });
      mkdirSync(dst, { recursive: true });
      cpSync(join(src, s), dst, { recursive: true });
      res.written.push(rel);
    }
  }

  if (res.git && res.written.length) {
    // Stage and commit only our folders; with paths, `git commit` leaves the user's other staged changes staged.
    const add = await gitOk(root, ["add", "-A", "--", ...res.written]);
    const commit = add === null ? null : await gitOk(root, ["commit", "-q", "-m", SYNC_MESSAGE, "--", ...res.written]);
    if (commit === null) res.error = "Copied the skills but the commit failed (check the repo's git identity and hooks).";
    else res.commit = await gitOk(root, ["rev-parse", "--short", "HEAD"]);
  }
  return res;
}

export type CloudReadiness = { ok: true; pushed: boolean } | { ok: false; reason: string };

/**
 * A Cloud loop clones the repo's default branch, so the skills commit must be on the remote first.
 * Push only a fast-forward of our own sync commits; never force, never push someone else's unpushed work.
 */
export async function ensurePushedForCloud(workspace: string): Promise<CloudReadiness> {
  if (!existsSync(workspace)) return { ok: false, reason: "the project folder isn't on this computer, so the skills commit can't be pushed" };
  const root = await gitOk(workspace, ["rev-parse", "--show-toplevel"]);
  if (!root) return { ok: false, reason: "Cloud needs a GitHub repo, and this project isn't a git repo" };
  const upstream = await gitOk(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream) return { ok: false, reason: "the current branch has no upstream to push the skills to" };
  const [remote, ...rest] = upstream.split("/");
  const branch = rest.join("/");
  const remoteHead = await gitOk(root, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]);
  if (remoteHead && remoteHead !== upstream) return { ok: false, reason: `the checkout tracks ${upstream}, but Cloud runs clone ${remoteHead}` };
  const ahead = ((await gitOk(root, ["log", "--format=%s", `${upstream}..HEAD`])) ?? "").split("\n").filter(Boolean);
  if (!ahead.length) return { ok: true, pushed: false };
  if (ahead.some((s) => !s.startsWith(SYNC_PREFIX))) return { ok: false, reason: `${upstream} is missing other unpushed commits; push them first so Cloud runs see the skills` };
  const pushed = await gitOk(root, ["push", "-q", remote, `HEAD:${branch}`]);
  if (pushed === null) return { ok: false, reason: `pushing the skills commit to ${upstream} failed (diverged or protected branch)` };
  return { ok: true, pushed: true };
}
