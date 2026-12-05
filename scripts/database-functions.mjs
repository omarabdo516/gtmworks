#!/usr/bin/env node
// Which database function stays and which leaves, and what each switched-off group takes with it (#1090, spec #1089).
// A function stays when product code calls it with `.rpc()` (a literal, a conditional name, a wrapper's default, or a name
// a wrapper hands to `.rpc()`), or a trigger or policy of a table that stays runs it, or every function those call in turn. Every other function leaves with the group, or groups, of the switched-off tables it names, or
// whose trigger or policy on a switched-off table runs it. A function, trigger or policy that stays and names a
// switched-off table or column is a fault in the tree; the list of known offenders, tests/database-offenders.json, is
// empty and refuses an entry (#1094, #1100). docs/database-functions.md is this check's index, and each group, the
// unreached functions and the known offenders have a page of their own under docs/database-functions/. The index holds
// no total, so a ticket that adds a function product code calls changes no page, and tickets that touch different groups
// never meet in one generated file (#1271).
//
// Usage: node scripts/database-functions.mjs write|--print
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { productCode, productFiles, switchOffGroups } from '../tests/switched-off.mjs';

export const SCHEMA = 'supabase/schema.sql';
export const REGISTER = 'supabase/register.json';
export const OFFENDERS = 'tests/database-offenders.json';
export const PAGE = 'docs/database-functions.md';
export const PAGES = 'docs/database-functions';
export const SPEC_TICKETS = [1091, 1092, 1093, 1094, 1095, 1096, 1097, 1098, 1099, 1100];

