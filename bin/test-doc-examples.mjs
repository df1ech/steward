// Run the Markdown work plan example through the plan parser and check that the local rules reach the model prompt.
import './fixtures/env.mjs';
import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { Marked } from 'marked';
import { instructionsLocal } from '../lib/agent/prompts.js';
import { BACKUPS_DIR, MEASUREMENTS, MEMORY_DIR, PLANS_DIR } from '../lib/paths.js';
import { lintMessage, lintPlan, lintText, parsePlan } from '../lib/workplan/plan.js';
import { counter } from './fixtures/harness.mjs';

const { ok, done } = counter();
const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8');

const chapter = read('../docs/manual/chapters/07-work-plans.md');
const blocks = new Marked({ gfm: true }).lexer(chapter);
const start = blocks.findIndex((block) => block.type === 'heading' && block.depth === 2 && block.text === 'The plan file');
const end = blocks.findIndex((block, index) => index > start && block.type === 'heading' && block.depth <= 2);
const example = start < 0 ? undefined : blocks.slice(start + 1, end < 0 ? blocks.length : end)
  .find((block) => block.type === 'code' && block.lang === 'markdown');
const exampleText = example?.type === 'code' ? example.text : '';
ok(exampleText, 'the plan file section contains a fenced Markdown plan');
if (exampleText) {
  const plan = parsePlan(exampleText);
  const problems = lintPlan(plan);
  ok(!problems.length, 'the documented plan passes the same lint used before starting a plan', lintMessage(problems));
  ok(isDeepStrictEqual(plan.points.map((point) => point.after), [[], [1], [1], [2, 3], [4]]), 'the documented plan runs items in the intended order');
  ok(plan.unattended === false && plan.level === 'read' && plan.points[2]?.kind === 'code' && plan.points[4]?.last?.route === 'bundle',
    'the documented plan selects the intended permission level and item types');
  const broken = exampleText.replace('After: 2, 3', 'After: 999');
  ok(broken !== exampleText && lintText(broken).some((problem) => problem.point === 4 && problem.message.includes('does not exist')),
    'a broken dependency in the documented plan is rejected');
}

const paths = { BACKUPS_DIR, MEASUREMENTS, MEMORY_DIR, PLANS_DIR };
const rules = read('../lib/agent/local-rules.md').trim();
const body = rules.replace(/^# [^\n]*\n+/, '');
const unknown = [];
const rendered = body.replace(/\{([A-Z][A-Z_0-9]*)\}/g, (placeholder, key) => {
  if (Object.hasOwn(paths, key)) return paths[key];
  unknown.push(placeholder);
  return placeholder;
});
ok(unknown.length === 0, 'all placeholders in the local rules can be resolved', unknown.join(', '));
ok(rendered.length > 0 && instructionsLocal().includes(`\n# Working rules (summary)\n${rendered}\n`),
  'the local prompt includes the rules from Markdown with their paths resolved');
done();
