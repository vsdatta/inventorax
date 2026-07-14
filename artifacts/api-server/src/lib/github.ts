// GitHub/git repository ingestion. Only public repositories are supported —
// there is no connected GitHub token/app in this project, so any request
// for a private repo (401/403/404 from the public API) surfaces a clear
// "not accessible" error rather than silently returning nothing.

export interface ParsedGithubRepo {
  owner: string;
  repo: string;
  ref: string | null; // explicit branch/tag/commit from the URL, if any
}

export interface GithubRepoMetadata {
  owner: string;
  repo: string;
  defaultBranch: string;
  private: boolean;
  htmlUrl: string;
  sizeKb: number;
}

export interface GithubTreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  size?: number;
}

const GITHUB_API = "https://api.github.com";

/** Parses github.com HTTPS/SSH URLs, including /tree/<ref> forms. Returns
 * null if the string isn't a recognizable GitHub repo URL. */
export function parseGithubUrl(url: string): ParsedGithubRepo | null {
  const trimmed = url.trim();

  // git@github.com:owner/repo.git
  const sshMatch = trimmed.match(/^git@github\.com:([^/]+)\/([^/]+?)(\.git)?$/i);
  if (sshMatch) {
    return { owner: sshMatch[1], repo: sshMatch[2], ref: null };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!/(^|\.)github\.com$/i.test(parsed.hostname)) return null;

  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, "");

  // .../tree/<branch>[/<path>] or .../blob/<branch>/...
  let ref: string | null = null;
  if ((segments[2] === "tree" || segments[2] === "blob") && segments[3]) {
    ref = segments[3];
  }

  return { owner, repo, ref };
}

async function githubApiFetch(path: string): Promise<Response> {
  const response = await fetch(`${GITHUB_API}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "inventorax-os",
    },
  });
  return response;
}

export async function fetchGithubRepoMetadata(
  owner: string,
  repo: string,
): Promise<GithubRepoMetadata> {
  const response = await githubApiFetch(`/repos/${owner}/${repo}`);
  if (response.status === 404) {
    throw new Error(
      `GitHub repository "${owner}/${repo}" was not found, or it's private. Only public repositories can be imported right now.`,
    );
  }
  if (response.status === 403) {
    throw new Error(
      "GitHub API rate limit reached for unauthenticated requests. Wait a few minutes and try again.",
    );
  }
  if (!response.ok) {
    throw new Error(`GitHub request failed (${response.status}).`);
  }
  const data = (await response.json()) as {
    default_branch: string;
    private: boolean;
    html_url: string;
    size: number;
  };
  return {
    owner,
    repo,
    defaultBranch: data.default_branch,
    private: data.private,
    htmlUrl: data.html_url,
    sizeKb: data.size,
  };
}

/** Best-effort recursive file listing for the dry-run preview. GitHub caps
 * the tree API at very large repos (returns `truncated: true`); when that
 * happens we still report the partial count rather than failing outright. */
export async function fetchGithubTree(
  owner: string,
  repo: string,
  ref: string,
): Promise<{ entries: GithubTreeEntry[]; truncated: boolean }> {
  const response = await githubApiFetch(
    `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
  );
  if (!response.ok) {
    throw new Error(`Could not list files for ${owner}/${repo}@${ref} (${response.status}).`);
  }
  const data = (await response.json()) as {
    tree: GithubTreeEntry[];
    truncated: boolean;
  };
  return { entries: data.tree.filter((e) => e.type === "blob"), truncated: data.truncated };
}

/** Downloads the repo's zipball for the given ref via GitHub's public
 * codeload endpoint — no auth required for public repos. */
export async function downloadGithubRepoZip(
  owner: string,
  repo: string,
  ref: string,
): Promise<Buffer> {
  const url = `https://codeload.github.com/${owner}/${repo}/zip/${encodeURIComponent(ref)}`;
  const response = await fetch(url, { headers: { "User-Agent": "inventorax-os" } });
  if (!response.ok) {
    throw new Error(
      `Could not download ${owner}/${repo}@${ref} as a zip (${response.status}). Confirm the branch/tag/commit exists.`,
    );
  }
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}
