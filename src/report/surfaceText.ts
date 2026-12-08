// Formats a SurfaceReport for the terminal: one block per package, unmapped subpaths first.
// Takes: SurfaceReport. Returns: Markdown-friendly text ending in a newline.
import type { SurfaceReport } from '../surface.js';
import { code } from './markdown.js';

export function formatSurfaceText(report: SurfaceReport): string {
  const lines = [`# DiffWatch surface: ${report.ref} (${report.sha.slice(0, 7)})`, ''];
  if (report.packages.length === 0) lines.push('No package.json names entry points: every finding will be labelled internal.');
  for (const pkg of report.packages) {
    const label = pkg.name ?? '(no name)';
    const where = pkg.dir === '' ? 'repo root' : pkg.dir;
    lines.push(`## ${label} (${where}${pkg.private ? ', private' : ''}; entry points from ${pkg.entriesFrom})`, '');
    lines.push(`- ${pkg.subpaths.length} subpath(s), ${pkg.unmapped.length} unmapped, ${pkg.publicFiles} file(s) labelled public`);
    for (const subpath of pkg.unmapped) lines.push(`- UNMAPPED ${code(subpath)}: no source file found`);
    for (const entry of pkg.subpaths) {
      if (entry.sources.length === 0) continue;
      const shown = entry.sources.slice(0, 3).map((file) => code(file)).join(', ');
      const more = entry.sources.length > 3 ? ` (+${entry.sources.length - 3} more)` : '';
      lines.push(`- ${code(entry.subpath)} → ${shown}${more}`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
