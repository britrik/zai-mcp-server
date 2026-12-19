/** Read client JSON on stdin and report only static template states. */
import { readFileSync } from 'node:fs';
import { inspectOfficialServers } from './official-config.js';

try {
  const configuration = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  const states = inspectOfficialServers(configuration);
  process.stdout.write(JSON.stringify(states) + '\n');
  if (Object.values(states).includes('invalid')) process.exitCode = 1;
} catch {
  process.stderr.write('Expected JSON with an mcpServers object.\n');
  process.exitCode = 2;
}
