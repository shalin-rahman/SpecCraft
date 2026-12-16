// Compatibility wrapper (specs/011-mcp-http-adapters). The HTTP API lives in src/http-server.js.
// The old scan, reconstruct, drift and proposal routes were removed (decision D-15); maxProposals is ignored.
import { createHttpServer } from "./http-server.js";

export { isLoopbackAddress } from "./http-server.js";

export function createPlatformServer(options = {}) {
  const { maxProposals: ignored, root, ...rest } = options;
  const env = rest.env ?? process.env;
  return createHttpServer({
    root: root ?? env.SPECCRAFT_ROOT ?? env.PLATFORM_REPOSITORY_ROOT ?? process.cwd(),
    ...rest
  });
}
