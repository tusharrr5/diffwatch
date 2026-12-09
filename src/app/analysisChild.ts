// The process each App analysis runs in (decision #75): reads one request as JSON on stdin,
// writes the Report as JSON on stdout, exits. It gets no token and no secret: the snapshot is
// already on disk, so a fault while parsing untrusted code can't reach GitHub or other tenants.
import { analyze, type AnalyzeOptions } from '../analyze.js';

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  try {
    const options = JSON.parse(input) as AnalyzeOptions;
    process.stdout.write(JSON.stringify({ report: analyze(options) }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
});
