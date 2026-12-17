import type { Plugin } from "vite";

/**
 * M10: the deployed commit as a `<meta name="app-version">` tag, so the deploy workflow and the smoke tests can
 * see which version of the web app is live (the API reports its own on /health/live). Render sets
 * RENDER_GIT_COMMIT during the build; anything that isn't a git hash adds nothing. A meta tag is not a script
 * or a style, so the CSP is unaffected.
 */
export function appVersionTag(commit: string | undefined): string | null {
  const sha = commit?.trim().toLowerCase();
  if (!sha || !/^[0-9a-f]{7,40}$/.test(sha)) return null;
  return `<meta name="app-version" content="${sha.slice(0, 7)}" />`;
}

export function appVersionPlugin(commit: string | undefined): Plugin {
  const tag = appVersionTag(commit);
  return {
    name: "owentech-app-version",
    transformIndexHtml: (html) => (tag ? html.replace("</head>", `    ${tag}\n  </head>`) : html),
  };
}
