import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { OFFENDERS, PAGE, PAGES, REGISTER, SCHEMA, SPEC_TICKETS, codedCalls, databaseFaults, databasePages, databaseState, productCalls, readDatabase, sqlCalls } from '../scripts/database-functions.mjs';

// #1090 (spec #1089): a check says which database function, trigger and policy stays and which leaves. A function stays
// when product code calls it, or a trigger or policy of a table that stays runs it, and so does every function those call;
// every other function leaves with the group, or groups, of the switched-off tables it names, or whose trigger or policy
// on a switched-off table runs it. A function, trigger or policy that stays and still names a switched-off table or
// column is a known offender in tests/database-offenders.json, each with the ticket of spec #1089 that clears it; the list
// can only shrink. docs/database-functions.md is the index of what each group takes with it, and each group has a page
// of its own under docs/database-functions/ (#1271), all kept fresh here.
const tree = () => ({
 database: readDatabase(readFileSync(SCHEMA, 'utf8')),
 register: JSON.parse(readFileSync(REGISTER, 'utf8')),
 calls: productCalls(),
 known: JSON.parse(readFileSync(OFFENDERS, 'utf8')).offenders,
});
const stateOf = origin => databaseState({ database: origin.database, register: origin.register, calls: origin.calls });
const faultsOf = origin => databaseFaults(stateOf(origin), origin.known);
/** @param {(origin: ReturnType<typeof tree>) => void} change */
const changed = change => { const copy = structuredClone(tree()); change(copy); return faultsOf(copy); };

test('the database holds: every function stays or leaves with its group, and nothing that stays names a switched-off table or column (#1090)', t => {
 const origin = tree();
 assert.deepEqual(faultsOf(origin), []);
 const state = stateOf(origin);
 t.diagnostic(`functions ${state.counts.functions}: ${state.staying.functions.length} stay, ${state.leaving.functions.length} leave`);
 t.diagnostic(`triggers ${state.counts.triggers}: ${state.staying.triggers.length} stay, ${state.leaving.triggers.length} leave`);
 t.diagnostic(`policies ${state.counts.policies}: ${state.staying.policies.length} stay, ${state.leaving.policies.length} leave`);
 t.diagnostic(`columns ${state.counts.columns}, known offenders ${origin.known.length}`);
});

test('every database function, trigger and policy is named as staying or leaving, and every leaving function has a group', () => {
 const state = stateOf(tree());
 assert.equal(state.staying.functions.length + state.leaving.functions.length, state.counts.functions);
 assert.equal(state.staying.triggers.length + state.leaving.triggers.length, state.counts.triggers);
 assert.equal(state.staying.policies.length + state.leaving.policies.length, state.counts.policies);
 assert.deepEqual(state.leaving.functions.filter(name => state.groupsOf.get(name).size === 0), []);
 for (const group of state.groupView) assert.ok(group.leavingTables.length + group.leavingColumns.length + group.leavingFunctions.length + group.leavingTriggers.length + group.leavingPolicies.length > 0, group.label);
 const named = key => new Set(state.groupView.flatMap(group => group[key]));
 assert.deepEqual(state.leaving.functions.filter(name => !named('leavingFunctions').has(name)), []);
 assert.deepEqual(state.leaving.triggers.filter(name => !named('leavingTriggers').has(name)), []);
 assert.deepEqual(state.leaving.policies.filter(name => !named('leavingPolicies').has(name)), []);
});

test('the check is red on a function that stays naming a switched-off table (#1090)', () => {
 const faults = changed(origin => {
  origin.database.functions.set('is_member', [`${origin.database.functions.get('is_member').join('\n')}\nperform 1 from public.channels;`]);
 });
 assert.ok(faults.includes('the function is_member stays and names channels, and is not on the list of known offenders'), faults.join('\n'));
});