const escape = (/** @type {string} */ name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A table read or written in SQL: `public.name`, or the name after a statement's own keyword. */
const asTable = (/** @type {string} */ name) => new RegExp(
 `\\bpublic\\.${escape(name)}\\b|\\b(?:from|join|into|update|table|references|truncate|copy|on)\\s+(?:only\\s+)?${escape(name)}\\b`, 'i');
/** A column named anywhere: every column's name here is specific enough not to be an ordinary word. */
const asColumn = (/** @type {string} */ name) => new RegExp(`(?<!\\w)${escape(name)}(?!\\w)`);
const calledIn = (/** @type {string} */ text) => [...new Set([...text.matchAll(/public\.(\w+)\(/g)].map(match => match[1]))];
/** The SQL of a body without its strings and comments: a field's name in a log line is not the column. */
const sqlOnly = (/** @type {string} */ text) => text.replace(/--[^\n]*/g, ' ').replace(/'(?:[^']|'')*'/g, ' ');

/**
 * The schema snapshot as tables and their columns, the bodies of every function (all of a name's overloads), and the
 * triggers and policies of the public schema.
 * @param {string} text
 */
export function readDatabase(text) {
 /** @type {Map<string,string[]>} */
 const tables = new Map([...text.matchAll(/^CREATE TABLE public\.(\w+) \(([\s\S]*?)^\);/gm)]
  .map(match => [match[1], [...match[2].matchAll(/^    (?!CONSTRAINT\b)(\w+) /gm)].map(column => column[1])]));
 /** @type {Map<string,string[]>} */
 const functions = new Map();
 const starts = [...text.matchAll(/^CREATE FUNCTION public\.(\w+)\(/gm)];
 for (const start of starts) {
  const tag = /^    AS (\$[A-Za-z0-9_]*\$)/m.exec(text.slice(start.index))?.[1];
  if (!tag) throw new Error(`${start[1]} has no dollar-quoted body`);
  const bodyStart = text.indexOf(tag, start.index) + tag.length;
  const bodyEnd = text.indexOf(`${tag};`, bodyStart);
  if (bodyEnd < 0) throw new Error(`${start[1]} has no end of its body`);
  const body = text.slice(start.index, bodyEnd + tag.length + 2);
  functions.set(start[1], [...(functions.get(start[1]) || []), body]);
 }
 const triggers = [...text.matchAll(/^CREATE (?:CONSTRAINT )?TRIGGER (\w+) ([\s\S]*?) ON public\.(\w+) ([\s\S]*?) EXECUTE FUNCTION public\.(\w+)\(\);/gm)]
  .map(match => ({ name: match[1], table: match[3], fn: match[5], sql: match[0] }));
 const policies = [...text.matchAll(/^CREATE POLICY (?:(\w+)|"(\w+)") ON public\.(\w+) ([\s\S]*?);$/gm)]
  .map(match => ({ name: match[1] || match[2], table: match[3], sql: match[0] }));
 return { tables, functions, triggers, policies };
}

/**
 * Every database function the product's code calls with `.rpc()`, and every one an Add-on's code calls by name in its
 * SQL (`select public.name(`), with a line of each call. An Add-on reaches gtmworks's database through its own role
 * alone, so a function granted to it is called that way and no other (#1371). @returns {Map<string,string[]>}
 */
export function productCalls() {
 const calls = codedCalls(productFiles(productCode).filter(file => !/\.d\.[cm]?ts$/.test(file)).map(file => ({ file, text: readFileSync(file, 'utf8') })));
 for (const [name, where] of sqlCalls(productFiles(['addons']).filter(file => !file.includes('/node_modules/')).map(file => ({ file, text: readFileSync(file, 'utf8') }))))
  calls.set(name, [...(calls.get(name) || []), ...where]);
 return calls;
}

/**
 * Every gtmworks function the given code names in its SQL as `public.name(`, with a `file:line` of each.
 * @param {{file:string,text:string}[]} sources
 * @returns {Map<string,string[]>}
 */
export function sqlCalls(sources) {
 /** @type {Map<string,string[]>} */ const calls = new Map();
 for (const { file, text } of sources) for (const match of text.matchAll(/\bpublic\.(\w+)\(/g))
  calls.set(match[1], [...(calls.get(match[1]) || []), `${file}:${text.slice(0, match.index).split('\n').length}`]);
 return calls;
}

/** The function-name literals an expression can hold: a literal, both branches of a ternary, or a chain of `||`. */
function nameLiterals(/** @type {string} */ text) {
 const expression = text.trim();
 if (!expression) return [];
 if (expression.startsWith('(') && expression.endsWith(')')) return nameLiterals(expression.slice(1, -1));
 const one = /^(['"`])([A-Za-z0-9_]+)\1$/.exec(expression);
 if (one) return [one[2]];
 const branches = /^[\s\S]*?\?\s*(['"`])([A-Za-z0-9_]+)\1\s*:\s*(['"`])([A-Za-z0-9_]+)\3[\s\S]*$/.exec(expression);
 if (branches && !/\b(?:const|let|var)\b/.test(expression)) return [branches[2], branches[4]];
 const parts = expression.split(/\s*\|\|\s*|\s*\?\?\s*/);
 if (parts.length > 1) return parts.flatMap(part => nameLiterals(part));
 const template = /^`([A-Za-z0-9_]+)`$/.exec(expression);
 return template ? [template[1]] : [];
}

/** The value expression after a property name in an object argument, up to its own comma or closing brace. */
function propertyValue(/** @type {string} */ object, /** @type {string} */ property) {
 const match = new RegExp(`\\b${property}\\s*:\\s*`).exec(object);
 if (!match) return '';
 const start = match.index + match[0].length;
 let depth = 0;
 for (let at = start; at < object.length; at++) {
  const char = object[at];
  if (char === "'" || char === '"' || char === '`') {
   const quote = char;
   for (at++; at < object.length; at++) {
    if (object[at] === '\\') at++;
    else if (object[at] === quote) break;
   }
   continue;
  }
  if (char === '(' || char === '{' || char === '[') depth++;
  else if (char === ')' || char === ']') depth--;
  else if (char === '}') { if (depth === 0) return object.slice(start, at); depth--; }
  else if (char === ',' && depth === 0) return object.slice(start, at);
 }
 return object.slice(start);
}

/** The arguments of a call whose opening parenthesis is `open`, split at the commas outside its own brackets. */
function callArguments(/** @type {string} */ text, /** @type {number} */ open) {
 /** @type {string[]} */ const args = [];
 let depth = 0; let start = open + 1;
 for (let at = open + 1; at < text.length; at++) {
  const char = text[at];
  if (char === "'" || char === '"' || char === '`') {
   const quote = char;
   for (at++; at < text.length; at++) {
    if (text[at] === '\\') at++;
    else if (text[at] === quote) break;
   }
   continue;
  }
  if (char === '(' || char === '{' || char === '[') depth++;
  else if (char === ')' || char === '}' || char === ']') {
   if (depth === 0) { args.push(text.slice(start, at)); return args; }
   depth--;
  } else if (char === ',' && depth === 0) { args.push(text.slice(start, at)); start = at + 1; }
 }
 return args;
}

/** The function a position sits in: its name and its parameter list. */
function enclosingFunction(/** @type {string} */ text, /** @type {number} */ at) {
 const definitions = [...text.matchAll(/(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(|(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\(/g)]
  .filter(match => match.index < at);
 const last = definitions[definitions.length - 1];
 if (!last) return null;
 const open = text.indexOf('(', last.index);
 return { name: last[1] || last[2], params: callArguments(text, open) };
}

/** Which parameter of a function holds the name its `.rpc()` call reads, with a default literal when it has one. */
function nameBinding(/** @type {{params:string[]} | null} */ holder, /** @type {string} */ name) {
 if (!holder) return null;
 for (let index = 0; index < holder.params.length; index++) {
  const param = holder.params[index].trim();
  if (param === name) return { index, property: '', default: [] };
  const property = new RegExp(`(?:^|[{,\\s])${name}\\s*(=|:|,|})`).exec(param);
  if (property) {
   const after = param.slice(property.index + property[0].length - 1);
   const value = /^\s*=\s*([^,}]+)/.exec(after)?.[1] || '';
   return { index, property: name, default: nameLiterals(value) };
  }
 }
 return null;
}

/**
 * Every database function the given code calls, directly or through the wrappers in the same source: a conditional or
 * ternary literal, a function that takes a name and passes it to `.rpc()`, and its call sites with that name. The code
 * is the product's own, so a wrapper is a function in one of its files.
 * @param {{file:string,text:string}[]} sources
 * @returns {Map<string,string[]>} each name with a `file:line` of a call
 */
export function codedCalls(sources) {
 /** @type {Map<string,string[]>} */ const calls = new Map();
 const add = (/** @type {string} */ name, /** @type {string} */ where) => calls.set(name, [...(calls.get(name) || []), where]);
 const lineAt = (/** @type {string} */ text, /** @type {number} */ index) => text.slice(0, index).split('\n').length;
 /** @type {{name:string,index:number,property:string,default:string[]}[]} */ const wrappers = [];
 for (const { file, text } of sources) {
  for (const match of text.matchAll(/\.rpc\(\s*/g)) {
   const open = match.index + match[0].length - 1;
   const first = callArguments(text, open)[0] || '';
   for (const name of nameLiterals(first)) add(name, `${file}:${lineAt(text, match.index)}`);
   if (!/^\s*[A-Za-z_$][\w$]*\s*$/.test(first)) continue;
   const holder = enclosingFunction(text, match.index);
   const binding = nameBinding(holder, first.trim());
   if (holder && binding) wrappers.push({ name: holder.name, ...binding });
  }
 }
 for (const wrapper of wrappers) for (const { file, text } of sources) {
  for (const match of text.matchAll(new RegExp(`\\b${wrapper.name}\\s*\\(`, 'g'))) {
   const argument = callArguments(text, match.index + match[0].length - 1)[wrapper.index] || '';
   const expression = wrapper.property ? propertyValue(argument, wrapper.property) : argument;
   for (const name of expression ? nameLiterals(expression) : wrapper.default) add(name, `${file}:${lineAt(text, match.index)}`);
  }
 }
 return calls;
}

/**
 * Every function, trigger and policy as staying or leaving, the group each leaving one leaves with, and every staying
 * thing that still names a switched-off table or column.
 * @param {{database:ReturnType<typeof readDatabase>,register:Record<string,any>,calls:Map<string,string[]>,groups?:typeof switchOffGroups}} tree
 */
export function databaseState({ database, register, calls, groups = switchOffGroups }) {
 const faults = [];
 const offTables = new Set(Object.entries(register.tables).filter(([, entry]) => entry.group === 'off').map(([name]) => name));
 const groupOfTable = new Map();
 for (const group of groups) for (const table of group.tables || []) groupOfTable.set(table, group.key);
 for (const table of offTables) if (!groupOfTable.has(table)) faults.push(`${table} is off on the register and no switch-off group lists it`);
 const offColumns = groups.flatMap(group => Object.entries(group.columns || {}).flatMap(([table, columns]) => columns.map(column => ({ table, column, checks: [group.check] }))));
 const offColumnNames = [...new Set(offColumns.map(({ column }) => column))];

 // A function stays from what product code calls and from the triggers and policies of the tables that stay, then from
 // what those functions call in turn. A switch-off check's own function list declares the functions that leave with it,
 // even if something still calls them: that call is the check's red. Every function the staying seeds do not reach leaves.
 const stayingTables = new Set([...database.tables.keys()].filter(table => !offTables.has(table)));
 const declared = new Set(groups.flatMap(group => group.functions || []).filter(name => database.functions.has(name)));
 /** @type {Set<string>} */ const staying = new Set();
 for (const name of calls.keys()) if (database.functions.has(name) && !declared.has(name)) staying.add(name);
 for (const trigger of database.triggers) if (stayingTables.has(trigger.table) && !declared.has(trigger.fn)) staying.add(trigger.fn);
 for (const policy of database.policies) if (stayingTables.has(policy.table)) for (const name of calledIn(policy.sql)) if (database.functions.has(name) && !declared.has(name)) staying.add(name);
 for (let changed = true; changed;) {
  changed = false;
  for (const name of [...staying]) for (const called of calledIn((database.functions.get(name) || []).join('\n'))) {
   if (!database.functions.has(called) || staying.has(called) || declared.has(called)) continue;
   staying.add(called); changed = true;
  }
 }
 const leaving = [...database.functions.keys()].filter(name => !staying.has(name));
 const leavingSet = new Set(leaving);
 for (const name of calls.keys()) if (!database.functions.has(name)) faults.push(`product code calls ${name}, which the schema does not make`);
 for (const name of calls.keys()) if (leavingSet.has(name)) faults.push(`product code calls ${name}, which leaves`);

 const tablesNamed = (/** @type {string} */ text) => [...offTables].filter(table => asTable(table).test(sqlOnly(text)));
 const columnsNamed = (/** @type {string} */ text) => offColumnNames.filter(column => asColumn(column).test(sqlOnly(text)));
 const direct = (/** @type {string} */ text) => ({ tables: tablesNamed(text), columns: columnsNamed(text) });
 // The switched-off names a function reads, in its own SQL and in the SQL of every function it calls in turn.
 const reach = new Map([...database.functions.keys()].map(name => [name, { tables: new Set(), columns: new Set() }]));
 for (const [name, bodies] of database.functions) {
  const own = direct(bodies.join('\n'));
  for (const table of own.tables) reach.get(name).tables.add(table);
  for (const column of own.columns) reach.get(name).columns.add(column);
 }
 for (let changed = true; changed;) {
  changed = false;
  for (const [name, bodies] of database.functions) {
   const into = reach.get(name);
   for (const called of calledIn(bodies.join('\n'))) {
    const from = reach.get(called);
    if (!from) continue;
    for (const table of from.tables) if (!into.tables.has(table)) { into.tables.add(table); changed = true; }
    for (const column of from.columns) if (!into.columns.has(column)) { into.columns.add(column); changed = true; }
   }
  }
 }
 const mix = (/** @type {{tables:Set<string>,columns:Set<string>}} */ value) => ({ tables: [...value.tables].sort(), columns: [...value.columns].sort() });

 const stayingTriggers = database.triggers.filter(trigger => stayingTables.has(trigger.table));
 const leavingTriggers = database.triggers.filter(trigger => offTables.has(trigger.table));
 const stayingPolicies = database.policies.filter(policy => stayingTables.has(policy.table));
 const leavingPolicies = database.policies.filter(policy => offTables.has(policy.table));
 for (const trigger of database.triggers) if (!stayingTables.has(trigger.table) && !offTables.has(trigger.table)) faults.push(`the trigger ${trigger.name} is on no table of the schema`);
 for (const trigger of database.triggers) if (!database.functions.has(trigger.fn)) faults.push(`the trigger ${trigger.name} runs ${trigger.fn}, which the schema does not make`);
 for (const policy of database.policies) if (!stayingTables.has(policy.table) && !offTables.has(policy.table)) faults.push(`the policy ${policy.table}.${policy.name} is on no table of the schema`);

 const callsLeaving = [];
 for (const name of staying) for (const called of calledIn((database.functions.get(name) || []).join('\n'))) if (leavingSet.has(called)) callsLeaving.push({ from: `function ${name}`, to: called });
 for (const trigger of stayingTriggers) {
  if (leavingSet.has(trigger.fn)) callsLeaving.push({ from: `trigger ${trigger.name}`, to: trigger.fn });
  for (const called of calledIn(trigger.sql)) if (leavingSet.has(called) && called !== trigger.fn) callsLeaving.push({ from: `trigger ${trigger.name}`, to: called });
 }
 for (const policy of stayingPolicies) for (const called of calledIn(policy.sql)) if (leavingSet.has(called)) callsLeaving.push({ from: `policy ${policy.table}.${policy.name}`, to: called });

 const offenders = [
  ...[...staying].flatMap(name => { const names = mix(reach.get(name)); return names.tables.length || names.columns.length ? [{ kind: 'function', name, ...names }] : []; }),
  ...stayingTriggers.flatMap(trigger => {
   const into = { tables: new Set(direct(trigger.sql).tables), columns: new Set(direct(trigger.sql).columns) };
   for (const called of calledIn(trigger.sql)) if (reach.has(called)) for (const table of reach.get(called).tables) into.tables.add(table);
   for (const called of calledIn(trigger.sql)) if (reach.has(called)) for (const column of reach.get(called).columns) into.columns.add(column);
   const names = mix(into);
   return names.tables.length || names.columns.length ? [{ kind: 'trigger', name: trigger.name, ...names }] : [];
  }),
  ...stayingPolicies.flatMap(policy => {
   const into = { tables: new Set(direct(policy.sql).tables), columns: new Set(direct(policy.sql).columns) };
   for (const called of calledIn(policy.sql)) if (reach.has(called)) for (const table of reach.get(called).tables) into.tables.add(table);
   for (const called of calledIn(policy.sql)) if (reach.has(called)) for (const column of reach.get(called).columns) into.columns.add(column);
   const names = mix(into);
   return names.tables.length || names.columns.length ? [{ kind: 'policy', name: `${policy.table}.${policy.name}`, ...names }] : [];
  }),
 ].sort((a, b) => `${a.kind} ${a.name}`.localeCompare(`${b.kind} ${b.name}`));

 // A leaving function leaves with the group of every switched-off table its SQL names, every group whose check lists it,
 // and every group whose trigger or policy on a switched-off table runs it.
 const groupsOf = new Map(leaving.map(name => [name, new Set()]));
 for (const name of leaving) {
  for (const table of direct((database.functions.get(name) || []).join('\n')).tables) groupsOf.get(name).add(groupOfTable.get(table));
  for (const trigger of leavingTriggers) if (trigger.fn === name) groupsOf.get(name).add(groupOfTable.get(trigger.table));
  for (const policy of leavingPolicies) if (calledIn(policy.sql).includes(name)) groupsOf.get(name).add(groupOfTable.get(policy.table));
 }
 for (const group of groups) for (const name of group.functions || []) if (leavingSet.has(name)) groupsOf.get(name).add(group.key);
 for (const name of leaving) if (groupsOf.get(name).size === 0) groupsOf.get(name).add('none');

 const groupView = [...groups.map(group => ({
  ...group,
  leavingTables: (group.tables || []).filter(table => offTables.has(table)),
  leavingColumns: Object.entries(group.columns || {}).flatMap(([table, columns]) => columns.map(column => `${table}.${column}`)),
  leavingFunctions: leaving.filter(name => groupsOf.get(name).has(group.key)).sort(),
  leavingTriggers: leavingTriggers.filter(trigger => groupOfTable.get(trigger.table) === group.key).map(trigger => trigger.name).sort(),
  leavingPolicies: leavingPolicies.filter(policy => groupOfTable.get(policy.table) === group.key).map(policy => `${policy.table}.${policy.name}`).sort(),
 })), { key: 'none', label: 'No switched-off table (unreached by current code)', check: '', leavingTables: [], leavingColumns: [], leavingFunctions: leaving.filter(name => groupsOf.get(name).has('none')).sort(), leavingTriggers: [], leavingPolicies: [] }];

 return {
  faults: [...new Set(faults)],
  callsLeaving,
  productCalls: [...calls.keys()].sort(),
  staying: { functions: [...staying].sort(), triggers: stayingTriggers.map(trigger => trigger.name).sort(), policies: stayingPolicies.map(policy => `${policy.table}.${policy.name}`).sort() },
  leaving: { functions: [...leaving].sort(), triggers: leavingTriggers.map(trigger => trigger.name).sort(), policies: leavingPolicies.map(policy => `${policy.table}.${policy.name}`).sort() },
  groupsOf,
  groupView,
  offenders,
  counts: { functions: database.functions.size, triggers: database.triggers.length, policies: database.policies.length, columns: offColumns.length },
 };
}

/** Every way the tree, the check's own list of known offenders and the product's calls disagree, as sentences. */
export function databaseFaults(/** @type {ReturnType<typeof databaseState>} */ state, /** @type {{kind:string,name:string,ticket:number}[]} */ known) {
 const faults = [...state.faults];
 if (new Set(state.leaving.functions).size + new Set(state.staying.functions).size !== state.counts.functions) faults.push('a database function is neither staying nor leaving');
 const computed = new Map(state.offenders.map(offender => [`${offender.kind} ${offender.name}`, offender]));
 const listed = new Map();
 for (const entry of known) {
  const key = `${entry.kind} ${entry.name}`;
  if (listed.has(key)) faults.push(`the ${key} is on the list of known offenders twice`);
  listed.set(key, entry);
  if (!SPEC_TICKETS.includes(entry.ticket)) faults.push(`the ${key} names #${entry.ticket}, which is no ticket of spec #1089`);
 }
 // #1094 cleared the list and #1100 keeps it empty: no function, trigger or policy that stays names a switched-off table or column.
 if (known.length) faults.push(`the list of known offenders must stay empty since #1100, and holds ${[...listed.keys()].join(', ')}`);
 for (const [key, offender] of computed) if (!listed.has(key)) {
  const names = [...offender.tables, ...offender.columns].join(', ');
  faults.push(`the ${key} stays and names ${names}, and is not on the list of known offenders`);
 }
 return faults;
}

const cell = (/** @type {string} */ text) => text.replace(/\|/g, '\\|');
const list = (/** @type {string[]} */ names) => names.length ? names.map(name => `\`${name}\``).join(', ') : '—';

const generatedNote = `Generated from \`${SCHEMA}\`, \`${REGISTER}\` and \`${OFFENDERS}\` by \`node scripts/database-functions.mjs write\`; never edit it by hand.`;
/** A page's link from the index, and the index's link from a page: both folders sit side by side under docs/. */
const linkFromIndex = (/** @type {string} */ path) => path.slice(PAGE.lastIndexOf('/') + 1);
const backLink = `Back to [the index](../${linkFromIndex(PAGE)}).`;

/**
 * The index and every page of its own, as paths and their text, made from the schema, the register and the check's list.
 * The index holds no count: a total of the functions that stay would move with every ticket that adds one, and every
 * such ticket would meet the others in it (#1271). Each group's page moves only when that group does.
 * @param {ReturnType<typeof databaseState>} state
 * @param {{kind:string,name:string,ticket:number}[]} known
 * @returns {Map<string,string>}
 */
export function databasePages(state, known) {
 /** @type {Map<string,string>} */ const pages = new Map();
 const index = [
  '# What each switched-off group takes with it',
  '',
  `${generatedNote} \`tests/database-functions.test.mjs\` fails when a function is neither staying nor leaving, when something that stays names a switched-off table or column, when product code calls a function that leaves, or when the list of known offenders holds an entry (#1090, #1094, #1100, spec #1089).`,
  '',
  'A database function **stays** when product code calls it, or a trigger or policy of a table that stays runs it, and so does every function those call in turn. Every other function **leaves** with the group, or groups, of the switched-off tables it names, or whose trigger or policy on a switched-off table runs it. A trigger or policy of a table that stays stays; one of a switched-off table leaves. The list of known offenders is empty: no function, trigger or policy that stays names a switched-off table or column, and the check refuses an entry added to it (#1094, #1100). A function and its overloads are one name, a table is switched off when the register puts it in the group `off`, and a function that names tables of more than one group appears under each.',
  '',
  'Each group has a page of its own, and this index holds no count, so a ticket that adds a function product code calls changes no page, and tickets that touch different groups meet in no generated file (#1271). The totals of what stays and what leaves are the diagnostic of `node --test tests/database-functions.test.mjs`.',
  '',
  '## Groups',
  '',
 ];
 for (const group of state.groupView) {
  const path = `${PAGES}/${group.key}.md`;
  index.push(`- [${group.label}](${linkFromIndex(path)})${group.check ? `: guarded by \`${group.check}\`` : ''}`);
  const count = group.leavingTables.length + group.leavingColumns.length + group.leavingFunctions.length + group.leavingTriggers.length + group.leavingPolicies.length;
  const lines = [`# ${group.label} (${count})`, '', `${generatedNote} ${backLink}`, '',
   group.check ? `Guarded by \`${group.check}\`.` : 'No switched-off table, check, trigger or policy names these functions: they leave on their own when a clean-up drops them.', ''];
  if (group.leavingTables.length) lines.push(`**Tables (${group.leavingTables.length}):** ${list(group.leavingTables)}`, '');
  if (group.leavingColumns.length) lines.push(`**Columns (${group.leavingColumns.length}):** ${list(group.leavingColumns)}`, '');
  if (group.leavingFunctions.length) lines.push(`**Functions (${group.leavingFunctions.length}):**`, '', ...group.leavingFunctions.map(name => `- \`${name}\``), '');
  if (group.leavingTriggers.length) lines.push(`**Triggers (${group.leavingTriggers.length}):** ${list(group.leavingTriggers)}`, '');
  if (group.leavingPolicies.length) lines.push(`**Policies (${group.leavingPolicies.length}):** ${list(group.leavingPolicies)}`, '');
  pages.set(path, `${lines.join('\n').trimEnd()}\n`);
 }
 const offendersPath = `${PAGES}/known-offenders.md`;
 index.push(`- [Known offenders](${linkFromIndex(offendersPath)}): the list in \`${OFFENDERS}\``);
 const offenders = [`# Known offenders (${known.length})`, '', `${generatedNote} ${backLink}`, '', '| Kind | Name | Names | Cleared by |', '|---|---|---|---|'];
 const byKey = new Map(state.offenders.map(offender => [`${offender.kind} ${offender.name}`, offender]));
 for (const entry of [...known].sort((a, b) => `${a.kind} ${a.name}`.localeCompare(`${b.kind} ${b.name}`))) {
  const offender = byKey.get(`${entry.kind} ${entry.name}`);
  const names = offender ? [...offender.tables, ...offender.columns] : [];
  offenders.push(`| ${entry.kind} | \`${cell(entry.name)}\` | ${cell(names.join(', '))} | #${entry.ticket} |`);
 }
 pages.set(offendersPath, `${offenders.join('\n')}\n`);
 return new Map([[PAGE, `${index.join('\n')}\n`], ...pages]);
}

/** Writes every page, and removes a page of a group the generator no longer makes. */
function writePages(/** @type {Map<string,string>} */ pages) {
 mkdirSync(PAGES, { recursive: true });
 for (const name of readdirSync(PAGES)) if (!pages.has(`${PAGES}/${name}`)) rmSync(`${PAGES}/${name}`);
 for (const [path, text] of pages) writeFileSync(path, text);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
 const database = readDatabase(readFileSync(SCHEMA, 'utf8'));
 const register = JSON.parse(readFileSync(REGISTER, 'utf8'));
 /** @type {{kind:string,name:string,ticket:number}[]} */
 const known = JSON.parse(readFileSync(OFFENDERS, 'utf8')).offenders;
 const state = databaseState({ database, register, calls: productCalls() });
 const faults = databaseFaults(state, known);
 if (process.argv[2] === 'write') {
  if (faults.length) { console.error(faults.join('\n')); process.exit(1); }
  const pages = databasePages(state, known);
  writePages(pages);
  console.log(`${PAGE} and ${pages.size - 1} pages: ${state.counts.functions} functions, ${state.counts.triggers} triggers, ${state.counts.policies} policies, ${known.length} known offenders`);
 } else if (process.argv[2] === '--print') for (const [path, text] of databasePages(state, known)) process.stdout.write(`<!-- ${path} -->\n${text}\n`);
 else { console.error('usage: node scripts/database-functions.mjs write|--print'); process.exit(2); }
}
