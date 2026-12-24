// Brands group accounts (e.g. "Sondhan" = its YouTube + Facebook + Instagram). Stored in settings.
import { err, json, randomId, readJson } from './util.js';

export async function getBrands(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'brands'").first();
  try { return row?.value ? JSON.parse(row.value) : []; } catch { return []; }
}
async function saveBrands(env, brands) {
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('brands', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(brands)).run();
}
const cleanName = (s) => String(s || '').trim().slice(0, 60);

export async function brandsApi(request, env, id) {
  const m = request.method;
  let brands = await getBrands(env);
  if (!id && m === 'GET') return json({ brands });
  if (!id && m === 'POST') {
    const { name, accounts = [] } = await readJson(request);
    if (!cleanName(name)) return err('Give the brand a name');
    const brand = { id: randomId(6), name: cleanName(name), created: Date.now() };
    brands.push(brand);
    await saveBrands(env, brands);
    for (const accId of accounts) await assign(env, accId, brand.id);
    return json({ brand });
  }
  const b = brands.find((x) => x.id === id);
  if (!b) return err('Brand not found', 404);
  if (m === 'PATCH') {
    const { name } = await readJson(request);
    if (name !== undefined) { if (!cleanName(name)) return err('Give the brand a name'); b.name = cleanName(name); }
    await saveBrands(env, brands);
    return json({ brand: b });
  }
  if (m === 'DELETE') {
    brands = brands.filter((x) => x.id !== id);
    await saveBrands(env, brands);
    const { results } = await env.DB.prepare('SELECT id, meta FROM accounts').all();
    for (const a of results) {
      let meta = {}; try { meta = JSON.parse(a.meta || '{}'); } catch {}
      if (meta.brandId === id) { delete meta.brandId; await env.DB.prepare('UPDATE accounts SET meta = ? WHERE id = ?').bind(JSON.stringify(meta), a.id).run(); }
    }
    return json({ ok: true });
  }
  return err('Not found', 404);
}

async function assign(env, accountId, brandId) {
  const row = await env.DB.prepare('SELECT meta FROM accounts WHERE id = ?').bind(accountId).first();
  if (!row) return;
  let meta = {}; try { meta = JSON.parse(row.meta || '{}'); } catch {}
  if (brandId) meta.brandId = brandId; else delete meta.brandId;
  await env.DB.prepare('UPDATE accounts SET meta = ? WHERE id = ?').bind(JSON.stringify(meta), accountId).run();
}

/** Resolve "all" | brand id or name | account id into a list of account ids (null = all). */
export async function resolveScope(env, scope) {
  if (!scope || scope === 'all') return null;
  const brands = await getBrands(env);
  const b = brands.find((x) => x.id === scope || x.name.toLowerCase() === String(scope).toLowerCase());
  const { results } = await env.DB.prepare('SELECT id, name, meta FROM accounts').all();
  if (b) return results.filter((a) => { try { return JSON.parse(a.meta || '{}').brandId === b.id; } catch { return false; } }).map((a) => a.id);
  const a = results.find((x) => x.id === scope || x.name?.toLowerCase() === String(scope).toLowerCase());
  return a ? [a.id] : [];
}