test('the check is red on a function that stays naming a switched-off column (#1090)', () => {
 const faults = changed(origin => {
  origin.database.functions.set('is_member', [`${origin.database.functions.get('is_member').join('\n')}\nperform 1 from public.hermes_agents where instructions is not null;`]);
 });
 assert.ok(faults.includes('the function is_member stays and names instructions, and is not on the list of known offenders'), faults.join('\n'));
});

test('product calls are read through a conditional, a default and a named wrapper (#1090)', () => {
 const calls = codedCalls([{ file: 'lib/example.mjs', text: `
  const one = await db.rpc(flag === 'marked' ? 'first_fn' : 'second_fn', {});
  function called(db, name, args) { return db.rpc(name, args); }
  await called(db, 'third_fn', {});
  export async function gate(db, { company, check = 'fourth_fn' }) { return db.rpc(check, { c: company }); }
  await gate(db, { company });
  await gate(db, { company, check: 'fifth_fn' });
 `}]);
 assert.deepEqual([...calls.keys()].sort(), ['fifth_fn', 'first_fn', 'fourth_fn', 'second_fn', 'third_fn']);
});

test("an Add-on's calls are read by name from its SQL, and the Plan board's Guest functions stay (#1371)", () => {
 const calls = sqlCalls([{ file: 'addons/example/db.mjs', text: `
  // public.named_in_a_comment) is no call
  await db.query('select public.first_fn($1,$2) as link', [a, b]);
  await db.query(\`select x from public.some_view where public.second_fn(x)\`);
 `}]);
 assert.deepEqual([...calls.keys()].sort(), ['first_fn', 'second_fn']);
 assert.deepEqual(calls.get('first_fn'), ['addons/example/db.mjs:3']);
 const product = productCalls();
 for (const name of ['plan_board_guest_link', 'plan_board_end_guest']) assert.ok(product.get(name)?.some(where => where.startsWith('addons/plan-board/')), name);
});

test('the check is red on product code calling a function that leaves (#1090)', () => {
 assert.deepEqual(changed(origin => origin.calls.set('channel_mention', ['tests/database-functions.test.mjs:1'])), ['product code calls channel_mention, which leaves']);
});

test('the check is red on a listed offender that no longer offends, and on an offender it leaves out (#1090)', () => {
 // The list is empty once spec #1089's tickets cleared it (#1097), so each case is made here: a function that stays made
 // to name a switched-off table and left off the list, and a list entry for a function that names none.
 assert.deepEqual(changed(origin => {
  origin.database.functions.set('ready_role_looks', [`${origin.database.functions.get('ready_role_looks').join('\n')}\nperform 1 from public.agent_profiles;`]);
  origin.known = origin.known.filter(entry => entry.name !== 'ready_role_looks');
 }), ['the function ready_role_looks stays and names agent_profiles, and is not on the list of known offenders']);
 assert.deepEqual(changed(origin => { origin.known.push({ kind: 'function', name: 'ready_role_looks', ticket: 1097 }); }),
  ['the list of known offenders must stay empty since #1100, and holds function ready_role_looks']);
});

test('the list of known offenders is empty, and an entry added to it fails (#1094, #1100)', () => {
 assert.deepEqual(JSON.parse(readFileSync(OFFENDERS, 'utf8')).offenders, [], 'no function, trigger or policy that stays names a switched-off table or column');
 assert.deepEqual(changed(origin => { origin.known.push({ kind: 'function', name: 'is_member', ticket: 1094 }); }),
  ['the list of known offenders must stay empty since #1100, and holds function is_member']);
 // An entry matching a real offender is refused too: only the function is fixed, never the list.
 assert.deepEqual(changed(origin => {
  origin.database.functions.set('ready_role_looks', [`${origin.database.functions.get('ready_role_looks').join('\n')}\nperform 1 from public.agent_profiles;`]);
  origin.known.push({ kind: 'function', name: 'ready_role_looks', ticket: 1097 });
 }), ['the list of known offenders must stay empty since #1100, and holds function ready_role_looks']);
});

