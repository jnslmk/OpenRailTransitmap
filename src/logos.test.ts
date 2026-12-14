import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withOperatorAliases, type LogoManifest } from './logos.ts';
import { normalizeOperatorName } from './operators.ts';

test('every manifest-backed line operator resolves a logo after normalization', () => {
  const manifest = JSON.parse(readFileSync('data/operator-logos.json', 'utf8')) as LogoManifest;
  const lines = JSON.parse(readFileSync('data/lines.json', 'utf8')) as {
    lines: { operator: string }[];
  };
  const raw = new Map(
    Object.entries(manifest)
      .filter(([, entry]) => entry?.file)
      .map(([operator, entry]) => [operator, `logos/${entry.file}`] as const),
  );
  const logos = withOperatorAliases(raw);
  const normalizedKeys = new Set([...raw.keys()].map(normalizeOperatorName));
  let checked = 0;
  for (const operator of new Set(lines.lines.map((line) => line.operator))) {
    if (!operator) continue;
    const normalized = normalizeOperatorName(operator);
    if (!raw.has(operator) && !normalizedKeys.has(normalized)) continue;
    checked++;
    assert.ok(
      logos.get(operator) ?? logos.get(normalized),
      `no logo resolved for ${operator} (${normalized})`,
    );
  }
  assert.ok(checked >= 200, `only checked ${checked} manifest-backed operators`);
  for (const [operator, src] of raw) assert.equal(logos.get(operator), src);
});

test('raw manifest keys win over normalized alias collisions', () => {
  const logos = withOperatorAliases(
    new Map([
      ['DB Regio AG Nord', 'raw-ag'],
      ['DB Regio Nord', 'raw-clean'],
    ]),
  );
  assert.equal(logos.get('DB Regio AG Nord'), 'raw-ag');
  assert.equal(logos.get('DB Regio Nord'), 'raw-clean');
});
