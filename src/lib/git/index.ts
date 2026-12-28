// Node-safe exports; the browser wiring (LightningFS) is in ./browser.
export { diffLines, type DiffLine, type FileDiff } from './diff';
export { GITHUB_API, GitHubRestProvider, type GitHubRestOptions } from './github-rest';
export {
  GITHUB_TOKEN_HELP,
  GITHUB_TOKEN_URL,
  githubSecretKey,
  parseRepo,
  proxyProblem,
  tokenAuth,
  type RepoLocation,
} from './providers';
export {
  gitError,
  IsoGitWorkspace,
  UncommittedChangesError,
  type GitProgress,
  type GitPullResult,
  type IsoGitWorkspaceOptions,
} from './workspace';