test('every entry on the list of known offenders names a ticket of spec #1089 (#1090)', () => {
 for (const entry of JSON.parse(readFileSync(OFFENDERS, 'utf8')).offenders) assert.ok(SPEC_TICKETS.includes(entry.ticket), `${entry.kind} ${entry.name} names #${entry.ticket}`);
});

test('the database test that a new Company and a new Member touch no switched-off table lists every one (#1091)', () => {
 const register = JSON.parse(readFileSync(REGISTER, 'utf8'));
 const off = Object.entries(register.tables).filter(([, entry]) => entry.group === 'off').map(([name]) => name).sort();
 const sql = readFileSync('supabase/tests/new_company_member_nothing.sql', 'utf8');
 const block = /insert into off_tables\(name\) values([\s\S]*?);/.exec(sql)?.[1] || '';
 assert.deepEqual([...block.matchAll(/'(\w+)'/g)].map(match => match[1]).sort(), off);
});

test('the check is red on a known offender named twice (#1090)', () => {
 // A function made to offend, listed twice: the list is empty once spec #1089's tickets cleared it (#1097).
 const entry = { kind: 'function', name: 'ready_role_looks', ticket: 1097 };
 assert.deepEqual(changed(origin => {
  origin.database.functions.set('ready_role_looks', [`${origin.database.functions.get('ready_role_looks').join('\n')}\nperform 1 from public.agent_profiles;`]);
  origin.known.push({ ...entry }, { ...entry });
 }), ['the function ready_role_looks is on the list of known offenders twice', 'the list of known offenders must stay empty since #1100, and holds function ready_role_looks']);
});

test('the pages of what each group takes with it are fresh, and no page is left over (#1090, #1271)', () => {
 const origin = tree();
 const pages = databasePages(stateOf(origin), origin.known);
 for (const [path, text] of pages) assert.equal(readFileSync(path, 'utf8'), text, `${path} is stale: run node scripts/database-functions.mjs write`);
 assert.deepEqual(readdirSync(PAGES).map(name => `${PAGES}/${name}`).sort(), [...pages.keys()].filter(path => path !== PAGE).sort(),
  `${PAGES} holds a page the generator does not make: run node scripts/database-functions.mjs write`);
});

test('each switched-off group, the unreached functions and the known offenders have a page of their own, each linked from the index (#1271)', () => {
 const origin = tree();
 const state = stateOf(origin);
 const pages = databasePages(state, origin.known);
 const index = pages.get(PAGE);
 assert.ok(index);
 const groupPages = [...pages.keys()].filter(path => path !== PAGE);
 assert.deepEqual(groupPages.sort(), [...state.groupView.map(group => `${PAGES}/${group.key}.md`), `${PAGES}/known-offenders.md`].sort());
 for (const path of groupPages) assert.ok(index.includes(`](${path.slice('docs/'.length)})`), `${PAGE} links ${path}`);
 for (const group of state.groupView) {
  assert.ok(index.includes(group.label), `${PAGE} names ${group.label}`);
  const page = pages.get(`${PAGES}/${group.key}.md`) || '';
  for (const name of group.leavingFunctions) assert.ok(page.includes(`\`${name}\``), `${group.key} lists ${name}`);
 }
});

test('a new function product code calls changes no page, so independent tickets do not meet in one generated file (#1271)', () => {
 const origin = tree();
 const before = databasePages(stateOf(origin), origin.known);
 const copy = structuredClone(origin);
 copy.database.functions.set('a_new_ticket_function', ['CREATE FUNCTION public.a_new_ticket_function() RETURNS void AS $$ select 1 $$;']);
 copy.calls.set('a_new_ticket_function', ['lib/example.mjs:1']);
 const state = stateOf(copy);
 assert.ok(state.staying.functions.includes('a_new_ticket_function'));
 assert.deepEqual(databasePages(state, copy.known), before);
});
