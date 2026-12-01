// Skills registry: every folder in /skills with a SKILL.md is a skill.
// Frontmatter `rules:` lists which alert rules load it. `_core` is loaded for every diagnosis.
import fs from 'node:fs';
import path from 'node:path';

export type Skill = { slug: string; name: string; description: string; rules: string[]; platform: string; body: string };

const DIR = path.join(process.cwd(), 'skills');

function parse(slug: string, raw: string): Skill {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta: Record<string, string> = {};
  if (m) for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const list = (v?: string) => (v || '').replace(/[\[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    slug,
    name: meta.name || slug,
    description: meta.description || '',
    rules: list(meta.rules),
    platform: meta.platform || 'meta',
    body: (m ? m[2] : raw).trim(),
  };
}

let cache: Skill[] | null = null;

export function loadSkills(): Skill[] {
  if (cache && process.env.NODE_ENV === 'production') return cache;
  const out: Skill[] = [];
  if (!fs.existsSync(DIR)) return out;
  for (const slug of fs.readdirSync(DIR).sort()) {
    const file = path.join(DIR, slug, 'SKILL.md');
    if (fs.existsSync(file)) out.push(parse(slug, fs.readFileSync(file, 'utf8')));
  }
  cache = out;
  return out;
}

export function skillsForRule(rule: string): Skill[] {
  const all = loadSkills();
  return all.filter((s) => s.slug === '_core' || s.rules.includes(rule));
}
