// `npm run platform`: starts the HTTP API. Host and port come from SPECCRAFT_HOST, SPECCRAFT_PORT or PORT.
import { startHttpServer } from "./http-server.js";
import { isSpecError } from "./spec-errors.js";

const root = process.env.SPECCRAFT_ROOT ?? process.env.PLATFORM_REPOSITORY_ROOT ?? process.cwd();

try {
  const { url } = await startHttpServer({ root });
  process.stderr.write(`SpecCraft listening on ${url}\n`);
} catch (error) {
  process.stderr.write(`${isSpecError(error) ? `${error.code}: ${error.message}` : error?.stack ?? error}\n`);
  process.exitCode = 1;
}
