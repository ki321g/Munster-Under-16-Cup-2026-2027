'use strict';

// Checks one tournament definition: { key, title, label, defaultGroup, showKnockout, groups: [{ key, label, url }] }.
// Used for competition.json (the first-run seed), for the list kept in the data store, and for the admin forms.
// Never throws: returns { value, errors } so each caller decides what to do with a mistake.

// Tournament keys become web addresses (/u16), so they must not clash with the app's own pages.
const RESERVED = new Set(['admin', 'cron', 'healthz', 'login', 'logout', 'api', 'static', 'public', 'assets', 'tournaments', 'favicon']);
const TOURNAMENT_KEY = /^[a-z][a-z0-9-]{0,19}$/;
const GROUP_KEY = /^[a-z][a-z0-9]{0,19}$/;
const MAX_GROUPS = 24;
const MAX_TOURNAMENTS = 30;

function str(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** '' when fine, otherwise what is wrong. allowHost(hostname) limits where the server may fetch from. */
function urlProblem(url, allowHost) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'must be a full https:// address';
  }
  if (parsed.protocol !== 'https:') return 'must start with https://';
  if (parsed.username || parsed.password) return 'must not contain a username or password';
  if (allowHost && !allowHost(parsed.hostname)) return `"${parsed.hostname}" is not an allowed source site`;
  return '';
}

function checkTournament(input, opts = {}) {
  const t = input && typeof input === 'object' ? input : {};
  const errors = [];

  const key = str(t.key, 40);
  if (!TOURNAMENT_KEY.test(key)) errors.push('Address key must be lower-case letters, digits or dashes, starting with a letter (e.g. "u16").');
  else if (RESERVED.has(key)) errors.push(`Address key "${key}" is reserved by the app. Pick another.`);

  const title = str(t.title, 80);
  if (!title) errors.push('Title is required.');

  const groups = [];
  const seen = new Set();
  (Array.isArray(t.groups) ? t.groups : []).forEach((g, i) => {
    const n = i + 1;
    if (!g || typeof g !== 'object') return errors.push(`Group ${n} must have a key, label and url.`);
    const gkey = str(g.key, 40);
    const label = str(g.label, 40);
    const url = str(g.url, 300);
    if (!GROUP_KEY.test(gkey)) errors.push(`Group ${n}: key must be lower-case letters/digits, starting with a letter (e.g. "g1").`);
    else if (gkey === 'ko') errors.push(`Group ${n}: key cannot be "ko" (reserved for the knockout tab).`);
    else if (seen.has(gkey)) errors.push(`Group ${n}: key "${gkey}" is used twice. Keys must be unique.`);
    seen.add(gkey);
    if (!label) errors.push(`Group ${n}: label is required.`);
    const problem = urlProblem(url, opts.allowHost);
    if (problem) errors.push(`Group ${n}: address ${problem}.`);
    groups.push({ key: gkey, label, url });
  });
  if (!groups.length) errors.push('At least one group is required.');
  if (groups.length > MAX_GROUPS) errors.push(`At most ${MAX_GROUPS} groups per tournament.`);

  const defaultGroup = str(t.defaultGroup, 40) || (groups[0] ? groups[0].key : '');
  if (groups.length && !groups.some((g) => g.key === defaultGroup)) {
    errors.push(`Default group "${defaultGroup}" is not one of the groups (${groups.map((g) => g.key).join(', ')}).`);
  }

  return {
    errors,
    value: {
      key,
      title,
      label: str(t.label, 30) || title, // short name used in the tournament menu
      defaultGroup,
      // Whether the knockout tab is shown until an admin uses the switch in the admin page.
      showKnockout: t.showKnockout !== false,
      groups,
    },
  };
}

/**
 * The tournament list as kept in the data store. Falls back to the seed (competition.json)
 * when nothing usable is stored yet. Broken entries are skipped rather than taking the site down.
 */
function readCatalog(stored, seed) {
  const list = stored && Array.isArray(stored.tournaments) ? stored.tournaments : [];
  const tournaments = [];
  const keys = new Set();
  for (const item of list.slice(0, MAX_TOURNAMENTS)) {
    const { value, errors } = checkTournament(item);
    if (errors.length || keys.has(value.key)) {
      console.warn(`[tournaments] Skipping stored tournament "${value.key}": ${errors[0] || 'duplicate key'}`);
      continue;
    }
    keys.add(value.key);
    tournaments.push(value);
  }
  if (!tournaments.length) {
    return { defaultTournament: seed.defaultTournament, tournaments: seed.tournaments.map((t) => ({ ...t, groups: t.groups.map((g) => ({ ...g })) })) };
  }
  const wanted = str(stored.defaultTournament, 40);
  return { defaultTournament: keys.has(wanted) ? wanted : tournaments[0].key, tournaments };
}

module.exports = { checkTournament, readCatalog, RESERVED, MAX_GROUPS, MAX_TOURNAMENTS };
